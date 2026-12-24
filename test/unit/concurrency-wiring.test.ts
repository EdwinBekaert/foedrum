// What the real machine gives the counts of foedrum.jsonc (#1758): the file serve's shell reads at
// every tick, and the file `foedrum concurrency` writes through `cliFromCheckout`. Real files in a
// folder of the test's own; no process starts.

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import { runCli } from '../../src/cli/run.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import { serveShell } from '../../src/cli/serve-shell.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { removeTree } from '../../src/platform/remove.ts';
import { fakeGit } from '../helpers/attempt-worktrees.ts';
import { cannedGhLogin, MADE_UP_GH, noDenylist } from '../helpers/canned-gh.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { fakeRecipes } from '../helpers/fake-recipes.ts';
import { config, serveInputs } from '../helpers/serve-brewery.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

describe('the file of the counts on the real machine (#1758)', () => {
  let brewery: TempDir;
  const file = (): string => join(brewery.path, 'foedrum.jsonc');
  beforeEach(() => {
    brewery = makeTempDir('concurrency-wiring');
  });
  afterEach(() => removeTree(brewery.path));

  it("gives serve's shell the text of foedrum.jsonc in the Brewery's checkout, read again at each call", () => {
    const result = serveSetup(serveInputs());
    const setup = result.kind === 'ready' ? result.setup : assert.fail(JSON.stringify(result));
    const shell = serveShell(setup, {
      root: brewery.path,
      git: fakeGit().git,
      out: () => {},
      listen: () => {},
    });
    assert.ok(shell.configText !== undefined, 'the shell gives serve the text of the file');
    writeFileSync(file(), config({ concurrency: 2 }));
    assert.equal(shell.configText(), config({ concurrency: 2 }));
    writeFileSync(file(), config({ concurrency: 3 }));
    assert.equal(shell.configText(), config({ concurrency: 3 }));
  });

  it("writes the count `foedrum concurrency` was given into the Brewery's foedrum.jsonc", async () => {
    const original = config({ concurrency: 2 });
    writeFileSync(file(), original);
    const result = await cliFromCheckout(['concurrency', '4', '--checks', '3'], brewery.path, {
      env: {},
    });
    assert.deepStrictEqual(result, {
      exitCode: 0,
      stdout: 'foedrum.jsonc: concurrency 4, checkConcurrency 3\n',
      stderr: '',
    });
    // The file is one line: the count is replaced where it stands, the cap is added at the top.
    assert.equal(
      readFileSync(file(), 'utf8'),
      original
        .replace('"concurrency":2', '"concurrency":4')
        .replace('{', '{\n"checkConcurrency": 3,'),
    );
  });

  it('says there is no foedrum.jsonc to write, and makes none', async () => {
    const result = await cliFromCheckout(['concurrency', '4'], brewery.path, { env: {} });
    assert.equal(result.exitCode, 1, JSON.stringify(result));
    assert.match(result.stderr, /^foedrum concurrency: .*foedrum\.jsonc/);
    assert.throws(() => readFileSync(file(), 'utf8'), { code: 'ENOENT' });
  });

  it('names no count of serve where foedrum.jsonc names no work root to look in', async () => {
    mkdirSync(join(brewery.path, '.foedrum'));
    openSqliteEventStore(join(brewery.path, '.foedrum', 'index.db')).close();
    const result = await cliFromCheckout(['status'], brewery.path, {
      exec: cannedGhLogin(async () => ({ exitCode: null, stdout: '', stderr: '', output: '' })),
      resolve: (name) => (name === 'gh' ? MADE_UP_GH : `/made-up/bin/${name}`),
      denylist: noDenylist,
      checkout: () => undefined,
      env: {},
    });
    assert.equal(result.exitCode, 0, JSON.stringify(result));
    assert.doesNotMatch(result.stdout, /serve runs with concurrency/);
  });

  it('refuses to write where the context has no file to write', async () => {
    const store = openSqliteEventStore(':memory:');
    try {
      const result = await runCli(['concurrency', '3'], storeCliContext(store, fakeRecipes({})));
      assert.equal(result.exitCode, 1, JSON.stringify(result));
      assert.equal(result.stderr, 'foedrum concurrency: foedrum.jsonc cannot be written\n');
    } finally {
      store.close();
    }
  });
});
