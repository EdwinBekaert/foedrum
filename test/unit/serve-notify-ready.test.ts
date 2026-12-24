// A pull request whose head on GitHub is the commit the batch pushed is told through the notify
// command once serve made it ready for review, not while it is a draft. A fake runner stands for
// the command and a clock only serve's waits move; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { ran, recordingRunner } from '../helpers/notify.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

describe('runServe with a notify command and a pull request it follows (#1062)', () => {
  const f = serveFixture();

  it('tells of it once, when it is no longer a draft', async () => {
    f.setup = { ...f.setup, notify: { command: 'send' } };
    const drafts: (boolean | undefined)[] = [];
    const { sent, exec } = recordingRunner(async () => {
      drafts.push(f.api.pulls[0]?.draft);
      return ran();
    });
    let now = t0.getTime();
    const shell = f.shell({
      notify: exec,
      clock: () => new Date(now),
      wait: async () => {
        now += 10_000;
        // The fake host learns the head from the push, as GitHub does.
        const pushed = f.pushes[0]?.split(' ')[1];
        const [pull] = f.api.pulls;
        if (pull !== undefined && pushed !== undefined) pull.sha = pushed;
        if (now - t0.getTime() >= 300_000) f.controller.abort();
      },
    });
    assert.equal(await runServe(f.setup, shell), 0, f.lines.join('\n'));
    assert.equal(sent.length, 1, f.lines.join('\n'));
    assert.match(sent[0] ?? '', /waits for you: merge a pull request/);
    assert.deepStrictEqual(drafts, [false]);
  });
});
