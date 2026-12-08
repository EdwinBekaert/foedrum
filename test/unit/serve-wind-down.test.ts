// `foedrum serve` while the Brewery winds down (ADR 0472), through runServe: serve goes on while a
// batch brews, stops by itself once none does, and says so on its live line and its last line;
// Ctrl+C still stops it at once. The wind-down is written to the store as another process writes
// it, after serve began. In-memory store, fake worktrees and a fake GitHub.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import type { BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { behave, fakeBrewerRunner, question } from '../helpers/fake-brewer-runner.ts';
import { fakeScreen } from '../helpers/fake-screen.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { virtualTimeline } from '../helpers/virtual-timeline.ts';
import { windDownCommand } from '../helpers/wind-down.ts';

const LINE =
  'winding down: 2 batches still brewing, nothing new starts; serve stops when none brews';

describe('runServe while the Brewery winds down (#1239)', () => {
  const f = serveFixture();

  const log = () => createCommandLog({ store: f.store, recipes: f.setup.recipes });
  const lane = (batchId: string) => log().state().batches.get(batchId)?.lane.kind;
  /** The wind-down a person typed in another terminal: serve reads it from the store. */
  const windDown = (): void => {
    const decision = log().issue(windDownCommand({ by: 'ann' }), t0);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  /** Orders #13 and routes it to stout, beside the fixture's 12-1. */
  const orderThirteen = (): void => {
    for (const command of [
      { kind: 'order', batchId: '13-1', order: { issue: 13 } },
      { kind: 'route', batchId: '13-1', recipe: 'stout', reason: 'label', source: 'label' },
    ] as const) {
      assert.equal(log().issue(command, t0).kind, 'accepted');
    }
  };
  /** A runner whose attempts all end, as brewed, once `gate` opens. */
  const gated = (gate: Promise<void>): BrewerRunner => ({
    start: () => ({
      ended: gate.then(
        () =>
          ({
            ending: {
              kind: 'succeeded',
              output: { status: 'done', summary: 'Brewed', assumptions: [] },
            },
          }) as const,
      ),
      stop: () => {},
    }),
    progress: () => undefined,
  });
  /** The last line serve printed. */
  const lastLine = (): string => f.lines.at(-1) ?? '';

  it('goes on while a batch brews, and stops by itself once it is on tap, saying that nothing brews', async () => {
    let open: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const seen: (string | undefined)[] = [];
    let waits = 0;
    const wait = async () => {
      waits++;
      if (waits === 1) windDown();
      seen.push(lane('12-1'));
      if (waits === 4) open();
      // A guard against a serve that never stops: the test then fails on its own lines.
      if (waits > 80) f.controller.abort();
    };
    const ran = await runServe(f.setup, f.shell({ runner: () => gated(gate), wait }));
    assert.equal(ran, 0, f.lines.join('\n'));
    assert.equal(f.controller.signal.aborted, false, 'serve stopped itself, not Ctrl+C');
    assert.deepStrictEqual(seen.slice(0, 4), ['brewing', 'brewing', 'brewing', 'brewing']);
    assert.equal(lane('12-1'), 'on_tap');
    assert.match(lastLine(), /^foedrum serve: .*nothing brews/);
    assert.deepStrictEqual([f.lock.held, f.closed], [false, 1]);
  });

  it('stops by itself once every batch is on tap or Stuck', async () => {
    orderThirteen();
    // 13-1 goes Stuck, as a person's stop makes it.
    assert.equal(
      log().issue({ kind: 'stop', order: { issue: 13 }, by: 'ann', via: 'terminal' }, t0).kind,
      'accepted',
    );
    let waits = 0;
    const wait = async () => {
      waits++;
      if (waits === 1) windDown();
      if (waits > 80) f.controller.abort();
    };
    const ran = await runServe(f.setup, f.shell({ wait }));
    assert.equal(ran, 0, f.lines.join('\n'));
    assert.equal(f.controller.signal.aborted, false, 'serve stopped itself, not Ctrl+C');
    assert.deepStrictEqual([lane('12-1'), lane('13-1')], ['on_tap', 'stuck']);
    assert.match(lastLine(), /^foedrum serve: .*nothing brews/);
  });

  it('stops by itself once a batch that asked a question waits for its answer: it does not brew', async () => {
    orderThirteen();
    // 12-1 brews to its end; 13-1's brewer asks a question and the batch waits for a person.
    const asking: BrewerRunner = {
      start: ({ ref }) => ({
        ended: Promise.resolve(
          ref.batchId === '13-1'
            ? { ending: { kind: 'needs_input', questions: [question] } as const }
            : {
                ending: {
                  kind: 'succeeded',
                  output: { status: 'done', summary: 'Brewed', assumptions: [] },
                } as const,
              },
        ),
        stop: () => {},
      }),
      progress: () => undefined,
    };
    let waits = 0;
    const wait = async () => {
      waits++;
      if (waits === 1) windDown();
      if (waits > 80) f.controller.abort();
    };
    const ran = await runServe(f.setup, f.shell({ runner: () => asking, wait }));
    assert.equal(ran, 0, f.lines.join('\n'));
    assert.equal(f.controller.signal.aborted, false, 'serve stopped itself, not Ctrl+C');
    const asked = log().state().batches.get('13-1')?.lane;
    assert.equal(asked?.kind, 'stuck');
    assert.equal(asked?.kind === 'stuck' ? asked.reason.kind : undefined, 'needs_input');
    assert.equal(lane('12-1'), 'on_tap');
    assert.match(lastLine(), /^foedrum serve: .*nothing brews/);
  });

  it('stops by itself while a batch is still Ordered and another waits on it: neither brews', async () => {
    // 13-1 stays Ordered, which a wind-down never routes; 14-1 waits on it as a sibling.
    for (const command of [
      { kind: 'order', batchId: '13-1', order: { issue: 13 } },
      { kind: 'order', batchId: '14-1', order: { issue: 14 } },
      { kind: 'wait', batchId: '14-1', on: { kind: 'sibling', batchId: '13-1' } },
    ] as const) {
      assert.equal(log().issue(command, t0).kind, 'accepted', JSON.stringify(command));
    }
    let waits = 0;
    const wait = async () => {
      waits++;
      if (waits === 1) windDown();
      if (waits > 80) f.controller.abort();
    };
    const ran = await runServe(f.setup, f.shell({ wait }));
    assert.equal(ran, 0, f.lines.join('\n'));
    assert.equal(f.controller.signal.aborted, false, 'serve stopped itself, not Ctrl+C');
    assert.deepStrictEqual(
      [lane('12-1'), lane('13-1'), lane('14-1')],
      ['on_tap', 'ordered', 'conditioning'],
    );
    assert.match(lastLine(), /^foedrum serve: .*nothing brews/);
  });

  it('records the end of the wind-down as it stops, so the next serve takes orders', async () => {
    let waits = 0;
    const wait = async () => {
      waits++;
      if (waits === 1) windDown();
      if (waits > 80) f.controller.abort();
    };
    assert.equal(await runServe(f.setup, f.shell({ wait })), 0, f.lines.join('\n'));
    assert.deepStrictEqual(
      f.types().filter((type) => type.startsWith('wind_down')),
      ['wind_down.started', 'wind_down.ended'],
    );
  });

  describe('on a terminal, over batches that hang', () => {
    /** Serves for 30 s of a virtual clock; the wind-down comes at 10 s when `winding` is set. */
    const served = async (winding: boolean, beside: () => void = () => {}) => {
      orderThirteen();
      beside();
      const screen = fakeScreen(220);
      const timeline = virtualTimeline(t0, 30_000);
      const runner = fakeBrewerRunner(() =>
        behave.hang({ lastProgressAt: t0, turnsWithoutProgress: 0, turn: 3 }),
      );
      let wound = !winding;
      const shell = f.shell({
        clock: timeline.clock,
        // After serve began: a wind-down it finds at its start is a left-over one.
        wait: (ms, signal) => {
          if (!wound && timeline.clock().getTime() >= t0.getTime() + 10_000) {
            wound = true;
            windDown();
          }
          return timeline.wait(ms, signal);
        },
        signal: timeline.controller.signal,
        out: (line) => {
          f.lines.push(line);
          screen.print(line);
        },
        liveLines: screen.liveLines,
        runner: () => runner,
      });
      const code = await runServe(f.setup, shell);
      return { code, screen, timeline };
    };

    it('says on its live line how many batches still brew, and that nothing new starts', async () => {
      const { code, screen } = await served(true);
      assert.equal(code, 0, f.lines.join('\n'));
      assert.ok(
        screen.rewrites().some((line) => line.includes(LINE)),
        screen.rewrites().join('\n'),
      );
    });

    it('leads its lines with the wind-down as a line of its own above the line of each batch (#1667)', async () => {
      const { code, screen } = await served(true);
      assert.equal(code, 0, f.lines.join('\n'));
      const winding = screen.frames().filter((frame) => frame.some((line) => line.includes(LINE)));
      assert.ok(winding.length > 0, screen.rewrites().join('\n'));
      for (const frame of winding) {
        assert.equal(frame.length, 3, frame.join('\n'));
        assert.equal(frame[0]?.slice(2), LINE);
        assert.match(frame[1] ?? '', /^[|/\\-] #1[23] brewed /);
        assert.match(frame[2] ?? '', /^[|/\\-] #1[23] brewed /);
      }
    });

    it('counts only the batches that brew, not one that is Ordered or waits as a sibling', async () => {
      const { code, screen } = await served(true, () => {
        for (const command of [
          { kind: 'order', batchId: '14-1', order: { issue: 14 } },
          { kind: 'order', batchId: '15-1', order: { issue: 15 } },
          { kind: 'wait', batchId: '15-1', on: { kind: 'sibling', batchId: '12-1' } },
        ] as const) {
          assert.equal(log().issue(command, t0).kind, 'accepted', JSON.stringify(command));
        }
      });
      assert.equal(code, 0, f.lines.join('\n'));
      assert.deepStrictEqual(
        [lane('12-1'), lane('13-1'), lane('14-1'), lane('15-1')],
        ['brewing', 'brewing', 'ordered', 'conditioning'],
      );
      const winding = screen.rewrites().filter((line) => /winding down/.test(line));
      assert.ok(
        winding.some((line) => line.includes(LINE)),
        screen.rewrites().join('\n'),
      );
      assert.ok(!winding.some((line) => /winding down: [^2]/.test(line)), winding.join('\n'));
    });

    it('stops at once on Ctrl+C while batches brew, saying only that it stopped', async () => {
      const { code, timeline } = await served(true);
      assert.equal(code, 0, f.lines.join('\n'));
      assert.equal(timeline.controller.signal.aborted, true, 'serve ran until Ctrl+C');
      assert.deepStrictEqual([lane('12-1'), lane('13-1')], ['brewing', 'brewing']);
      assert.equal(lastLine(), 'foedrum serve: stopped');
      assert.ok(!f.lines.some((line) => /nothing brews/.test(line)), f.lines.join('\n'));
    });

    it('says nothing of a wind-down on its live line while none winds: regression test', async () => {
      const { code, screen } = await served(false);
      assert.equal(code, 0, f.lines.join('\n'));
      const lines = screen.rewrites();
      assert.ok(
        lines.some((line) => line.includes('brew #1')),
        lines.join('\n'),
      );
      assert.ok(!lines.some((line) => /winding down/.test(line)), lines.join('\n'));
    });
  });
});
