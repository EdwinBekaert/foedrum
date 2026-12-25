// The Brewery's cap on check steps through `foedrum serve`'s own wiring: a check of an
// open pull request's merged tree takes a check slot as a check step does, and a Brett step holds
// one too. An in-memory store, fake worktrees, a fake GitHub and a fake check command.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import type { BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { lockTestRun } from '../../src/engine/test-run-slots.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { testGuidance } from '../helpers/brewery-files.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { fakeSettings } from '../helpers/fake-settings.ts';
import { FAKE_COMMIT } from '../helpers/fake-worktrees.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { brewer, config, local, porter, serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

// The cellarman brews, then Brett proposes mutants of its change.
const tasting = JSON.stringify({
  name: 'tasting',
  type: 'brew',
  description: 'Brews an order, then has Brett mutate its change.',
  guidance: testGuidance,
  steps: [
    brewerStep('brew', 'cellarman', { model: 'light', effort: 'small' }),
    brewerStep('brett', 'brett', { model: 'standard', effort: 'moderate' }),
    { action: 'openPullRequest' },
  ],
  testFirst: false,
});

const passing = { exitCode: 0, stdout: 'ok 1\n', stderr: '', output: 'ok 1\n' };

describe('runServe: the cap on check steps (ADR 0526, ADR 0539)', () => {
  const f = serveFixture();
  const { shell } = f;

  const succeeding: BrewerRunner = {
    start: () => ({
      ended: Promise.resolve({
        ending: { kind: 'succeeded', output: { status: 'done', summary: 'Brewed' } },
      }),
      stop: () => {},
    }),
    progress: () => undefined,
  };

  const order = (log: ReturnType<typeof createCommandLog>, issue: number, recipe: string) => {
    const batchId = `${issue}-1`;
    log.issue({ kind: 'order', batchId, order: { issue } }, t0);
    log.issue({ kind: 'route', batchId, recipe, reason: 'label', source: 'label' }, t0);
  };

  /** What a scenario saw while serve ran. */
  interface Seen {
    /** Waits since the base of the pull request moved. */
    waited: number;
    /** Whether the check of the merged tree ran. */
    mergedRan: boolean;
  }

  interface Scenario {
    /** The Brewery's cap on check steps; none when `undefined`. */
    cap: number | undefined;
    /** Whether the check that holds a slot ends at this wait. */
    release: (seen: Seen) => boolean;
    /** Whether serve stops at this wait. */
    stop: (seen: Seen & { released: boolean; checked: boolean }) => boolean;
  }

  /**
   * Batch 13-1 brews, its green passes and its pull request opens. Once it is on tap, batch 14-1 is
   * ordered, and its green runs until `release` says it ends; the base of the pull request moves
   * when that green has started, so the merged tree of 13-1 is due while it holds its slot.
   */
  const heldGreen = async ({ cap, release, stop }: Scenario) => {
    const log = createCommandLog({ store: f.store, recipes: f.setup.recipes });
    order(log, 13, 'porter');
    const mergedRoot = join(f.dir.path, 'merged', 'one.tree');
    const heldWorktree = join(f.dir.path, 'acme.web', 'attempts', '14-1', 'green', '1');
    /** What happened, in order. */
    const timeline: string[] = [];
    let moved = false;
    let released = false;
    let waited = 0;
    let ticks = 0;
    let free: () => void = () => {};
    const exec: ExecProcess = (_file, _args, options) => {
      if (options.cwd === mergedRoot) {
        timeline.push('merged check ran');
        return Promise.resolve(passing);
      }
      if (options.cwd !== heldWorktree) return Promise.resolve(passing);
      timeline.push('green held');
      moved = true;
      return new Promise((resolve) => {
        const stopped = {
          exitCode: null,
          stdout: '',
          stderr: '',
          output: '',
          killed: 'stopped',
        } as const;
        free = () => resolve(passing);
        if (f.controller.signal.aborted) resolve(stopped);
        f.controller.signal.addEventListener('abort', () => resolve(stopped));
      });
    };
    const checked = () => log.state().batches.get('13-1')?.baseChecks ?? [];
    const code = await runServe(
      {
        ...f.setup,
        ...(cap === undefined ? {} : { checkConcurrency: cap }),
        intake: { ...f.setup.intake, pollEveryMs: 0 },
      },
      shell({
        runner: () => succeeding,
        exec,
        push: (repository) =>
          fakeBranchPush({
            // green merged the base at 'b…'; it moves to 'e…' once the second green runs.
            baseTip: async () => (moved ? 'e' : 'b').repeat(40),
            remoteTip: async () => (f.pushes.length > 0 ? FAKE_COMMIT : undefined),
            push: async (commit, branch) => {
              f.pushes.push(`${repository.repo} ${commit} ${branch}`);
            },
          }),
        mergeTree: () => async () => ({ kind: 'clean' }),
        mergedTree: () => async (_head, _tip, use) => use(mergedRoot),
        wait: async () => {
          f.calls.push('wait');
          ticks += 1;
          const state = log.state();
          if (state.batches.get('13-1')?.lane.kind === 'on_tap' && !state.batches.has('14-1')) {
            order(log, 14, 'porter');
          }
          if (moved) waited += 1;
          const seen = { waited, mergedRan: timeline.includes('merged check ran') };
          if (moved && !released && release(seen)) {
            released = true;
            timeline.push('green released');
            free();
          }
          if (stop({ ...seen, released, checked: checked().length > 0 }) || ticks > 120) {
            f.controller.abort();
          }
        },
      }),
    );
    return { code, timeline, checked: checked() };
  };

  /** Waits after the base moved that let the pass hand the merged tree on and the run try to start. */
  const SETTLED = 8;

  it('holds the check of a merged tree while a green holds the only slot, and starts it when the green ends', async () => {
    const { code, timeline, checked } = await heldGreen({
      cap: 1,
      release: ({ waited }) => waited >= SETTLED,
      stop: ({ released, checked }) => released && checked,
    });
    assert.equal(code, 0);
    assert.deepStrictEqual(timeline, ['green held', 'green released', 'merged check ran']);
    assert.equal(checked.length, 1);
    assert.equal(checked[0]?.tip, 'e'.repeat(40));
    assert.equal(checked[0]?.failed, undefined);
    assert.equal(checked[0]?.unchecked, undefined);
  });

  it('records no result for a check of a merged tree that still waits when serve stops', async () => {
    const { code, timeline, checked } = await heldGreen({
      cap: 1,
      release: () => false,
      stop: ({ waited }) => waited >= SETTLED,
    });
    assert.equal(code, 0);
    assert.deepStrictEqual(timeline, ['green held']);
    assert.deepStrictEqual(checked, []);
  });

  it('starts the check of a merged tree at once while a green runs when the Brewery sets no cap: regression test', async () => {
    const { code, timeline, checked } = await heldGreen({
      cap: undefined,
      release: ({ mergedRan }) => mergedRan,
      stop: ({ released, checked }) => released && checked,
    });
    assert.equal(code, 0);
    assert.deepStrictEqual(timeline, ['green held', 'merged check ran', 'green released']);
    assert.equal(checked.length, 1);
    assert.equal(checked[0]?.tip, 'e'.repeat(40));
  });

  /**
   * Batch 13-1 brews and its green is due, under a cap of one, while a brewer's test run holds a
   * lock in the work root when `testRun`. Serve stops once the green ran, or after `SETTLED` waits.
   */
  const greenBesideTestRun = async (testRun: boolean) => {
    const log = createCommandLog({ store: f.store, recipes: f.setup.recipes });
    order(log, 13, 'porter');
    const greenWorktree = join(f.dir.path, 'acme.web', 'attempts', '13-1', 'green', '1');
    let greenRan = false;
    let waits = 0;
    const exec: ExecProcess = async (_file, _args, options) => {
      if (options.cwd === greenWorktree) greenRan = true;
      return passing;
    };
    const lock = testRun ? lockTestRun(f.dir.path, { owner: 'cellarman-12-1-1' }) : undefined;
    try {
      const code = await runServe(
        {
          ...f.setup,
          checkConcurrency: 1,
          intake: { ...f.setup.intake, pollEveryMs: 0 },
        },
        shell({
          runner: () => succeeding,
          exec,
          wait: async () => {
            f.calls.push('wait');
            waits += 1;
            if (greenRan || waits >= SETTLED) f.controller.abort();
          },
        }),
      );
      assert.equal(code, 0);
    } finally {
      lock?.release();
    }
    const green = log.state().batches.get('13-1')?.steps.get('green')?.attempts.get(1);
    return { greenRan, phase: green?.phase };
  };

  it("holds a check step while a brewer's test run holds the only slot, through serve's own wiring (ADR 1788)", async () => {
    const { greenRan, phase } = await greenBesideTestRun(true);
    // The brew ended and the green is due: it waits, and no run took the slot.
    assert.equal(phase, 'scheduled');
    assert.equal(greenRan, false);
  });

  it('runs the check step under a cap of one when no brewer test run holds a slot: regression test', async () => {
    const { greenRan } = await greenBesideTestRun(false);
    assert.equal(greenRan, true);
  });

  describe('with a Brett step', () => {
    /** Batches 13-1 and 14-1 of the `porter` and `tasting` recipes, a Brett step that runs until serve stops. */
    const withBrett = (issues: Record<number, string>, cap: number | undefined) => {
      const files = {
        ...serveInputs().files,
        config: config(cap === undefined ? {} : { checkConcurrency: cap }, {
          testMap: 'brewery',
        }),
        local: local({ workRoot: f.dir.path }),
        brewery: {
          ...readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')),
          recipes: [
            { path: 'recipes/porter.jsonc', text: porter },
            { path: 'recipes/tasting.jsonc', text: tasting },
          ],
          brewers: [{ path: 'brewers/cellarman.md', text: brewer }],
        },
      };
      const ready = serveSetup(serveInputs({ files }));
      assert.ok(ready.kind === 'ready', JSON.stringify(ready));
      const log = createCommandLog({ store: f.store, recipes: ready.setup.recipes });
      for (const [issue, recipe] of Object.entries(issues)) order(log, Number(issue), recipe);
      /** The batches whose Brett attempt started, in order. */
      const brettStarts: string[] = [];
      let brettStarted: () => void = () => {};
      const runner: BrewerRunner = {
        start: (start) => {
          const { ref } = start;
          if (ref.stepId !== 'brett') return succeeding.start(start);
          brettStarts.push(ref.batchId);
          brettStarted();
          return {
            ended: new Promise((resolve) => {
              f.controller.signal.addEventListener('abort', () =>
                resolve({ ending: { kind: 'cancelled' } }),
              );
            }),
            stop: () => {},
          };
        },
        progress: () => undefined,
      };
      return {
        ...ready,
        files,
        log,
        runner,
        brettStarts,
        onBrett: (callback: () => void) => {
          brettStarted = callback;
        },
      };
    };

    it("starts one Brett step at a time under a cap of one, through serve's own wiring: regression test", async () => {
      const { setup, runner, brettStarts } = withBrett({ 13: 'tasting', 14: 'tasting' }, 1);
      let ticks = 0;
      const code = await runServe(
        setup,
        shell({
          runner: () => runner,
          exec: async () => passing,
          wait: async () => {
            f.calls.push('wait');
            ticks += 1;
            if (ticks > 20) f.controller.abort();
          },
        }),
      );
      assert.equal(code, 0);
      assert.equal(brettStarts.length, 1, brettStarts.join(', '));
    });

    it('follows the cap of a foedrum.jsonc saved while it runs: a raised cap starts the next Brett step, a lowered one stops none and holds the next (#1758)', async () => {
      const {
        setup,
        files,
        runner: brett,
        brettStarts,
      } = withBrett({ 13: 'tasting', 14: 'tasting', 15: 'tasting' }, 1);
      const stopped: string[] = [];
      const runner: BrewerRunner = {
        start: (start) => {
          const run = brett.start(start);
          return {
            ended: run.ended,
            stop: () => {
              stopped.push(start.ref.batchId);
              run.stop();
            },
          };
        },
        progress: () => undefined,
      };
      const file = (cap: number) => config({ checkConcurrency: cap }, { testMap: 'brewery' });
      const watched = fakeSettings({ ...files, config: file(1) });
      const save = (cap: number) => watched.write({ config: file(cap) });
      // The clock moves with the ticks, so a saved file is quiet after one.
      let now = t0.getTime();
      const seen: string[] = [];
      let step = 0;
      let at = 0;
      let ticks = 0;
      const code = await runServe(
        setup,
        shell({
          runner: () => runner,
          exec: async () => passing,
          settings: watched.settings,
          clock: () => new Date(now),
          wait: async () => {
            f.calls.push('wait');
            ticks += 1;
            now += 5000;
            // Under a cap of one, the first Brett step runs and no other starts.
            if (step === 0 && brettStarts.length === 1) {
              step = 1;
              at = ticks;
            }
            if (step === 1 && ticks === at + 6) {
              seen.push(`cap 1: ${brettStarts.join(' ')}`);
              step = 2;
              save(2);
            }
            if (step === 2 && brettStarts.length === 2) {
              step = 3;
              at = ticks;
              save(1);
            }
            if (step === 3 && ticks === at + 6) {
              seen.push(`cap lowered to 1: ${brettStarts.join(' ')}; stopped ${stopped.length}`);
              step = 4;
            }
            if (step === 4 || ticks > 120) f.controller.abort();
          },
        }),
      );
      assert.equal(code, 0);
      assert.deepStrictEqual(seen, ['cap 1: 13-1', 'cap lowered to 1: 13-1 14-1; stopped 0']);
    });

    /**
     * Batch 13-1 opens its pull request; batch 14-1 is ordered then, and its Brett step runs until
     * serve stops. The base of the pull request moves when Brett has started, so the merged tree of
     * 13-1 is due while Brett holds its slot. Returns what ran in the merged folder, and the phases
     * of the slot records of 13-1.
     */
    const mergedAfterBrett = async (cap: number | undefined) => {
      const { setup, log, runner, brettStarts, onBrett } = withBrett({ 13: 'porter' }, cap);
      const mergedRoot = join(f.dir.path, 'merged', 'one.tree');
      const ran: string[] = [];
      let moved = false;
      let waited = 0;
      onBrett(() => {
        moved = true;
      });
      const exec: ExecProcess = async (file, _args, options) => {
        ran.push(`${file} in ${options.cwd}`);
        return passing;
      };
      const code = await runServe(
        { ...setup, intake: { ...setup.intake, pollEveryMs: 0 } },
        shell({
          runner: () => runner,
          exec,
          push: (repository) =>
            fakeBranchPush({
              baseTip: async () => (moved ? 'e' : 'b').repeat(40),
              remoteTip: async () => (f.pushes.length > 0 ? FAKE_COMMIT : undefined),
              push: async (commit, branch) => {
                f.pushes.push(`${repository.repo} ${commit} ${branch}`);
              },
            }),
          mergeTree: () => async () => ({ kind: 'clean' }),
          mergedTree: () => async (_head, _tip, use) => use(mergedRoot),
          wait: async () => {
            f.calls.push('wait');
            const state = log.state();
            if (state.batches.get('13-1')?.lane.kind === 'on_tap' && !state.batches.has('14-1')) {
              order(log, 14, 'tasting');
            }
            if (moved) waited += 1;
            if (waited >= SETTLED || f.calls.length > 120) f.controller.abort();
          },
        }),
      );
      assert.equal(code, 0);
      assert.deepStrictEqual(brettStarts, ['14-1']);
      const phases = f.store
        .eventsAfter(0)
        .flatMap(({ event }) =>
          event.type === 'pull_request.base_check_slot' && event.batchId === '13-1'
            ? [event.phase]
            : [],
        );
      return { ran: ran.filter((line) => line.endsWith(mergedRoot)), phases };
    };

    it("holds the check of a merged tree while a Brett step holds the only slot, through serve's own wiring", async () => {
      const { ran, phases } = await mergedAfterBrett(1);
      // It waits, not absent: its wait is recorded, and no run ever took the slot.
      assert.equal(phases.at(-1), 'waits', phases.join(', '));
      assert.deepStrictEqual(ran, []);
    });

    it('runs the check of a merged tree while a Brett step runs when the Brewery sets no cap: regression test', async () => {
      const { ran, phases } = await mergedAfterBrett(undefined);
      assert.ok(ran.length > 0, 'the check of the merged tree is due in this fixture');
      assert.deepStrictEqual(phases, []);
    });
  });
});
