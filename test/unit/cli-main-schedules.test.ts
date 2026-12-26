// What cliFromCheckout wires for the schedule lines of `foedrum status` (#1893): the Brewery's issues
// read through gh over a fake GitHub API, the entries of the Brewery's real foedrum.jsonc. No process
// starts: git and anything else but gh answers from a runner that starts nothing.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { removeTree } from '../../src/platform/remove.ts';
import type { Event } from '../../src/schemas/events.ts';
import { MADE_UP_GH, noDenylist } from '../helpers/canned-gh.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { flagValue, ghOver } from '../helpers/fake-gh.ts';
import { type FakeApiIssue, fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { config } from '../helpers/serve-brewery.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const startsNothing: ExecProcess = async (file) => {
  const output = `${file}: not started in a unit test`;
  return { exitCode: null, stdout: '', stderr: output, output };
};
const madeUpPath = (name: string): string => (name === 'gh' ? MADE_UP_GH : `/made-up/bin/${name}`);

describe('cliFromCheckout and the schedule lines of status (#1893)', () => {
  let brewery: TempDir;
  beforeEach(() => {
    brewery = makeTempDir('cli-schedules');
    mkdirSync(join(brewery.path, '.foedrum'));
    const store = openSqliteEventStore(join(brewery.path, '.foedrum', 'index.db'));
    store.withTransaction((tx) => {
      tx.append(eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 } }));
    });
    store.close();
  });
  afterEach(() => removeTree(brewery.path));

  const stoutIssue: FakeApiIssue = {
    number: 5,
    labels: ['recipe:stout'],
    author: 'ann',
    title: 'Scheduled stout',
    state: 'closed',
    created: '2026-10-01T09:30:00.000Z',
  };

  /** `foedrum status` with `issues` of Acme/Brewery on a fake GitHub; the requests it made. */
  const status = async (file: string, issues: FakeApiIssue[] = [stoutIssue]) => {
    writeFileSync(join(brewery.path, 'foedrum.jsonc'), file);
    const github = fakeGitHubApi({ login: 'ann', issues: { 'acme/brewery': issues } });
    const gh = ghOver(github.fetch);
    const result = await cliFromCheckout(['status'], brewery.path, {
      exec: (command, args, options) =>
        command === 'gh' ? gh.exec(command, args, options) : startsNothing(command, args, options),
      resolve: madeUpPath,
      denylist: noDenylist,
      env: {},
    });
    return { ...result, requests: github.requests, calls: gh.calls };
  };

  it("says the next time of each schedule of the Brewery's foedrum.jsonc, from its issues on GitHub", async () => {
    const { stdout, stderr, requests } = await status(
      config({ schedules: [{ recipe: 'stout', every: '7d' }] }),
    );
    assert.equal(stderr, '');
    assert.deepEqual(
      stdout.split('\n').slice(0, 3),
      ['serve is not running', 'schedule stout every 7d: next 2026-10-08 09:30 UTC', ''],
      stdout,
    );
    assert.deepEqual(requests, [
      'GET /repos/Acme/Brewery/issues?labels=recipe%3Astout&state=all&per_page=10',
    ]);
  });

  it('says whether an entry still waits for a learning issue, by its batch in the store', async () => {
    const file = config({
      schedules: [
        { recipe: 'repitch', every: '28d' },
        { recipe: 'rack', every: '28d', after: 'repitch' },
      ],
    });
    const learning: FakeApiIssue = {
      ...stoutIssue,
      number: 8,
      labels: ['recipe:repitch'],
      title: 'Scheduled repitch',
      state: 'open',
      // Far from 28 days old, so only its batch can release the entry after it.
      created: new Date().toISOString(),
    };
    const append = (events: readonly Event[]) => {
      const store = openSqliteEventStore(join(brewery.path, '.foedrum', 'index.db'));
      store.withTransaction((tx) => {
        for (const event of events) tx.append(event);
      });
      store.close();
    };
    const rackLine = async (): Promise<string> => {
      const { stdout } = await status(file, [learning]);
      return stdout.split('\n').find((line) => line.startsWith('schedule rack ')) ?? stdout;
    };

    append([
      eventBuilders['batch.ordered']({ batchId: '8-1', order: { issue: 8 } }),
      recipeChosenBy.label({ batchId: '8-1', recipe: 'repitch' }),
    ]);
    assert.match(await rackLine(), /^schedule rack every 28d.*\bwaits\b.*#8\b/);

    // A learning batch a person cancelled has nothing more to ask.
    append([eventBuilders['batch.cancelled']({ batchId: '8-1' })]);
    assert.match(await rackLine(), /^schedule rack every 28d: next \d{4}-/);
  });

  it("reads them from the host foedrum.jsonc's githubApi names: regression test", async () => {
    const githubApi = 'https://ghe.example.com/api/v3';
    const { calls, stderr } = await status(
      config({ githubApi, schedules: [{ recipe: 'stout', every: '7d' }] }),
    );
    assert.equal(stderr, '');
    assert.deepEqual(
      calls.map(({ args }) => flagValue(args, '--hostname')),
      ['ghe.example.com'],
    );
  });

  it('says none, and asks GitHub nothing, for a foedrum.jsonc that does not name the Brewery', async () => {
    const { stdout, requests } = await status(
      JSON.stringify({ schedules: [{ recipe: 'stout', every: '7d' }], repositories: {} }),
    );
    assert.equal(stdout.includes('schedule'), false, stdout);
    assert.deepEqual(requests, []);
  });
});
