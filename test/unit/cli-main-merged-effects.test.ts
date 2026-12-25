// foedrum merged through cliFromCheckout: once it recorded the work, it applies the
// close effects of the order's batch through serve's setup and shell, and says what waits in its own
// words. Real files and a real work root, and no process: gh answers from captured output and
// from a fake GitHub API.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { removeTree } from '../../src/platform/remove.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { cannedGhLogin, MADE_UP_GH, MADE_UP_HOST, noDenylist } from '../helpers/canned-gh.ts';
import { eventBuilders } from '../helpers/events.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { config } from '../helpers/serve-brewery.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

// Every tool starts and reports a version, so serve's setup finds nothing to refuse on this machine.
const answersVersions: ExecProcess = async (file, args) => {
  const stdout = args.includes('--version') ? `${file} version 2.56.0\n` : '';
  return { exitCode: 0, stdout, stderr: '', output: stdout };
};
const madeUpPath = (name: string): string => (name === 'gh' ? MADE_UP_GH : `/made-up/bin/${name}`);

const pullRequest = `https://${MADE_UP_HOST}/acme/web/pull/1489`;
const routeBy = '2026-12-06T13:00:00.000Z';

describe('foedrum merged applies the close effects through serve’s setup (ADR 1496)', () => {
  let brewery: TempDir;
  let workRoot: string;

  beforeEach(() => {
    brewery = makeTempDir('cli-merged-effects');
    workRoot = join(brewery.path, 'work');
    mkdirSync(join(brewery.path, '.foedrum'));
    mkdirSync(join(brewery.path, 'brewers'));
    mkdirSync(join(brewery.path, 'recipes'));
    writeFileSync(
      join(brewery.path, 'foedrum.jsonc'),
      config({ githubApi: `https://${MADE_UP_HOST}/api/v3` }, { source: 'managed' }),
    );
    writeFileSync(join(brewery.path, '.foedrum', 'local.jsonc'), JSON.stringify({ workRoot }));
    writeFileSync(join(brewery.path, 'brewers', 'roaster.md'), brewerText('roaster'));
    writeFileSync(
      join(brewery.path, 'recipes', 'pale.jsonc'),
      recipeText('pale', [brewerStep(undefined, 'roaster')]),
    );
    const writer = openSqliteEventStore(join(brewery.path, '.foedrum', 'index.db'));
    writer.withTransaction((tx) => {
      tx.append(
        eventBuilders['batch.ordered']({ batchId: '136-1', order: { issue: 136 }, routeBy }),
      );
      tx.append(
        eventBuilders['order.decomposed']({
          batchId: '136-1',
          subOrders: [{ issue: 144, repo: 'acme/web' }],
        }),
      );
      tx.append(eventBuilders['batch.on_tap']({ batchId: '136-1' }));
    });
    writer.close();
  });
  afterEach(() => removeTree(brewery.path));

  /** gh's api calls go to a fake GitHub where the pull request merged; its login is canned. */
  const exec = (): ExecProcess => {
    const api = fakeGitHubApi({ login: 'ann', issues: {} });
    api.pulls.push({
      repo: 'acme/web',
      number: 1489,
      author: 'ann',
      head: 'fix',
      base: 'main',
      title: 'Fix',
      body: '',
      merged: { sha: 'a'.repeat(40), at: '2026-12-06T12:00:00.000Z' },
    });
    // The fake answers on the API root of github.com, not of a Enterprise host's /api/v3.
    const gh = ghOver((url, init) =>
      api.fetch(
        String(url).replace(`https://${MADE_UP_HOST}/api/v3`, 'https://api.github.com'),
        init,
      ),
    );
    const canned = cannedGhLogin(answersVersions);
    return (file, args, options) =>
      args[0] === 'api' ? gh.exec(file, args, options) : canned(file, args, options);
  };

  it("names the issue's close and the order's status comment when the work root is another Brewery's", async () => {
    // A work root of another Brewery: the driver's lock is refused at once, before any process.
    mkdirSync(workRoot);
    writeFileSync(join(workRoot, 'brewery.json'), '{ "brewery": "Other/Brewery" }\n');
    const { exitCode, stdout, stderr } = await cliFromCheckout(
      ['merged', '144', pullRequest],
      brewery.path,
      { exec: exec(), resolve: madeUpPath, denylist: noDenylist, user: () => 'ann', env: {} },
    );
    assert.equal(stderr, '');
    assert.equal(exitCode, 0);
    const [first, ...waiting] = stdout.split('\n');
    assert.equal(first, `#144 merged in ${pullRequest}`);
    assert.equal(waiting.length, 2, stdout);
    assert.match(
      waiting[0] ?? '',
      /^the issue's close and the order's status comment go up at the next foedrum brew or foedrum serve: The work root belongs to the Brewery Other\/Brewery/,
    );
    assert.equal(waiting[1], '');
  });
});
