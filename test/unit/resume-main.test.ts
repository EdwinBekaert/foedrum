// `foedrum resume` on the real machine (resume-main.ts), called with fakes for the facts it
// gathers: a checkout with no event store, and one with an empty or an ordered one. resume-main
// opens the store itself, so these cases run on a real store file in a temp folder; each ends in a
// refusal of the chain (resume.ts), before resume-main reaches serve's setup, a worktree, the
// session folders, the terminal or claude. What it leaves to the chain, tested with fakes in
// resume.test.ts and resume-running.test.ts: everything from the terminal check on, the running
// batch's takeover (runResumeRunning) and the foreground path (runResume's claude). No process
// starts (ADR 0021).

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { resumeFromCheckout } from '../../src/cli/resume-main.ts';
import { storePath } from '../../src/cli/serve-config.ts';
import type { StartOptions } from '../../src/cli/serve-main.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { workRootSetup } from '../helpers/serve-brewery.ts';
import { t0 } from '../helpers/serve-fixture.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const issued = { by: 'ann', via: 'terminal' } as const;

describe('resumeFromCheckout', () => {
  let dir: TempDir;
  // The facts serve's setup would gather: a refusal, so a test that reaches it fails.
  let asked: string[];
  let options: StartOptions;

  beforeEach(() => {
    dir = makeTempDir('resume-main');
    asked = [];
    options = {
      exec: async (file) => {
        asked.push(file);
        throw new Error(`no process starts here: ${file}`);
      },
      resolve: (name) => {
        asked.push(name);
        return undefined;
      },
    };
  });
  afterEach(() => dir.remove());

  it('refuses a checkout with no event store, naming where it looked', async () => {
    const result = await resumeFromCheckout(dir.path, { batch: '12-1' }, issued, options);
    assert.deepStrictEqual(result, {
      exitCode: 1,
      stdout: '',
      stderr: `foedrum resume: no event store at ${storePath(dir.path)}\n`,
    });
    assert.deepStrictEqual(asked, []);
  });

  it('opens the store file of the checkout, and refuses a batch an empty one has none of', async () => {
    mkdirSync(join(dir.path, '.foedrum'));
    openSqliteEventStore(storePath(dir.path)).close();
    const result = await resumeFromCheckout(dir.path, { batch: '12-1' }, issued, options);
    assert.deepStrictEqual(result, {
      exitCode: 1,
      stdout: '',
      stderr: 'foedrum resume: no batch 12-1 in the event store\n',
    });
    assert.deepStrictEqual(asked, []);
  });

  it('reads the batches of the store file, and refuses an ordered one no step of which has run', async () => {
    mkdirSync(join(dir.path, '.foedrum'));
    const store = openSqliteEventStore(storePath(dir.path));
    const log = createCommandLog({ store, recipes: workRootSetup(dir.path).recipes });
    log.issue({ kind: 'order', batchId: '12-1', order: { issue: 12 } }, t0);
    store.close();
    const result = await resumeFromCheckout(dir.path, { batch: '12-1' }, issued, options);
    assert.deepStrictEqual(result, {
      exitCode: 1,
      stdout: '',
      stderr: 'foedrum resume: #12 is ordered: no step of it has run yet\n',
    });
    assert.deepStrictEqual(asked, []);
  });
});
