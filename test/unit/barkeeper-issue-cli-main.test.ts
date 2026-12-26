// A command of the Barkeeper on an issue through cliFromCheckout, which gives it GitHub: a
// throwaway Brewery, with gh answered by a fake GitHub API. No process starts and nothing reaches
// the network.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, parse } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { removeTree } from '../../src/platform/remove.ts';
import { append, BARKEEPER, grantsOf, REASON } from '../helpers/barkeeper.ts';
import { cannedGhLogin, MADE_UP_GH, noDenylist } from '../helpers/canned-gh.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { config } from '../helpers/serve-brewery.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

/** Every tool but gh is missing: nothing is started. */
const startsNothing: ExecProcess = async (file) => {
  const output = `${file}: not started in a unit test`;
  return { exitCode: null, stdout: '', stderr: output, output };
};

const madeUpPath = (name: string): string => (name === 'gh' ? MADE_UP_GH : `/made-up/bin/${name}`);

describe('a command of the Barkeeper on an issue through cliFromCheckout', () => {
  let dir: TempDir;

  beforeEach(() => {
    dir = makeTempDir('cli-barkeeper-issue');
    writeFileSync(join(dir.path, 'foedrum.jsonc'), config());
    mkdirSync(join(dir.path, '.foedrum'));
    writeFileSync(
      join(dir.path, '.foedrum', 'local.jsonc'),
      JSON.stringify({ workRoot: join(dir.path, 'work') }),
    );
    const store = openSqliteEventStore(join(dir.path, '.foedrum', 'index.db'));
    try {
      append(store, grantsOf(['close']));
    } finally {
      store.close();
    }
  });
  afterEach(() => removeTree(dir.path));

  it('closes the issue on GitHub and posts why', async () => {
    const api = fakeGitHubApi({
      login: 'brew-bot',
      issues: {
        'acme/brewery': [
          { number: 7, labels: [], author: 'ann', title: 'A report', body: 'It stays white.' },
        ],
      },
    });
    const gh = ghOver(api.fetch);
    const canned = cannedGhLogin(startsNothing);

    const result = await cliFromCheckout(['close', '7', '--reason', REASON], dir.path, {
      exec: (file, args, options) =>
        parse(file).name === 'gh' && args[0] === 'api'
          ? gh.exec(file, args, options)
          : canned(file, args, options),
      resolve: madeUpPath,
      denylist: noDenylist,
      user: () => 'ada',
      env: { FOEDRUM_SURFACE: BARKEEPER },
    });

    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(api.issue('acme/brewery', 7)?.state, 'closed');
    const posted = api.comments.get('acme/brewery#7') ?? [];
    assert.equal(posted.filter(({ body }) => body.includes(REASON)).length, 1);
  });
});
