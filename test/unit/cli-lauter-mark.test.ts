// The mark of `foedrum lauter` through cliFromCheckout: the command loads brew's module, which sets
// up from the Brewery's files and then reads the store for its batch under the mark that
// cliFromCheckout gives it. A Brewery of real files, a runner that starts nothing and answers each
// tool's version, and a fake terminal for the mark. The read itself is in lauter-mark.test.ts.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { removeTree } from '../../src/platform/remove.ts';
import { cannedGhLogin, MADE_UP_GH, noDenylist } from '../helpers/canned-gh.ts';
import { eventBuilders } from '../helpers/events.ts';
import { brewer, config, local, models, recipe } from '../helpers/serve-brewery.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';
import { ttyStream } from '../helpers/tty-stream.ts';

// A runner that starts nothing: git's credential listing finds none, every other tool but gh (which
// cannedGhLogin answers) says a version far above any minimum.
const answersVersions: ExecProcess = async (file, args) => {
  const exitCode = args[0] === 'config' ? 1 : 0;
  const stdout = exitCode === 0 ? `${file} version 9999.0.0\n` : '';
  return { exitCode, stdout, stderr: '', output: stdout };
};

describe('foedrum lauter through cliFromCheckout, with the mark on standard error', () => {
  let dir: TempDir;
  beforeEach(() => {
    dir = makeTempDir('cli-lauter-mark');
    // A Brewery with its files, and a store that holds a batch of issue 12 only.
    mkdirSync(join(dir.path, '.foedrum'));
    mkdirSync(join(dir.path, 'recipes'));
    mkdirSync(join(dir.path, 'brewers'));
    writeFileSync(
      join(dir.path, 'foedrum.jsonc'),
      config({ githubApi: 'https://ghe.example/api/v3' }),
    );
    writeFileSync(
      join(dir.path, '.foedrum', 'local.jsonc'),
      local({ workRoot: join(dir.path, 'work') }),
    );
    writeFileSync(join(dir.path, 'models.jsonc'), models());
    writeFileSync(join(dir.path, 'recipes', 'stout.jsonc'), recipe);
    writeFileSync(join(dir.path, 'brewers', 'cellarman.md'), brewer);
    const writer = openSqliteEventStore(join(dir.path, '.foedrum', 'index.db'));
    writer.withTransaction((tx) =>
      tx.append(eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 } })),
    );
    writer.close();
  });
  afterEach(() => removeTree(dir.path));

  it('reads the store for its batch under the mark, and clears it before saying the issue has no batch', async () => {
    const ops: string[] = [];
    const { stream } = ttyStream((text) => ops.push(`write ${text}`));
    const mark = {
      stream: { ...stream, clearLine: () => ops.push('clear') > 0 },
      env: { TERM: 'xterm' },
    };
    const result = await cliFromCheckout(['lauter', '13', '--as', 'ada'], dir.path, {
      exec: cannedGhLogin(answersVersions),
      resolve: (name) => (name === 'gh' ? MADE_UP_GH : `/made-up/bin/${name}`),
      denylist: noDenylist,
      user: () => 'ada',
      mark,
      env: {},
    });
    assert.deepEqual(result, {
      exitCode: 5,
      stdout: '',
      stderr: 'foedrum lauter: #13 has no batch\n',
    });
    assert.match(ops[0] ?? '', /^write \S ?reading the Brewery/);
    assert.equal(ops.at(-1), 'clear', ops.join(' | '));
  });
});
