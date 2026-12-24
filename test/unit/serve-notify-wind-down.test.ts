// A serve that a wind-down ends sends what it still holds, and waits for the command before it
// stops. A fake runner stands for the command; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { ran, recordingRunner } from '../helpers/notify.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { windDownCommand } from '../helpers/wind-down.ts';

describe('runServe with a notify command as a wind-down ends it (#1062)', () => {
  const f = serveFixture();

  it('tells of the last stop, and names its failed command before it stops', async () => {
    f.setup = { ...f.setup, notify: { command: 'send' } };
    // The command ends some turns of the event loop later, as a real one does.
    const { sent, exec } = recordingRunner(async () => {
      for (let turn = 0; turn < 50; turn++) await new Promise((resolve) => setImmediate(resolve));
      return ran(3);
    });
    const shell = f.shell({
      notify: exec,
      runner: (_claude, plan) =>
        f.planningRunner(plan, async () => {
          const log = createCommandLog({ store: f.store, recipes: f.setup.recipes });
          log.issue(windDownCommand({ by: 'ann' }), t0);
          return { ending: { kind: 'blocked', blockerKind: 'environment', summary: 'No disk' } };
        }),
    });
    assert.equal(await runServe(f.setup, shell), 0, f.lines.join('\n'));
    assert.equal(sent.length, 1, f.lines.join('\n'));
    assert.match(sent[0] ?? '', /waits for you/);
    const failed = f.lines.findIndex((line) => /notify command failed/.test(line));
    const stopped = f.lines.findIndex((line) => /stopped: nothing brews/.test(line));
    assert.ok(failed >= 0 && failed < stopped, f.lines.join('\n'));
  });
});
