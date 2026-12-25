// `concurrency` and `checkConcurrency` taken over by a running `foedrum serve` once a reported change
// of foedrum.jsonc is quiet (#1758): a raised count opens places the intake fills, a lowered one
// stops nothing and holds what is new until fewer brew than the count, a file that does not pass
// keeps the last counts with one line, and the lock records the counts for `foedrum status`. An
// in-memory store, fake worktrees and a fake GitHub; the file is text the test changes between waits.

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import type { BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { DriverLockOptions } from '../../src/engine/driver-lock.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { fakeSettings } from '../helpers/fake-settings.ts';
import { config, local, serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

describe('runServe: the counts taken over from a changed foedrum.jsonc (#1758)', () => {
  const f = serveFixture();
  const { shell } = f;

  const intakeSetup = (fields: Record<string, unknown>) => {
    const result = serveSetup(
      serveInputs({
        files: {
          ...serveInputs().files,
          config: config(fields),
          local: local({ workRoot: f.dir.path }),
        },
      }),
    );
    assert.equal(result.kind, 'ready', result.kind === 'refused' ? result.problems.join('\n') : '');
    return result.kind === 'ready' ? result.setup : assert.fail();
  };
  const hanging: BrewerRunner = {
    start: () => ({ ended: new Promise(() => {}), stop: () => {} }),
    progress: () => undefined,
  };
  /** A store with no order in it, which serve closes as it closes the one of beforeEach. */
  const empty = (): EventStore => {
    const inner = openSqliteEventStore(':memory:');
    return { ...inner, close: () => void f.closed++ };
  };

  let now = t0.getTime();
  beforeEach(() => {
    now = t0.getTime();
  });
  const log = () => createCommandLog({ store: f.store, recipes: f.setup.recipes });
  const lane = (batchId: string) => log().state().batches.get(batchId)?.lane.kind;
  const said = (text: string): number =>
    f.lines.filter((line) => line === `foedrum serve: ${text}`).length;

  /** The files the shell reads, whose foedrum.jsonc is `text` until a test saves another. */
  const watched = (text: string) =>
    fakeSettings({ ...serveInputs().files, config: text, local: local({ workRoot: f.dir.path }) });

  /**
   * Serve over the Brewery issues `numbers`, each labelled for the recipe stout, whose hanging runner
   * never ends an attempt; `onWait` runs at every wait with the number of waits so far, and may save
   * the foedrum.jsonc the shell reads. Serve stops once `stop` holds, or at 300 waits.
   */
  const serving = async (
    start: Record<string, unknown>,
    numbers: number[],
    file: ReturnType<typeof watched>,
    onWait: (waits: number) => void,
    stop: () => boolean,
    more: Parameters<typeof shell>[0] = {},
  ) => {
    f.store = empty();
    f.setup = intakeSetup(start);
    const github = fakeGitHubApi({
      login: 'ann',
      issues: {
        'acme/brewery': numbers.map((number) => ({
          number,
          labels: ['recipe:stout'],
          author: 'ann',
          body: 'Add it.',
        })),
      },
    });
    let waits = 0;
    const code = await runServe(
      { ...f.setup, intake: { ...f.setup.intake, pollEveryMs: 0 } },
      shell({
        fetch: github.fetch,
        runner: () => hanging,
        settings: file.settings,
        clock: () => new Date(now),
        wait: async () => {
          f.calls.push('wait');
          waits += 1;
          now += 5000;
          // Lets the pass underway go on between ticks, as the real wait does.
          await new Promise((resolve) => setTimeout(resolve, 1));
          onWait(waits);
          if (stop() || waits > 300) f.controller.abort();
        },
        ...more,
      }),
    );
    return { code, waits };
  };

  it('orders the issue the intake held at the next tick once foedrum.jsonc raises concurrency, and says so once', async () => {
    const file = watched(config({ concurrency: 2 }));
    let heldFor = 0;
    let raised = false;
    let orderedBefore: string | undefined = 'not read';
    const { code } = await serving(
      { concurrency: 2 },
      [12, 13, 14],
      file,
      () => {
        if (!raised && lane('12-1') === 'brewing' && lane('13-1') === 'brewing') heldFor += 1;
        if (!raised && heldFor >= 6) {
          orderedBefore = lane('14-1');
          raised = true;
          file.write({ config: config({ concurrency: 3 }) });
        }
      },
      () => lane('14-1') === 'brewing',
    );
    assert.equal(code, 0);
    assert.equal(orderedBefore, undefined, 'the third issue waited while two brewed');
    assert.equal(lane('14-1'), 'brewing');
    assert.equal(said('concurrency 2 -> 3'), 1, f.lines.join('\n'));
  });

  it('stops no batch when foedrum.jsonc lowers concurrency, and orders nothing until fewer brew than the new count', async () => {
    const file = watched(config({ concurrency: 3 }));
    let lowered = false;
    let loweredAt = 0;
    let cancelled = 0;
    const seen: string[] = [];
    const { code } = await serving(
      { concurrency: 3 },
      [12, 13, 14, 15],
      file,
      (waits) => {
        const brewing = ['12-1', '13-1', '14-1'].filter((id) => lane(id) === 'brewing');
        if (!lowered && brewing.length === 3) {
          lowered = true;
          loweredAt = waits;
          file.write({ config: config({ concurrency: 1 }) });
        }
        if (!lowered) return;
        // Six ticks after: nothing stopped, nothing new. Then one by one the batches end.
        if (waits === loweredAt + 6) {
          seen.push(`brewing ${brewing.join(' ')}`, `15-1 ${lane('15-1') ?? 'not ordered'}`);
          for (const id of ['12-1', '13-1']) {
            log().issue({ kind: 'cancel', batchId: id, by: 'ann', via: 'terminal' }, new Date(now));
          }
          cancelled = waits;
        }
        if (cancelled > 0 && waits === cancelled + 6) {
          seen.push(`one left: 15-1 ${lane('15-1') ?? 'not ordered'}`);
          log().issue(
            { kind: 'cancel', batchId: '14-1', by: 'ann', via: 'terminal' },
            new Date(now),
          );
        }
      },
      () => lane('15-1') === 'brewing',
    );
    assert.equal(code, 0);
    assert.deepStrictEqual(seen, [
      'brewing 12-1 13-1 14-1',
      '15-1 not ordered',
      'one left: 15-1 not ordered',
    ]);
    assert.equal(lane('15-1'), 'brewing');
    assert.equal(said('concurrency 3 -> 1'), 1, f.lines.join('\n'));
  });

  it('keeps the last counts that passed while foedrum.jsonc does not, says so in one line, and follows it again once it does', async () => {
    const file = watched(config({ concurrency: 2 }));
    let step = 0;
    let at = 0;
    const { code } = await serving(
      { concurrency: 2 },
      [12, 13, 14],
      file,
      (waits) => {
        const both = lane('12-1') === 'brewing' && lane('13-1') === 'brewing';
        if (step === 0 && both) {
          step = 1;
          at = waits;
          file.write({ config: '{ "concurrency": ' });
        }
        if (step === 1 && waits === at + 8) {
          // Eight ticks with a broken file: the third issue is still held.
          assert.equal(lane('14-1'), undefined);
          step = 2;
          file.write({ config: config({ concurrency: 3 }) });
        }
      },
      () => lane('14-1') === 'brewing',
    );
    assert.equal(code, 0);
    const problems = f.lines.filter((line) => line.includes('foedrum.jsonc'));
    assert.equal(problems.length, 1, f.lines.join('\n'));
    // Where and what, as a start's refusal of the same file says it.
    assert.match(problems[0] ?? '', /foedrum\.jsonc: Unexpected end of input at line 1, column 18/);
    assert.equal(said('concurrency 2 -> 3'), 1, f.lines.join('\n'));
  });

  it('says nothing and orders as before while foedrum.jsonc keeps the counts serve started with: regression test', async () => {
    const file = watched(config({ concurrency: 2 }));
    let at = 0;
    const { code } = await serving(
      { concurrency: 2 },
      [12, 13, 14],
      file,
      (waits) => {
        if (at === 0 && lane('12-1') === 'brewing' && lane('13-1') === 'brewing') at = waits;
      },
      () => at > 0 && f.calls.length > at + 8,
    );
    assert.equal(code, 0);
    assert.equal(lane('14-1'), undefined);
    assert.deepStrictEqual(
      f.lines.filter((line) => line.includes('concurrency') || line.includes('foedrum.jsonc')),
      [],
    );
  });

  it('keeps the counts it started with when the shell reads no file: regression test', async () => {
    const lines: string[] = [];
    f.store = empty();
    f.setup = intakeSetup({ concurrency: 2 });
    const github = fakeGitHubApi({
      login: 'ann',
      issues: {
        'acme/brewery': [12, 13, 14].map((number) => ({
          number,
          labels: ['recipe:stout'],
          author: 'ann',
          body: 'x',
        })),
      },
    });
    let waits = 0;
    const code = await runServe(
      { ...f.setup, intake: { ...f.setup.intake, pollEveryMs: 0 } },
      shell({
        fetch: github.fetch,
        runner: () => hanging,
        out: (line) => lines.push(line),
        clock: () => new Date(now),
        wait: async () => {
          waits += 1;
          now += 5000;
          await new Promise((resolve) => setTimeout(resolve, 1));
          if (waits > 25) f.controller.abort();
        },
      }),
    );
    assert.equal(code, 0);
    assert.equal(lane('12-1'), 'brewing');
    assert.equal(lane('13-1'), 'brewing');
    assert.equal(lane('14-1'), undefined);
    assert.deepStrictEqual(
      lines.filter((line) => line.includes('concurrency')),
      [],
    );
  });

  describe('what the lock records for foedrum status', () => {
    it('is given the counts serve starts with when the lock is taken', async () => {
      const taken: DriverLockOptions[] = [];
      f.setup = intakeSetup({ concurrency: 2, checkConcurrency: 3 });
      const code = await runServe(
        f.setup,
        shell({
          lock: (_workRoot, options) => {
            taken.push(options);
            return f.lock;
          },
        }),
      );
      assert.equal(code, 0);
      assert.equal(taken[0]?.concurrency, 2);
      assert.equal(taken[0]?.checkConcurrency, 3);
    });

    it('records the counts again at each change of foedrum.jsonc, and only then', async () => {
      const file = watched(config({ concurrency: 2 }));
      let step = 0;
      let at = 0;
      const { code } = await serving(
        { concurrency: 2 },
        [12],
        file,
        (waits) => {
          if (step === 0 && lane('12-1') === 'brewing') {
            step = 1;
            at = waits;
            file.write({ config: config({ concurrency: 3, checkConcurrency: 2 }) });
          }
          if (step === 1 && waits === at + 4) {
            step = 2;
            file.write({ config: config({ concurrency: 3 }) });
          }
        },
        () => step === 2 && f.calls.length > at + 10,
      );
      assert.equal(code, 0);
      assert.deepStrictEqual(f.lock.recorded, [
        { concurrency: 3, checkConcurrency: 2 },
        { concurrency: 3 },
      ]);
    });
  });
});
