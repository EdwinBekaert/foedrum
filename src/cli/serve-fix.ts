// serve's session of a small fix: the named brewer, with its own tools, limits and model, in a
// worktree of its own at the pull request's head. Nothing it commits is pushed from here.

import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { AttemptPlan } from '../brewers/agent.ts';
import { plannedSessionId } from '../brewers/agents.ts';
import { planAttempt } from '../brewers/attempt-plan.ts';
import { attemptLimits, settingsFileOf } from '../brewers/attempt-session.ts';
import { fixTask } from '../brewers/fix-prompt.ts';
import { testChangedLine } from '../checks/gravity.ts';
import { checksEnv, setupRunOf } from '../checks/setup.ts';
import type { BrewerRunner } from '../engine/brewer-runner.ts';
import type { Ending } from '../engine/decide.ts';
import { FIX_STEP, type FixResult, type FixSession } from '../engine/fix-session.ts';
import { sameRepo } from '../engine/task-tree.ts';
import { pullRequestOf } from '../schemas/events.ts';
import { durationMs } from '../schemas/primitives.ts';
import type { AttemptWorktrees } from '../workspace/attempt-worktrees-git.ts';
import { worktreeClonePath } from '../workspace/attempt-worktrees-git.ts';
import { AS_COMMITTED } from '../workspace/clone-commits.ts';
import { aborts, gitOutput, inClone } from '../workspace/clone-git.ts';
import type { Git } from '../workspace/git.ts';
import { type Choose, defaultAgentFor } from './agent-chain.ts';
import { repositoryIn, type ServeRepository, type ServeSetup } from './serve-config.ts';

export interface FixSessionDeps {
  setup: ServeSetup;
  git: Git;
  platform: NodeJS.Platform;
  worktrees: (repository: ServeRepository) => Promise<AttemptWorktrees>;
  runner: (claude: string, plan: () => Promise<AttemptPlan>) => BrewerRunner;
  /** The backup chain the Brewery's agent is picked from. */
  choose?: Choose | undefined;
}

const whyNot = (ending: Exclude<Ending, { kind: 'succeeded' }>): string => {
  switch (ending.kind) {
    case 'failed':
      return ending.reason;
    case 'blocked':
      return ending.summary;
    case 'needs_input':
      return `it asked: ${ending.questions.map(({ q }) => q).join(' ')}`;
    default:
      return 'it was cancelled';
  }
};

export const fixSessionOf =
  ({ setup, git, platform, worktrees, runner, choose }: FixSessionDeps): FixSession =>
  async (request, signal): Promise<FixResult> => {
    const { batchId, pullRequest, head } = request;
    const found = setup.fixBrewer(request.brewer);
    if (found === undefined) throw new Error(`there is no brewer file ${request.brewer}`);
    const { repo } = pullRequestOf(pullRequest);
    // Where the repository lives is bound at start; its setup and tools and the agent are not.
    const repository = repositoryIn(setup, repo);
    const current = request.settings ?? setup;
    const now = current.repositories.find((each) => sameRepo(each.repo, repo));
    if (repository === undefined || now === undefined) {
      throw new Error(`${repo} is no repository of this Brewery`);
    }
    const { brewer, instructions } = found;
    const ref = { batchId, stepId: FIX_STEP, attempt: request.attempt ?? 1 };
    // Before the worktree: a fix no agent can serve makes none.
    const models = await defaultAgentFor(choose, current, (each) => each.models[brewer.model]);
    const worktree = await (await worktrees(repository)).create(ref, head);
    const clone = worktreeClonePath(setup.workRoot, repository);
    const { testChanged } = repository.checks;
    const line =
      testChanged === undefined ? undefined : testChangedLine(testChanged, platform, head);
    const settingsFile = settingsFileOf(setup.workRoot, ref);
    await mkdir(dirname(settingsFile), { recursive: true });
    const planned = planAttempt({
      brewer,
      instructions: [
        instructions.trimEnd(),
        fixTask(request),
        ...(line === undefined ? [] : [`The changed tests run with this line: \`${line}\``]),
      ].join('\n\n'),
      worktree: worktree.path,
      inputs: [],
      models,
      repoTools: now.tools,
      sandbox: setup.sandbox,
      settingsFile,
      sessionId: plannedSessionId(models.kind),
      env: { ...setup.brewerEnv, platform },
      ...(line === undefined ? {} : { testChanged: line }),
    });
    const deadlineMs = durationMs(brewer.deadline);
    const plan: AttemptPlan = {
      ...planned,
      commits: { clone, branch: worktree.branch, baseMerges: [] },
      ...(now.setup === undefined
        ? {}
        : {
            setup: {
              run: setupRunOf(now.setup, platform),
              deadlineAt: new Date(Date.now() + deadlineMs).toISOString(),
              env: checksEnv(setup.brewerEnv, platform),
            },
          }),
    };
    signal.throwIfAborted();
    const running = runner(setup.claude, async () => plan).start({
      ref,
      limits: { ...attemptLimits({ brewer, start: head }), mayCommitNothing: true },
    });
    const stopping = AbortSignal.any([signal, AbortSignal.timeout(deadlineMs)]);
    const stop = () => running.stop();
    stopping.addEventListener('abort', stop, { once: true });
    const { ending } = await running.ended.finally(() =>
      stopping.removeEventListener('abort', stop),
    );
    if (ending.kind !== 'succeeded') {
      const mistaken =
        brewer.name === 'gauger' && ending.kind === 'blocked' && ending.blockerKind === 'findings';
      return mistaken
        ? { kind: 'mistake', mistake: ending.summary }
        : { kind: 'failed', reason: whyNot(ending) };
    }
    // As committed, as the scan and the line count read it: whoever approves reads what is pushed.
    const read = async (args: readonly string[]): Promise<string> =>
      gitOutput(inClone(git), clone, args, { ...aborts(signal), ...AS_COMMITTED });
    const tip = `refs/heads/${worktree.branch}^{commit}`;
    const commit = (await read(['rev-parse', '--verify', '--end-of-options', tip])).trim();
    if (commit === head) return { kind: 'unchanged' };
    // Each commit the push would take, with its author, message and own change, since all of it is
    // pushed. No external diff or text conversion the branch's attributes could name runs here.
    const log = [
      ...['log', '--reverse', '--pretty=fuller', '--patch', '--diff-merges=first-parent'],
      ...['--no-decorate', '--no-notes', '--no-show-signature', '--no-mailmap'],
      ...['--no-abbrev-commit', '--encoding=UTF-8', '--no-color', '--no-ext-diff'],
      ...['--no-textconv', '--ignore-submodules=none'],
      ...['--end-of-options', commit, `^${head}`, '--'],
    ];
    return { kind: 'done', commit, patch: await read(log) };
  };
