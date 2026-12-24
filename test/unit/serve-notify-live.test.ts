// `foedrum serve` follows `notify` and `quietHours` of .foedrum/local.jsonc while it runs, as it
// follows its other settings. A fake runner stands for the command, the files are held in memory and
// a clock only serve's waits move; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import { fakeSettings } from '../helpers/fake-settings.ts';
import { recordingRunner } from '../helpers/notify.ts';
import { local, serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

const STEP_MS = 10_000;
/** Quiet at every minute of the test, whatever the machine's time zone. */
const quietHours = { from: '00:00', to: '23:59' };

describe('runServe with a notify setting changed while it runs (#1062)', () => {
  const f = serveFixture();

  /**
   * Serve for ten minutes over a batch that is Stuck from its first attempt on. The settings of
   * .foedrum/local.jsonc are `before`, and `after` from `at` milliseconds on.
   */
  const serving = async (
    before: Record<string, unknown>,
    after: Record<string, unknown>,
    at = 20_000,
  ) => {
    const text = (fields: Record<string, unknown>) => local({ workRoot: f.dir.path, ...fields });
    const files = { ...serveInputs().files, local: text(before) };
    const result = serveSetup(serveInputs({ files }));
    f.setup = result.kind === 'ready' ? result.setup : assert.fail(result.problems.join('\n'));
    const watched = fakeSettings(files);
    const { runs, sent, exec } = recordingRunner();
    let passed = 0;
    let runsBefore = 0;
    const shell = f.shell({
      notify: exec,
      settings: watched.settings,
      clock: () => new Date(t0.getTime() + passed),
      wait: async () => {
        passed += STEP_MS;
        if (passed === at) {
          runsBefore = runs.length;
          watched.write({ local: text(after) });
        }
        if (passed >= 600_000) f.controller.abort();
      },
      runner: (_claude, plan) =>
        f.planningRunner(plan, async () => ({
          ending: { kind: 'blocked', blockerKind: 'environment', summary: 'No disk' },
        })),
    });
    assert.equal(await runServe(f.setup, shell), 0, f.lines.join('\n'));
    return { commands: runs.map(({ file }) => file), sent, runsBefore };
  };

  it('sends what it holds through the command named meanwhile', async () => {
    const { commands, sent } = await serving({ notify: 'old-send' }, { notify: 'new-send' });
    assert.deepStrictEqual(commands, ['new-send'], f.lines.join('\n'));
    assert.match(sent[0] ?? '', /brewery#12 waits for you/i);
  });

  it('tells what waits once a command is named', async () => {
    const { commands } = await serving({}, { notify: 'send' }, 300_000);
    assert.deepStrictEqual(commands, ['send'], f.lines.join('\n'));
  });

  it('runs no command once none is named', async () => {
    const { commands } = await serving({ notify: 'send' }, {});
    assert.deepStrictEqual(commands, [], f.lines.join('\n'));
  });

  it('holds what waits in quiet hours set meanwhile', async () => {
    const { commands } = await serving({ notify: 'send' }, { notify: 'send', quietHours });
    assert.deepStrictEqual(commands, [], f.lines.join('\n'));
  });

  it('sends what quiet hours held once they are taken out', async () => {
    const { commands, runsBefore } = await serving(
      { notify: 'send', quietHours },
      { notify: 'send' },
      300_000,
    );
    assert.equal(runsBefore, 0);
    assert.deepStrictEqual(commands, ['send'], f.lines.join('\n'));
  });
});
