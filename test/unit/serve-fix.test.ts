// serve's session of a small fix where its brewer does not end done, and what of a repository's
// settings reaches it. A fake runner and worktree; no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import type { AttemptPlan } from '../../src/brewers/agent.ts';
import { type ServeSetup, serveSetup } from '../../src/cli/serve-config.ts';
import { fixSessionOf } from '../../src/cli/serve-fix.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import type { Ending } from '../../src/engine/decide.ts';
import type { FixRequest } from '../../src/engine/fix-session.ts';
import type { AttemptWorktrees } from '../../src/workspace/attempt-worktrees-git.ts';
import { ok, suiteFolders } from '../helpers/attempt-worktrees.ts';
import { agentsFile } from '../helpers/models.ts';
import { webConfig } from '../helpers/review-verdict.ts';
import { local, serveInputs } from '../helpers/serve-brewery.ts';

const HEAD = '12'.repeat(20);

const request = (fields: Partial<FixRequest> = {}): FixRequest => ({
  batchId: '12-1',
  pullRequest: 'https://github.com/acme/web/pull/1',
  head: HEAD,
  brewer: 'finer-fine',
  order: 'Inline the helper halve.',
  ...fields,
});

describe('the session of a small fix that does not end done', () => {
  const nextFolder = suiteFolders('serve-fix');
  let setup: ServeSetup;

  beforeEach(() => {
    const workRoot = nextFolder();
    const { files } = serveInputs();
    const models = { light: 'claude-haiku-5-5', standard: 'claude-sonnet-5-6' };
    const made = serveSetup(
      serveInputs({
        files: {
          ...files,
          config: webConfig(),
          local: local({ workRoot }),
          models: agentsFile({ claude_sub: { models, efforts: { moderate: 'medium' } } }),
          brewery: readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')),
        },
      }),
    );
    if (made.kind !== 'ready') return assert.fail(made.problems.join('; '));
    setup = { ...made.setup, workRoot };
  });

  const session = (ending: Ending, plans: AttemptPlan[] = [], at: ServeSetup = setup) =>
    fixSessionOf({
      setup: at,
      git: async () => ok(`${HEAD}\n`),
      platform: 'linux',
      worktrees: async () =>
        ({
          create: async () => ({ path: at.workRoot, branch: 'foedrum/12-1/small-fix/1' }),
        }) as unknown as AttemptWorktrees,
      runner: (_claude, plan) => ({
        start: () => ({
          ended: plan().then((made) => {
            plans.push(made);
            return { ending };
          }),
          stop: () => {},
        }),
        progress: () => undefined,
      }),
    });

  const run = (ending: Ending, asked = request()) =>
    session(ending)(asked, new AbortController().signal);

  it('is failed with the reason of a failure', async () => {
    const result = await run({ kind: 'failed', retryable: false, reason: 'the model is busy' });

    assert.deepEqual(result, { kind: 'failed', reason: 'the model is busy' });
  });

  it('is failed with what the brewer asked', async () => {
    const asked = (q: string) => ({ q, options: ['a', 'b'], recommended: 'a', whyBlocking: 'x' });
    const result = await run({
      kind: 'needs_input',
      questions: [asked('Which flag?'), asked('Which file?')],
    });

    assert.deepEqual(result, { kind: 'failed', reason: 'it asked: Which flag? Which file?' });
  });

  it('is failed where the attempt was cancelled', async () => {
    assert.deepEqual(await run({ kind: 'cancelled' }), {
      kind: 'failed',
      reason: 'it was cancelled',
    });
  });

  const failed: Ending = { kind: 'failed', retryable: false, reason: 'no matter' };

  it('stops a session that runs past the deadline of its brewer', async () => {
    const found = setup.fixBrewer('finer-fine') ?? assert.fail('no finer-fine brewer');
    const late = { ...found, brewer: { ...found.brewer, deadline: '0s' } };
    const result = await fixSessionOf({
      setup: { ...setup, fixBrewer: () => late },
      git: async () => ok(`${HEAD}\n`),
      platform: 'linux',
      worktrees: async () =>
        ({
          create: async () => ({ path: setup.workRoot, branch: 'foedrum/12-1/small-fix/1' }),
        }) as unknown as AttemptWorktrees,
      runner: () => {
        let stop: () => void = () => {};
        const ended = new Promise<{ ending: Ending }>((resolve) => {
          // Holds the process open, since a deadline's timer does not, and ends a session that
          // nothing stops.
          const hang = setTimeout(() => resolve({ ending: failed }), 5_000);
          stop = () => {
            clearTimeout(hang);
            resolve({ ending: { kind: 'cancelled' } });
          };
        });
        return { start: () => ({ ended, stop: () => stop() }), progress: () => undefined };
      },
    })(request(), new AbortController().signal);

    assert.deepEqual(result, { kind: 'failed', reason: 'it was cancelled' });
  });

  it('reads the change it shows as committed, past a replace ref of the clone', async () => {
    const commit = '34'.repeat(20);
    const asked: [string | undefined, string | undefined][] = [];
    const read: string[] = [];
    const result = await fixSessionOf({
      setup,
      git: async (_cwd, args, options) => {
        const command = args.find((arg) => !arg.startsWith('-'));
        asked.push([command, options?.env?.GIT_NO_REPLACE_OBJECTS]);
        if (command === 'log') read.push(...args);
        return ok(command === 'log' ? '+The flag.\n' : `${commit}\n`);
      },
      platform: 'linux',
      worktrees: async () =>
        ({
          create: async () => ({ path: setup.workRoot, branch: 'foedrum/12-1/small-fix/1' }),
        }) as unknown as AttemptWorktrees,
      runner: () => ({
        start: () => ({
          ended: Promise.resolve({ ending: { kind: 'succeeded' } as Ending }),
          stop: () => {},
        }),
        progress: () => undefined,
      }),
    })(request(), new AbortController().signal);

    assert.deepEqual(result, { kind: 'done', commit, patch: '+The flag.\n' });
    assert.deepEqual(asked, [
      ['rev-parse', '1'],
      ['log', '1'],
    ]);
    // Every commit the push would take, each with its author, its message and its own change.
    for (const flag of ['--pretty=fuller', '--patch', '--reverse', '--diff-merges=first-parent']) {
      assert.ok(read.includes(flag), `${flag} is not in git ${read.join(' ')}`);
    }
    assert.deepEqual(read.slice(-3), [commit, `^${HEAD}`, '--']);
  });

  it("stops the running brewer when serve's stop asks for it", async () => {
    const stop = new AbortController();
    let stops = 0;
    let end: () => void = () => assert.fail('no attempt started');
    let running: () => void = () => {};
    const begun = new Promise<void>((resolve) => {
      running = resolve;
    });
    const result = fixSessionOf({
      setup,
      git: async () => ok(`${HEAD}\n`),
      platform: 'linux',
      worktrees: async () =>
        ({
          create: async () => ({ path: setup.workRoot, branch: 'foedrum/12-1/small-fix/1' }),
        }) as unknown as AttemptWorktrees,
      runner: () => ({
        start: () => ({
          ended: new Promise<{ ending: Ending }>((resolve) => {
            end = () => resolve({ ending: { kind: 'cancelled' } });
            running();
          }),
          stop: () => {
            stops += 1;
          },
        }),
        progress: () => undefined,
      }),
    })(request(), stop.signal);
    await begun;
    stop.abort();
    const stopped = stops;
    end();
    await result;

    assert.equal(stopped, 1);
  });

  it('reads no mistake in the code from a gauger that its environment blocked', async () => {
    const result = await run(
      { kind: 'blocked', blockerKind: 'environment', summary: 'npm is not there' },
      request({ brewer: 'gauger' }),
    );

    assert.deepEqual(result, { kind: 'failed', reason: 'npm is not there' });
  });

  it('refuses a brewer the Brewery has no file of', async () => {
    await assert.rejects(run(failed, request({ brewer: 'nobody' })), /no brewer file nobody/);
  });

  it('refuses a pull request of a repository that is not the Brewery’s', async () => {
    const pullRequest = 'https://github.com/acme/other/pull/1';

    await assert.rejects(run(failed, request({ pullRequest })), /acme\/other is no repository/);
  });

  it("hands the brewer the repository's line of changed tests and its setup", async () => {
    const repositories = setup.repositories.map((each) => ({
      ...each,
      setup: { command: 'npm ci', timeout: '5m' },
      checks: { ...each.checks, testChanged: 'node changed.js {base}' },
    }));
    const plans: AttemptPlan[] = [];
    await session(failed, plans, { ...setup, repositories })(
      request(),
      new AbortController().signal,
    );
    const [plan] = plans;

    assert.ok(plan?.prompt.includes(`node changed.js ${HEAD}`), plan?.prompt);
    assert.ok(plan?.setup, 'no setup before the brewer');
  });

  it('gives a brewer the model and the effort of its recipe step', () => {
    // The shipped recipes name blender with the strong model, and cellarman with larger effort.
    assert.equal(setup.fixBrewer('blender')?.brewer.model, 'strong');
    assert.equal(setup.fixBrewer('cellarman')?.brewer.effort, 'larger');
  });

  it('gives a brewer no recipe names the standard model at moderate effort', () => {
    const { brewer } = setup.fixBrewer('barkeeper') ?? assert.fail('no barkeeper brewer');

    assert.equal(brewer.model, 'standard');
    assert.equal(brewer.effort, 'moderate');
    assert.equal(setup.fixBrewer('nobody'), undefined);
  });
});
