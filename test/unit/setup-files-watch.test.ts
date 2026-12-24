// Which of the operating system's reports count as a change to the files serve is set up from. A
// real folder under .foedrum/tmp/tests, with a fake watcher whose reports the test gives.

import assert from 'node:assert/strict';
import fs, { mkdirSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { watchSetupFiles } from '../../src/cli/setup-files.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

type Report = (event: string, name: string) => void;

describe('watchSetupFiles', () => {
  let brewery: TempDir;
  beforeEach(() => {
    brewery = makeTempDir('setup-files-watch');
    mkdirSync(join(brewery.path, '.foedrum'));
  });
  afterEach(() => brewery.remove());

  it('reports no change to a file beside the settings, in the checkout or in .foedrum', (t) => {
    const watched = new Map<string, Report>();
    const mocked = t.mock.method(fs, 'watch', ((folder: string, _options: unknown, on: Report) => {
      watched.set(folder, on);
      return { close: () => {}, on: () => {} };
    }) as unknown as typeof fs.watch);
    // The module under test imports the function by name.
    syncBuiltinESMExports();
    t.after(() => {
      mocked.mock.restore();
      syncBuiltinESMExports();
    });
    let reports = 0;
    const stop = watchSetupFiles(brewery.path, () => reports++);
    t.after(stop);
    const report = (folder: string, name: string): void => {
      const on = watched.get(join(brewery.path, folder)) ?? assert.fail(`${folder} is not watched`);
      on('change', name);
    };
    report('.', 'README.md');
    report('.foedrum', 'foedrum.db-wal');
    assert.equal(reports, 0);
    report('.', 'foedrum.jsonc');
    report('.foedrum', 'local.jsonc');
    assert.equal(reports, 2);
  });
});
