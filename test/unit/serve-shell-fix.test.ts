// serveShell's session of a small fix: a worktree at the pull request's head, the named brewer run
// in it through the headless runner the shell is given, and its end read into the result. A fake
// git and a fake runner; no process starts.

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import type { AttemptPlan } from '../../src/brewers/agent.ts';
import { fixTask } from '../../src/brewers/fix-prompt.ts';
import { type ServeSetup, serveSetup } from '../../src/cli/serve-config.ts';
import { serveShell } from '../../src/cli/serve-shell.ts';
import type { AttemptLimits } from '../../src/engine/brewer-runner.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import type { Ending } from '../../src/engine/decide.ts';
import type { FixRequest } from '../../src/engine/fix-session.ts';
import { pathInside } from '../../src/platform/paths.ts';
import type { Git } from '../../src/workspace/git.ts';
import { AUTH, answered as claudeSays } from '../helpers/agent-checks.ts';
import { failed, ok, suiteFolders } from '../helpers/attempt-worktrees.ts';
import { agentsFile, claudeModels } from '../helpers/models.ts';
import { webConfig } from '../helpers/review-verdict.ts';
import { local, serveInputs, settingsNow } from '../helpers/serve-brewery.ts';
import { shippedBrewer } from '../helpers/shipped-brewer.ts';

const HEAD = '12'.repeat(20);
const COMMIT = '9a'.repeat(20);
const ORDER = 'Inline the helper halve, which has one caller.';
const PATCH = 'diff --git a/README.md b/README.md\n@@ -1 +1 @@\n-Teh flag.\n+The flag.\n';

const request = (fields: Partial<FixRequest> = {}): FixRequest => ({
  batchId: '12-1',
  pullRequest: 'https://github.com/acme/web/pull/1',
  head: HEAD,
  brewer: 'finer-fine',
  order: ORDER,
  ...fields,
});

const DONE: Ending = {
  kind: 'succeeded',
  output: { status: 'done', summary: 'Fixed', assumptions: [] },
};
const blocked = (summary: string): Ending => ({
  kind: 'blocked',
  blockerKind: 'findings',
  summary,
});

/**
 * A git whose worktree is at HEAD until `commit`, and at COMMIT with PATCH after it. It keeps
 * every call.
 */
const gitOfOneFix = () => {
  const calls: string[][] = [];
  let committed = false;
  let added = false;
  const git: Git = async (cwd, args) => {
    calls.push([cwd, ...args]);
    const has = (...words: string[]) => words.some((word) => args.includes(word));
    if (has('--show-object-format')) return ok(`${join(cwd, '.git')}\nsha1\n`);
    if (has('--git-common-dir')) return ok(`${join(cwd, '.git')}\n`);
    if (has('worktree')) {
      if (has('add')) {
        const path = args.find((arg) => isAbsolute(arg));
        if (path !== undefined) mkdirSync(path, { recursive: true });
        added = true;
      }
      return ok();
    }
    if (has('rev-parse')) {
      if (has('--show-toplevel')) return ok(`${cwd}\n`);
      const revision = (args.at(-1) ?? '').replace(/\^\{commit\}$/, '');
      if (/^[0-9a-f]{40}$/.test(revision)) return ok(`${revision}\n`);
      const own = revision.includes('foedrum/');
      if (own && !added) return failed();
      return ok(`${committed && (own || revision === 'HEAD') ? COMMIT : HEAD}\n`);
    }
    if (has('rev-list')) {
      if (has('--count')) return ok(committed ? '1\n' : '0\n');
      return ok(committed ? `${COMMIT}\n` : '');
    }
    if (has('merge-base')) return ok(has('--is-ancestor') ? '' : `${HEAD}\n`);
    // A file read at a commit: the repository holds none.
    if (has('show', 'cat-file') && args.some((arg) => arg.includes(':'))) return failed();
    if (has('diff', 'diff-tree', 'show', 'format-patch', 'log')) {
      if (!committed) return ok();
      if (has('--quiet')) return failed('');
      if (has('--name-only')) return ok(has('-z') ? 'README.md\0' : 'README.md\n');
      if (has('--numstat')) return ok(has('-z') ? '1\t1\tREADME.md\0' : '1\t1\tREADME.md\n');
      return ok(PATCH);
    }
    return ok();
  };
  return {
    git,
    calls,
    commit: (): void => {
      committed = true;
    },
  };
};

describe('serveShell: the session of a small fix', () => {
  const nextFolder = suiteFolders('serve-shell-fix');
  let workRoot: string;
  let setup: ServeSetup;

  beforeEach(() => {
    workRoot = nextFolder();
    const { files } = serveInputs();
    const models = {
      light: 'claude-haiku-5-5',
      standard: 'claude-sonnet-5-6',
      strong: 'claude-opus-5-6',
      extreme: 'claude-fable-5-2',
    };
    const efforts = { small: 'low', moderate: 'medium', larger: 'high', full: 'max' };
    const made = serveSetup(
      serveInputs({
        files: {
          ...files,
          config: webConfig(),
          local: local({ workRoot }),
          models: agentsFile({ claude_sub: { models, efforts } }),
          // The shipped brewers and recipes, as a Brewery with no file of its own has them.
          brewery: readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')),
        },
      }),
    );
    if (made.kind !== 'ready') return assert.fail(made.problems.join('; '));
    setup = { ...made.setup, workRoot };
  });

  /** Runs `asked` through the session, whose brewer ends as `ending`, committing with `commits`. */
  const fixed = async (
    asked: FixRequest = request(),
    { ending = DONE, commits = true }: { ending?: Ending; commits?: boolean } = {},
  ) => {
    const git = gitOfOneFix();
    const runs: { plan: AttemptPlan; limits: AttemptLimits }[] = [];
    const shell = serveShell(setup, {
      root: 'brewery',
      git: git.git,
      out: () => {},
      listen: () => {},
      checkout: () => undefined,
      gh: async () => ({ exitCode: 1, stdout: '', stderr: 'no GitHub here', output: '' }),
      checks: {
        // A backup chain asks claude its version and login: the agent asked for is logged out.
        exec: async (_file, args) => {
          if (args[0] === '--version') return claudeSays(0, '2.1.350 (Claude Code)\n');
          if (args[0] === 'auth') return AUTH.loggedOut;
          return { exitCode: 0, stdout: '', stderr: '', output: '' };
        },
        platform: 'linux',
        findBwrap: () => '/usr/bin/bwrap',
        realPath: (path: string) => path,
        gitDirOf: () => undefined,
        home: '/home/brewer',
      },
      headless: () => (plan) => ({
        start: (attempt) => ({
          ended: plan(attempt).then((made) => {
            runs.push({ plan: made, limits: attempt.limits });
            if (commits) git.commit();
            return { ending };
          }),
          stop: () => {},
        }),
        progress: () => undefined,
      }),
    });
    const session = shell.fixSession;
    assert.ok(session, 'serveShell gives no fix session');
    const result = await session(asked, new AbortController().signal);
    const [run, ...others] = runs;
    assert.ok(run, JSON.stringify(result));
    assert.deepEqual(others, []);
    return { result, ...run, calls: git.calls };
  };

  it('runs the named brewer in a worktree of the head, with its tools, limits and model', async () => {
    const { plan, limits, calls } = await fixed();
    const { brewer, instructions } = shippedBrewer('finer-fine');

    assert.ok(pathInside(workRoot, plan.cwd) !== undefined, plan.cwd);
    assert.ok(
      calls.some((call) => call.includes('add') && call.includes(plan.cwd) && call.includes(HEAD)),
      JSON.stringify(calls),
    );
    const heading = instructions.split('\n').find((line) => line.startsWith('# '));
    assert.ok(heading && plan.prompt.includes(heading), plan.prompt);
    assert.ok(plan.call.tools.includes('Edit'), `${plan.call.tools}`);
    assert.ok(!plan.call.tools.includes('WebFetch'), `${plan.call.tools}`);
    assert.equal(plan.call.model, 'claude-sonnet-5-6');
    assert.equal(plan.call.effort, 'medium');
    assert.equal(limits.maxTurns, brewer.maxTurns);
    assert.equal(limits.commitsSince, HEAD);
    assert.equal(limits.mayCommitNothing, true);
  });

  it('runs the brewer on the model the settings name now', async () => {
    const models = {
      ...setup.models,
      models: { ...setup.models.models, standard: 'claude-sonnet-9' },
    };
    const { plan } = await fixed(request({ settings: settingsNow(setup, { models }) }));

    assert.equal(plan.call.model, 'claude-sonnet-9');
  });

  // Only a backup chain tells the agents apart: without one, the settings' own block runs.
  it('runs the brewer on the backup of the agent the settings name now, logged out', async () => {
    const team = { ...claudeModels({ standard: 'team-model' }), backup: 'spare' };
    const spare = {
      ...claudeModels({ standard: 'spare-model' }),
      settings: { apiKeyHelper: '/home/ann/bin/spare-key-helper' },
    };
    const settings = settingsNow(setup, {
      agent: 'team',
      agents: { ...setup.agents, team, spare },
      models: team,
    });

    const { plan } = await fixed(request({ settings }));

    assert.equal(plan.call.model, 'spare-model');
  });

  it("gives the brewer the repository's tools as the settings list them now", async () => {
    const repositories = setup.repositories.map((each) => ({
      ...each,
      tools: ['run(npm run fresh)'],
    }));
    const { plan } = await fixed(request({ settings: settingsNow(setup, { repositories }) }));

    assert.ok(
      plan.permissions.allow.includes('run(npm run fresh)'),
      JSON.stringify(plan.permissions.allow),
    );
  });

  it("runs the repository's setup as the settings name it now before the brewer", async () => {
    const repositories = setup.repositories.map((each) => ({
      ...each,
      setup: { command: 'npm run fresh-setup', timeout: '5m' },
    }));
    const { plan } = await fixed(request({ settings: settingsNow(setup, { repositories }) }));

    assert.match(JSON.stringify(plan.setup?.run ?? null), /npm run fresh-setup/);
  });

  it('gives the worktree of a second try a branch of its own', async () => {
    const { calls } = await fixed(request({ attempt: 2 }));

    assert.ok(
      calls.some((call) => call.some((arg) => arg.includes('foedrum/12-1/small-fix/2'))),
      JSON.stringify(calls),
    );
  });

  it('tells the brewer the order, why the first try was refused and what a fix asks', async () => {
    const asked = request({ refusedWhy: 'the caller is in price.js' });
    const { plan } = await fixed(asked);

    assert.ok(plan.prompt.includes(ORDER), plan.prompt);
    assert.ok(plan.prompt.includes('the caller is in price.js'), plan.prompt);
    assert.ok(plan.prompt.includes(fixTask(asked)), plan.prompt);
  });

  it('answers with the commit of the brewer and its patch, and pushes nothing', async () => {
    const { result, calls } = await fixed();

    assert.equal(result.kind, 'done', JSON.stringify(result));
    assert.ok(result.kind === 'done');
    assert.equal(result.commit, COMMIT);
    assert.ok(result.patch.includes('+The flag.'), result.patch);
    assert.deepEqual(
      calls.filter((call) => call.includes('push')),
      [],
    );
  });

  it('is unchanged when the brewer committed nothing', async () => {
    const { result } = await fixed(request(), { commits: false });

    assert.deepEqual(result, { kind: 'unchanged' });
  });

  it('names the mistake a gauger ended blocked on', async () => {
    const mistake = 'an order of exactly 100 euro pays full price';
    const { result } = await fixed(request({ brewer: 'gauger' }), { ending: blocked(mistake) });

    assert.equal(result.kind, 'mistake', JSON.stringify(result));
    assert.ok(result.kind === 'mistake' && result.mistake.includes(mistake));
  });

  it('is failed, with the reason, when another brewer ends blocked', async () => {
    const { result } = await fixed(request({ brewer: 'nipper' }), {
      ending: blocked('the flag is in a generated file'),
      commits: false,
    });

    assert.equal(result.kind, 'failed', JSON.stringify(result));
    assert.match(result.kind === 'failed' ? result.reason : '', /generated file/);
  });
});
