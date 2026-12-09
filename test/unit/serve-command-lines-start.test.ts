// A command typed while serve starts (#1680): serve's cursor on the commands is taken once the
// driver is wired, so a command typed during the slow fetch of origin's main is said. serve's shell
// of serve.test.ts over an in-memory store: nothing starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import type { BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { pauseCommand } from '../helpers/pause-commands.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

const hanging: BrewerRunner = {
  start: () => ({ ended: new Promise(() => {}), stop: () => {} }),
  progress: () => undefined,
};

describe('runServe at its start', () => {
  const f = serveFixture();

  it('prints the line of a command typed during the fetch of origin main', async () => {
    const person = createCommandLog({ store: f.store, recipes: f.setup.recipes });
    const code = await runServe(
      f.setup,
      f.shell({
        runner: () => hanging,
        behind: async () => {
          const decision = person.issue(pauseCommand(undefined, { why: 'during the fetch' }), t0);
          assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
          return undefined;
        },
        wait: async () => f.controller.abort(),
      }),
    );
    assert.equal(code, 0, f.lines.join('\n'));
    assert.deepStrictEqual(
      f.lines.filter((line) => / by [a-z]+ via [a-z]+\b/.test(line)),
      ['foedrum serve: paused all by ada via terminal: during the fetch'],
      f.lines.join('\n'),
    );
  });
});
