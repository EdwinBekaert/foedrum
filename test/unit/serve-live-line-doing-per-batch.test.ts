// What `foedrum serve`'s live lines say the driver does (#1661, #1753) is said on the line of the batch
// it does it for, and on no other: two batches, one of which ends while the other brews. serve's
// shell of serve.test.ts over a fake screen and a virtual clock; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import type { BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { fakeScreen } from '../helpers/fake-screen.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { virtualTimeline } from '../helpers/virtual-timeline.ts';

const brewed: BrewerRunner = {
  start: () => ({
    ended: Promise.resolve({
      ending: { kind: 'succeeded', output: { status: 'done', summary: 'Brewed', assumptions: [] } },
    }),
    stop: () => {},
  }),
  progress: () => undefined,
};
const hanging: BrewerRunner = {
  start: () => ({ ended: new Promise(() => {}), stop: () => {} }),
  progress: () => undefined,
};

describe('runServe: the live line of a batch keeps its attempt while the driver works for another (#1753)', () => {
  const f = serveFixture();

  /** Serves batch 12, which ends at once, and batch 13, whose attempt hangs; the frames drawn. */
  const served = async (): Promise<readonly (readonly string[])[]> => {
    const log = createCommandLog({ store: f.store, recipes: f.setup.recipes });
    log.issue({ kind: 'order', batchId: '13-1', order: { issue: 13 } }, t0);
    log.issue(
      { kind: 'route', batchId: '13-1', recipe: 'stout', reason: 'label', source: 'label' },
      t0,
    );
    const screen = fakeScreen(160);
    const timeline = virtualTimeline(t0, 30_000);
    const shell = f.shell({
      clock: timeline.clock,
      wait: timeline.wait,
      signal: timeline.controller.signal,
      out: (line) => {
        f.lines.push(line);
        screen.print(line);
      },
      liveLines: screen.liveLines,
      runner: () => ({
        start: (start) => (start.ref.batchId === '12-1' ? brewed : hanging).start(start),
        progress: () => undefined,
      }),
    });
    assert.equal(await runServe(f.setup, shell), 0, f.lines.join('\n'));
    return screen.frames();
  };
  const lineOf = (frame: readonly string[], number: number): string | undefined =>
    frame.find((line) => line.slice(2).startsWith(`#${number} brewed `));

  it('says that the pull request opens on the line of the batch it opens for, and its attempt on the other', async () => {
    const frames = await served();
    const opening = frames.filter((frame) =>
      /\/ opening the pull request$/.test(lineOf(frame, 12) ?? ''),
    );
    assert.ok(opening.length > 0, f.lines.join('\n'));
    for (const frame of opening) {
      const other = lineOf(frame, 13) ?? '';
      assert.match(other, /^\S #13 brewed .* \/ brew #1 \//, frame.join('\n'));
      assert.doesNotMatch(other, /opening the pull request/);
    }
  });

  it('says the cleanup of the ended batch on no line of a batch that still brews', async () => {
    const frames = await served();
    assert.ok(
      f.lines.some((line) => line.includes('cleaned')),
      f.lines.join('\n'),
    );
    const drawn = frames.map((frame) => lineOf(frame, 13) ?? '');
    assert.ok(
      drawn.some((line) => / \/ brew #1 \//.test(line)),
      drawn.join('\n'),
    );
    assert.deepStrictEqual(
      drawn.filter((line) => line.includes('cleaning up the worktrees')),
      [],
    );
  });
});
