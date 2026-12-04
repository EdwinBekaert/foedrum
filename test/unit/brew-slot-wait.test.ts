// `foedrum brew` of an order that continued and waits for a slot of the open-order limit (ADR 0464).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runBrew } from '../../src/cli/brew.ts';
import { brewFixture, request } from '../helpers/brew-fixture.ts';
import { behave } from '../helpers/fake-brewer-runner.ts';
import { continueCommand, pauseCommand } from '../helpers/pause-commands.ts';

describe('runBrew of a continued order (ADR 0464)', () => {
  const f = brewFixture();
  const { log, shell } = f;
  const t0 = new Date('2026-10-22T12:00:00.000Z');

  /** Order #13 open, then #12 ordered, routed, paused and continued. */
  const continuedAmong = (): void => {
    const commands = [
      { kind: 'order', batchId: '13-1', order: { issue: 13 } },
      { kind: 'order', batchId: '12-1', order: { issue: 12 } },
      { kind: 'route', batchId: '12-1', recipe: 'stout', reason: 'label', source: 'label' },
      pauseCommand(12),
      continueCommand(12),
    ] as const;
    for (const command of commands) {
      assert.equal(log().issue(command, t0).kind, 'accepted', JSON.stringify(command));
    }
  };
  const limited = (openOrders: number) => ({
    ...f.setup,
    intake: { ...f.setup.intake, openOrders },
  });

  it('refuses an order that waits for a slot, saying so and starting nothing: exit 5', async () => {
    continuedAmong();
    assert.equal(await runBrew(limited(1), shell(behave.succeed()), request), 5);
    assert.equal(
      f.lines.at(-1),
      "foedrum brew: #12 waits for a slot: 1 order is open, the Brewery's openOrders; pausing another order frees one",
    );
    assert.deepStrictEqual(f.started, []);
  });

  it('brews a continued order whose slot is free: exit 0', async () => {
    continuedAmong();
    assert.equal(await runBrew(limited(2), shell(behave.succeed('Brewed')), request), 0);
    assert.deepStrictEqual(f.started, ['brew#1']);
  });
});
