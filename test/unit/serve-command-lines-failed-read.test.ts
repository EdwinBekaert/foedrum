// A read of the commands that fails in the timer beside serve's loop (#1939): it ends neither the
// timer nor serve, and the command is said by the next read. runServe over serve.test.ts's shell
// and an in-memory store: nothing starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import type { BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { pauseCommand } from '../helpers/pause-commands.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { virtualTimeline } from '../helpers/virtual-timeline.ts';

const hanging: BrewerRunner = {
  start: () => ({ ended: new Promise(() => {}), stop: () => {} }),
  progress: () => undefined,
};

describe('runServe: a failed read of the commands beside the loop (#1939)', () => {
  const f = serveFixture();

  // `passing` reads of the store go through before the next one throws: 0 fails the reader's own
  // read of the commands, 1 the read of the state that follows it.
  for (const [where, passing] of [
    ['the read of the commands', 0],
    ['the read of the state after it', 1],
  ] as const) {
    it(`says the command at the next read when ${where} fails, and serve goes on`, async () => {
      await sayAtNextRead(passing);
    });
  }

  const sayAtNextRead = async (passing: number): Promise<void> => {
    const timeline = virtualTimeline(t0, 600_000);
    const read = f.store.eventsAfter;
    let failing = false;
    let passed = 0;
    f.store.eventsAfter = (...args) => {
      if (failing) {
        if (passed < passing) {
          passed += 1;
        } else {
          failing = false;
          throw new Error('database is locked');
        }
      }
      return read(...args);
    };
    const told = () => f.lines.filter((line) => line.startsWith('foedrum serve: paused '));
    let afterFailure: string[] | undefined;
    let afterNext: string[] | undefined;
    let waits = 0;
    const code = await runServe(
      f.setup,
      f.shell({
        runner: () => hanging,
        timer: timeline.wait,
        wait: async () => {
          waits += 1;
          if (waits >= 2) f.controller.abort();
        },
        worktrees: async () => {
          const inner = fakeWorktrees({ root: join(f.dir.path, 'acme.web', 'attempts') });
          return {
            ...inner,
            create: async (ref, base) => {
              if (afterNext === undefined) {
                const decision = createCommandLog({
                  store: f.store,
                  recipes: f.setup.recipes,
                }).issue(pauseCommand(undefined, { why: 'night' }), t0);
                assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
                failing = true;
                await timeline.lag(2000);
                afterFailure = told();
                await timeline.lag(2000);
                afterNext = told();
              }
              return inner.create(ref, base);
            },
          };
        },
      }),
    );
    assert.equal(code, 0, f.lines.join('\n'));
    assert.deepStrictEqual(afterFailure, []);
    assert.deepStrictEqual(afterNext, ['foedrum serve: paused all: night']);
    assert.deepStrictEqual(told(), ['foedrum serve: paused all: night']);
  };
});
