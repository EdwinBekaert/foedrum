// foedrum pr through cliFromCheckout: the pull request reads and the claim host the factory wires
// reach GitHub through gh, so a pull request that exists there is claimed and ordered with the
// head, base and author GitHub gave it. Real files in a temporary Brewery, and no process: gh
// answers from a fake GitHub API and a canned login.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { removeTree } from '../../src/platform/remove.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { cannedGhLogin, MADE_UP_GH, noDenylist } from '../helpers/canned-gh.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { fakeGitHubApi, headOf } from '../helpers/fake-github-api.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { config } from '../helpers/serve-brewery.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

// Every tool starts and reports a version, so the setup check finds nothing to refuse here.
const answersVersions: ExecProcess = async (file, args) => {
  const stdout = args.includes('--version') ? `${file} version 2.56.0\n` : '';
  return { exitCode: 0, stdout, stderr: '', output: stdout };
};
const madeUpPath = (name: string): string => (name === 'gh' ? MADE_UP_GH : `/made-up/bin/${name}`);

describe('foedrum pr through the factory that wires its reads and its claim', () => {
  let brewery: TempDir;

  beforeEach(() => {
    brewery = makeTempDir('cli-main-pr');
    mkdirSync(join(brewery.path, '.foedrum'));
    mkdirSync(join(brewery.path, 'brewers'));
    mkdirSync(join(brewery.path, 'recipes'));
    writeFileSync(
      join(brewery.path, 'foedrum.jsonc'),
      config({}, { source: 'managed', alias: 'web', intake: { labels: ['foedrum'] } }),
    );
    writeFileSync(
      join(brewery.path, '.foedrum', 'local.jsonc'),
      JSON.stringify({ workRoot: join(brewery.path, 'work') }),
    );
    // A Brewery with a store and no batch yet.
    openSqliteEventStore(join(brewery.path, '.foedrum', 'index.db')).close();
    writeFileSync(join(brewery.path, 'brewers', 'roaster.md'), brewerText('roaster'));
    writeFileSync(
      join(brewery.path, 'recipes', 'pale.jsonc'),
      recipeText('pale', [brewerStep(undefined, 'roaster')]),
    );
  });
  afterEach(() => removeTree(brewery.path));

  /** The recipe `foedrum pr` needs, which reviews the pull request. */
  const writeGuestTasting = (): void =>
    writeFileSync(
      join(brewery.path, 'recipes', 'guest-tasting.jsonc'),
      recipeText('guest-tasting', [brewerStep(undefined, 'roaster')]),
    );

  /** A GitHub with pull request `number` of acme/web open, and the cli over it. */
  const github = async () => {
    const api = fakeGitHubApi({ login: 'ann', issues: {} });
    const opened = await api.fetch('https://api.github.com/repos/acme/web/pulls', {
      method: 'POST',
      body: JSON.stringify({ title: 'Greet', head: 'feature/greet', base: 'main', body: 'Greets' }),
    });
    assert.equal(opened.status, 201);
    const number = api.pulls.at(-1)?.number ?? assert.fail('no pull request was opened');
    const gh = ghOver(api.fetch);
    const canned = cannedGhLogin(answersVersions);
    const exec: ExecProcess = (file, args, options) =>
      args[0] === 'api' ? gh.exec(file, args, options) : canned(file, args, options);
    return {
      api,
      number,
      pr: () =>
        cliFromCheckout(['pr', `web#${number}`], brewery.path, {
          exec,
          resolve: madeUpPath,
          denylist: noDenylist,
          user: () => 'ann',
          env: {},
        }),
    };
  };

  // The defaults ship guest-tasting, so a Brewery that writes none of its own has it.
  it('claims the pull request with the default recipe guest-tasting when the Brewery writes none of its own', async () => {
    const { api, number, pr } = await github();
    const { exitCode, stdout, stderr } = await pr();
    assert.equal(stderr, '');
    assert.equal(exitCode, 0);
    assert.match(stdout, new RegExp(`^web#${number} ordered`));
    assert.deepStrictEqual(api.created, [`acme/web refs/foedrum/claims/issues/${number}`]);
  });

  it('claims the pull request GitHub has and records its head, base and author', async () => {
    writeGuestTasting();
    const { api, number, pr } = await github();
    const { exitCode, stdout, stderr } = await pr();

    assert.equal(stderr, '');
    assert.equal(exitCode, 0);
    assert.match(stdout, new RegExp(`^web#${number} ordered`));
    assert.deepStrictEqual(api.created, [`acme/web refs/foedrum/claims/issues/${number}`]);
    const reader = openSqliteEventStore(join(brewery.path, '.foedrum', 'index.db'), {
      readOnly: true,
    });
    try {
      const ordered = reader
        .eventsAfter(0)
        .map(({ event }) => event)
        .filter((event) => event.type === 'batch.ordered');
      assert.deepStrictEqual(
        ordered.map((event) => event.claimedPullRequest),
        [{ head: headOf(number), base: 'main', author: 'ann' }],
      );
    } finally {
      reader.close();
    }
  });
});
