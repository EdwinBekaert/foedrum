// serve's session of a small fix, where `fixSessionOf` runs it: how serve's stop reaches the running
// brewer, and which end of the gauger says the code is wrong. A fake runner, worktree manager and
// git; no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { serveSetup } from '../../src/cli/serve-config.ts';
import { fixSessionOf } from '../../src/cli/serve-fix.ts';
import type { AttemptEnd, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import type { Ending } from '../../src/engine/decide.ts';
import type { Git } from '../../src/workspace/git.ts';
import { ok } from '../helpers/attempt-worktrees.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { serveInputs } from '../helpers/serve-brewery.ts';
import { makeTempDir } from '../helpers/temp-dir.ts';

const HEAD = '12'.repeat(20);

describe('the session of a small fix that serve runs', () => {
  const dir = makeTempDir('serve-fix');
  after(() => dir.remove());
  // With Foedrum's own brewers, which a fix names.
  const { defaults } = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));
  const { files } = serveInputs();
  const ready = serveSetup(
    serveInputs({ files: { ...files, brewery: { ...files.brewery, ...(defaults && { defaults }) } } }),
  );
  assert.ok(ready.kind === 'ready');
  const setup = { ...ready.setup, workRoot: dir.path };

  /** A fix of `brewer` whose attempt runs until `end` is called. */
  const started = async (brewer: string) => {
    const stop = new AbortController();
    let stops = 0;
    let end: (ending: Ending) => void = () => assert.fail('no attempt started');
    let running: () => void = () => {};
    const begun = new Promise<void>((resolve) => {
      running = resolve;
    });
    const runner: BrewerRunner = {
      start: () => ({
        ended: new Promise<AttemptEnd>((resolve) => {
          end = (ending) => resolve({ ending } as AttemptEnd);
          running();
        }),
        stop: () => {
          stops += 1;
        },
      }),
      progress: () => undefined,
    };
    const git: Git = async () => ok(`${HEAD}\n`);
    const session = fixSessionOf({
      setup,
      git,
      platform: 'linux',
      worktrees: async () => fakeWorktrees({ root: dir.path }),
      runner: () => runner,
    });
    const result = session(
      {
        batchId: '12-1',
        pullRequest: 'https://github.com/acme/web/pull/1',
        head: HEAD,
        brewer,
        order: 'one sentence',
      },
      stop.signal,
    );
    await Promise.race([begun, result]);
    return { result, stop, stops: () => stops, end: (ending: Ending) => end(ending) };
  };

  it("stops the running brewer when serve's stop asks for it", async () => {
    const fix = await started('nipper');
    fix.stop.abort();
    const stops = fix.stops();
    fix.end({ kind: 'cancelled' } as Ending);
    await fix.result;

    assert.equal(stops, 1);
  });

  it('reads no mistake in the code from a gauger that its environment blocked', async () => {
    const fix = await started('gauger');
    fix.end({ kind: 'blocked', blockerKind: 'environment', summary: 'npm is not there' } as Ending);

    assert.deepStrictEqual(await fix.result, { kind: 'failed', reason: 'npm is not there' });
  });
});
