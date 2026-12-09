// What `foedrum serve`'s live line says while the driver spends time inside a tick (#1661), as
// `foedrum brew`'s does (ADR 0427): the effect it applies, the cleanup of an ended batch. serve's
// shell of serve.test.ts over a fake screen and a virtual clock; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { fakeScreen } from '../helpers/fake-screen.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { virtualTimeline } from '../helpers/virtual-timeline.ts';

/** The distinct lines drawn, in order: what a failed assertion shows. */
const lines = (drawn: readonly string[]): string => [...new Set(drawn)].join('\n');

describe('runServe: the live line says what the driver does (#1661)', () => {
  const f = serveFixture();

  /** Serves the fixture's batch on a terminal, from its order to its cleanup, over 30 s of virtual time. */
  const served = async () => {
    const screen = fakeScreen(120);
    const timeline = virtualTimeline(t0, 30 * 1000);
    const shell = f.shell({
      clock: timeline.clock,
      wait: timeline.wait,
      signal: timeline.controller.signal,
      out: (line) => {
        f.lines.push(line);
        screen.print(line);
      },
      liveLines: screen.liveLines,
    });
    const code = await runServe(f.setup, shell);
    assert.equal(code, 0, f.lines.join('\n'));
    // Each line without its mark and a space.
    return screen.rewrites().map((line) => line.slice(2));
  };

  it('says that it writes the status comment, as the batch it belongs to, while it is written', async () => {
    const drawn = await served();
    assert.ok(
      drawn.some((line) => /^#12 brewed .* \/ writing the status comment$/.test(line)),
      lines(drawn),
    );
  });

  it('says that it opens the pull request while the effects that open it are applied', async () => {
    const drawn = await served();
    assert.ok(
      drawn.some((line) => /^#12 brewed .* \/ opening the pull request$/.test(line)),
      lines(drawn),
    );
  });

  it('says that it cleans up the worktrees of the batch while the ended batch is cleaned', async () => {
    const drawn = await served();
    assert.ok(
      drawn.some((line) => line.includes('cleaning up the worktrees of the batch')),
      lines(drawn),
    );
  });
});
