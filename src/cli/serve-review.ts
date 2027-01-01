// serve's review session: claude in a working copy of the pull request's head, behind the guards
// of `brewers/review-session.ts`, and its answer read into the record.

import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { programOf } from '../brewers/agents.ts';
import { rulesAt, rulesNotRead } from '../brewers/attempt-house-yeast.ts';
import { toolchainOf, writeAttemptSettings } from '../brewers/attempt-settings.ts';
import { claudeAgent } from '../brewers/claude/agent.ts';
import { eventsOf } from '../brewers/claude/review.ts';
import { createCloneReads } from '../brewers/clone-reads.ts';
import { breweryRules, pickRules } from '../brewers/house-yeast.ts';
import { BASE_FOLDER, reviewPrompt, reviewSessionRun } from '../brewers/review-session.ts';
import { passed } from '../checks/gravity.ts';
import { checksEnv, runSetup, setupRunOf } from '../checks/setup.ts';
import { buildBrewerEnv } from '../engine/brewer-env.ts';
import type { ReviewSession } from '../engine/review-session.ts';
import { sameRepo } from '../engine/task-tree.ts';
import { checksRunUnsandboxed } from '../platform/check-sandbox.ts';
import { messageOf } from '../platform/errors.ts';
import type { ExecProcess, ExecResult } from '../platform/processes.ts';
import { pullRequestOf } from '../schemas/events.ts';
import { type Agent, effortsOf, ModelLevel } from '../schemas/models.ts';
import { ReviewAnswer } from '../schemas/review.ts';
import { z } from '../schemas/zod.ts';
import { ownRemote } from '../workspace/attempt-worktrees.ts';
import { worktreeClonePath } from '../workspace/attempt-worktrees-git.ts';
import { openBranchPush } from '../workspace/branch-push-git.ts';
import type { Git } from '../workspace/git.ts';
import { CommitGone, openPullRequestTree } from '../workspace/merge-tree-git.ts';
import { type Choose, defaultAgentFor } from './agent-chain.ts';
import { branchOf, repositoryIn, type ServeSetup } from './serve-config.ts';

/** How long one review may take. */
const REVIEW_TIMEOUT_MS = 30 * 60_000;

/** The stream of a long session, which the runner's default cuts. */
const MOST_STREAM_BYTES = 64 * 1024 * 1024;

/** How much of what a failed claude printed its reason keeps, from the end. */
const MOST_REASON = 600;

/**
 * The level a review runs on where foedrum.jsonc names none: the strongest short of the dearest
 * that the agent names.
 */
const LEVELS = [ModelLevel.enum.strong, ModelLevel.enum.standard, ModelLevel.enum.light];

const Answered = z.looseObject({ type: z.literal('result'), structured_output: ReviewAnswer });

/** The record in the last `result` event of `stream` that holds one. */
const recordIn = (stream: string): ReviewAnswer | undefined =>
  eventsOf(stream)
    .map((event) => Answered.safeParse(event))
    .findLast((each) => each.success)?.data?.structured_output;

const whyNoRecord = ({ exitCode, killed, stderr, stdout }: ExecResult): string => {
  const said = (stderr.trim() || stdout.trim()).slice(-MOST_REASON);
  if (killed !== undefined) return `claude was killed (${killed}): ${said}`;
  if (exitCode !== 0) return `claude ended with exit code ${exitCode}: ${said}`;
  return 'claude answered with no record';
};

export interface ReviewSessionDeps {
  setup: ServeSetup;
  git: Git;
  /** Runs claude, whose own sandbox holds its commands. */
  exec: ExecProcess;
  /** Runs the repository's setup, as before a brewer's attempt. */
  setupExec: ExecProcess;
  platform: NodeJS.Platform;
  /** The backup chain the Brewery's agent is picked from. */
  choose?: Choose | undefined;
}

export const reviewSessionOf = ({
  setup,
  git,
  exec,
  setupExec,
  platform,
  choose,
}: ReviewSessionDeps): ReviewSession => {
  const { workRoot, brewerEnv } = setup;
  return async (
    {
      inputs,
      pullRequest,
      head,
      files,
      followUp,
      left,
      rules,
      settings: asNow,
      effort: asked,
      chose,
    },
    signal,
  ) => {
    try {
      // The setup runs the pull request's code, and a request may be in the log without the
      // command's own check of this machine.
      if (checksRunUnsandboxed(platform)) {
        throw new Error("native Windows has no OS sandbox to run the pull request's code in");
      }
      const { repo, number } = pullRequestOf(pullRequest);
      // Where the repository lives is bound at start; its setup and tools and the agent are not.
      const repository = repositoryIn(setup, repo);
      const current = asNow ?? setup;
      const { review } = current;
      const now = current.repositories.find((each) => sameRepo(each.repo, repo));
      if (repository === undefined || now === undefined) {
        throw new Error(`${repo} is no repository of this Brewery`);
      }
      const levelOn = (each: Agent) =>
        review?.model ?? LEVELS.find((name) => each.models[name] !== undefined);
      const modelOn = (each: Agent) => {
        const on = levelOn(each);
        return on === undefined ? undefined : each.models[on];
      };
      const wanted = asked ?? review?.effort;
      const noEffort = (each: Agent) =>
        wanted === undefined || each.efforts[wanted] !== undefined
          ? undefined
          : `it has no effort "${wanted}": it has ${effortsOf(each)}`;
      const models = await defaultAgentFor(choose, current, modelOn, noEffort);
      // Before anything is fetched or started: the session is built for one program alone.
      if (programOf(models.kind)?.reviews !== true) {
        throw new Error(
          `a review runs on ${claudeAgent.name} alone, and the agent in use is of the kind ${models.kind}, so nothing was started`,
        );
      }
      const level = levelOn(models);
      const model = modelOn(models);
      const named = wanted ?? (models.efforts.moderate === undefined ? 'small' : 'moderate');
      const effort = models.efforts[named];
      if (level === undefined || model === undefined || effort === undefined) {
        const has = effort === undefined ? `; the efforts it has: ${effortsOf(models)}` : '';
        throw new Error(
          `models.jsonc names no claude model and effort for a review at level ${level ?? LEVELS.join(' or ')} and effort ${named}${has}`,
        );
      }
      chose?.({ level, effort: named });
      const clone = worktreeClonePath(workRoot, repository);
      const own = ownRemote(workRoot, repository.repo);
      const tip = await openBranchPush({ git, clone, own }).baseTip(
        branchOf(repository.base),
        signal,
      );
      // Read where the branch merges into, so a rule the pull request adds holds nothing for it.
      const { files: breweryFiles, keptIn } = rules ?? {
        files: setup.houseYeast ?? [],
        keptIn: repository.houseYeast ?? 'repo',
      };
      const fromBrewery = breweryRules(breweryFiles, repo, keptIn);
      const why = rulesNotRead(repo);
      const read = createCloneReads({ git, clone: () => clone }).gitIn(repo, why);
      const kept = keptIn === 'brewery' ? fromBrewery.repository : await rulesAt(read, why, tip);
      const layers = { brewery: fromBrewery.brewery, repository: kept };
      const tree = openPullRequestTree({ git, clone, own });
      const at = { number, head, tip, baseFolder: BASE_FOLDER, from: followUp?.since };
      return await tree(
        at,
        async (cwd, { changed, reads }) => {
          if (now.setup !== undefined) {
            const run = setupRunOf(now.setup, platform);
            const reading = await runSetup(setupExec, run, {
              cwd,
              env: checksEnv(brewerEnv, platform),
              deadlineAt: new Date(Date.now() + run.timeoutMs + 60_000).toISOString(),
              now: () => new Date(),
              signal,
            });
            if (!passed(reading)) {
              throw new Error(`the repository's setup failed, so nothing was reviewed`);
            }
          }
          const sessionId = randomUUID();
          const settingsFolder = join(workRoot, 'review-settings');
          const settingsFile = join(settingsFolder, `${sessionId}.json`);
          const { args, settings } = reviewSessionRun({
            model,
            effort,
            settingsFile,
            sessionId,
            agentSettings: models.settings ?? {},
            toolchain: toolchainOf(brewerEnv.base),
            tools: now.tools,
            reads,
          });
          await mkdir(settingsFolder, { recursive: true });
          writeAttemptSettings(settingsFile, settings);
          try {
            const result = await exec(setup.claude, args, {
              cwd,
              env: buildBrewerEnv({ ...brewerEnv, brewer: {}, platform }),
              stdin: reviewPrompt({
                ...inputs,
                ...(files === undefined ? {} : { files }),
                ...(followUp === undefined ? {} : { followUp }),
                ...(left === undefined ? {} : { left }),
                rules: pickRules(layers, { files: changed, everyLens: true }).inputs,
              }),
              signal,
              timeoutMs: REVIEW_TIMEOUT_MS,
              maxOutputBytes: MOST_STREAM_BYTES,
            });
            const record = result.exitCode === 0 ? recordIn(result.stdout) : undefined;
            return record === undefined
              ? { kind: 'failed' as const, reason: whyNoRecord(result) }
              : { kind: 'done' as const, changed, record, stream: result.stdout };
          } finally {
            await rm(settingsFile, { force: true });
          }
        },
        signal,
      );
    } catch (error) {
      const full =
        error instanceof CommitGone
          ? `: ask for a full review with foedrum review ${pullRequest}`
          : '';
      return { kind: 'failed', reason: `${messageOf(error)}${full}` };
    }
  };
};
