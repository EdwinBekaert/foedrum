// `foedrum answer` on a findings stop, through cliFromCheckout: which of the open findings are about
// a test file the batch's Gauger committed is read from the batch's commits in the clone and the
// repository's test map, and a fix on one goes to the Gauger. Real Brewery files, and no
// process: git answers from a fake that starts nothing, and gh from captured output.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { removeTree } from '../../src/platform/remove.ts';
import { recipeText } from '../helpers/brewery-files.ts';
import { cannedGhLogin, MADE_UP_GH, noDenylist } from '../helpers/canned-gh.ts';
import { onCode, onTest, stopAfterGauger, testMapText } from '../helpers/gauger-answer-stop.ts';
import { brewerStep, checkStep } from '../helpers/recipe-steps.ts';
import { config } from '../helpers/serve-brewery.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const from = '1'.repeat(40);
const tip = '2'.repeat(40);
const blob = 'd'.repeat(40);
const MAP_FILE = '.foedrum/test-map.jsonc';

/** Finding 1: about a test file the Gauger committed. */
const gaugerTest = { ...onTest, file: 'spec/poll.spec.ts' };
/** Finding 2: about a code file the Gauger committed, a stub its tests load. */
const gaugerStub = { ...onCode, file: 'src/poll.ts' };
/** Finding 3: about a test file in a test area that the Gauger did not commit. */
const olderTest = { ...onTest, file: 'spec/older.spec.ts', why: 'the older test pins nothing' };
const open = [gaugerTest, gaugerStub, olderTest];

const added = (path: string): string =>
  `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+x\n`;
/** What the Gauger committed: its test file and the stub that file loads. */
const gaugerDiff = [added(gaugerTest.file), added(gaugerStub.file)].join('');

const madeUpPath = (name: string): string => (name === 'gh' ? MADE_UP_GH : `/made-up/bin/${name}`);

describe('foedrum answer sends a fix on a finding about a Gauger test to the Gauger (ADR 0506)', () => {
  let brewery: TempDir;
  let store: string;
  let clone: string;
  let calls: { args: readonly string[]; cwd: string | undefined }[];
  beforeEach(() => {
    brewery = makeTempDir('cli-gauger-answer');
    store = join(brewery.path, '.foedrum', 'index.db');
    clone = join(brewery.path, 'clones', 'web');
    calls = [];
    mkdirSync(join(brewery.path, '.foedrum'));
    mkdirSync(join(brewery.path, 'recipes'));
    mkdirSync(clone, { recursive: true });
    writeFileSync(
      join(brewery.path, 'recipes', 'stout.jsonc'),
      recipeText('stout', [
        brewerStep('gauge', 'gauger'),
        checkStep('red', 'test', {
          expect: 'fail',
          of: 'gauge',
          onFail: { goto: 'gauge', maxRounds: 1 },
        }),
        brewerStep('implement', 'cellarman'),
        brewerStep('taste', 'taster', {
          lens: 'diff/test-design',
          onFindings: { goto: 'implement', maxRounds: 1 },
        }),
        { action: 'openPullRequest' },
      ]),
    );
    writeFileSync(
      join(brewery.path, '.foedrum', 'local.jsonc'),
      JSON.stringify({ clones: { 'acme/web': clone } }),
    );
    const writer = openSqliteEventStore(store);
    writer.withTransaction((tx) => {
      for (const event of stopAfterGauger({
        batchId: '100-1',
        repo: 'acme/web',
        from,
        tip,
        open,
      })) {
        tx.append(event);
      }
    });
    writer.close();
  });
  afterEach(() => removeTree(brewery.path));

  /** Git in the clone, as the commits and the map `repoMap` say: nothing else answers. */
  const gitIn =
    (repoMap: string): ExecProcess =>
    async (file, args, options) => {
      const answer = (stdout: string) => ({
        exitCode: 0,
        stdout,
        stderr: '',
        output: stdout,
      });
      const at = args.indexOf(from);
      if (file === 'git' && args.includes('diff') && at >= 0 && args[at + 1] === tip) {
        calls.push({ args, cwd: options?.cwd });
        return answer(gaugerDiff);
      }
      if (file === 'git' && args[0] === 'ls-tree' && args.includes(MAP_FILE)) {
        calls.push({ args, cwd: options?.cwd });
        return answer(`100644 blob ${blob}\t${MAP_FILE}\0`);
      }
      if (file === 'git' && args.join(' ') === `cat-file blob ${blob}`) {
        calls.push({ args, cwd: options?.cwd });
        return answer(repoMap);
      }
      const output = `git ${args.join(' ')} has no answer`;
      return { exitCode: 128, stdout: '', stderr: output, output };
    };

  const answerWith = (repoMap: string, ...words: string[]) =>
    cliFromCheckout(['answer', '100', ...words], brewery.path, {
      exec: cannedGhLogin(gitIn(repoMap)),
      resolve: madeUpPath,
      denylist: noDenylist,
      user: () => 'ann',
      env: {},
    });
  /** What the answer scheduled, from the events it appended to the store. */
  const answered = async (repoMap: string, ...words: string[]) => {
    const reader = openSqliteEventStore(store, { readOnly: true });
    const before = reader.lastEventId();
    reader.close();
    const { exitCode, stderr } = await answerWith(repoMap, ...words);
    assert.equal(stderr, '');
    assert.equal(exitCode, 0);
    const after = openSqliteEventStore(store, { readOnly: true });
    try {
      return after
        .eventsAfter(before)
        .flatMap(({ event }) =>
          event.type === 'step.scheduled' ? [{ stepId: event.stepId, route: event.route }] : [],
        );
    } finally {
      after.close();
    }
  };
  const viaFindings = { from: 'taste', why: 'findings' };

  describe('with the test map in the repository', () => {
    // The Brewery keeps a map of the repository too, with other tests: it is not read.
    beforeEach(() => {
      mkdirSync(join(brewery.path, 'test-maps', 'acme'), { recursive: true });
      writeFileSync(join(brewery.path, 'foedrum.jsonc'), config());
      writeFileSync(join(brewery.path, 'test-maps', 'acme', 'web.jsonc'), testMapText('test/**'));
    });

    it('schedules the Gauger for a fix on a test file the Gauger committed, read from the commits in the clone and the repository’s map', async () => {
      const scheduled = await answered(testMapText('spec/**'), 'fix', '1', 'ignore', '2,3');
      assert.deepStrictEqual(scheduled, [{ stepId: 'gauge', route: viaFindings }]);
      const diff = calls.find(({ args }) => args.includes('diff'));
      assert.equal(diff?.cwd, clone);
      assert.ok(
        calls.some(({ args, cwd }) => args[0] === 'ls-tree' && cwd === clone),
        'the repository’s map is read in the clone',
      );
    });

    it('schedules the Gauger first when the fix marks a code finding too', async () => {
      const scheduled = await answered(testMapText('spec/**'), 'fix', '1,2', 'ignore', '3');
      assert.deepStrictEqual(scheduled, [{ stepId: 'gauge', route: viaFindings }]);
    });

    it('schedules the step’s findings route for a fix on a code file the Gauger committed, a stub', async () => {
      const scheduled = await answered(testMapText('spec/**'), 'fix', '2', 'ignore', '1,3');
      assert.deepStrictEqual(scheduled, [{ stepId: 'implement', route: viaFindings }]);
    });

    it('schedules the step’s findings route for a fix on a test file the Gauger did not commit', async () => {
      const scheduled = await answered(testMapText('spec/**'), 'fix', '3', 'ignore', '1,2');
      assert.deepStrictEqual(scheduled, [{ stepId: 'implement', route: viaFindings }]);
    });
  });

  describe('at a stop that does not offer the answer', () => {
    beforeEach(() => {
      writeFileSync(join(brewery.path, 'foedrum.jsonc'), config());
      const stuck = stopAfterGauger({ batchId: '100-1', repo: 'acme/web', from, tip, open }).at(-1);
      assert.ok(stuck?.type === 'batch.stuck');
      const writer = openSqliteEventStore(store);
      writer.withTransaction((tx) => tx.append({ ...stuck, options: ['retry', 'cancel'] }));
      writer.close();
    });

    it('refuses the fix, appending nothing, as the stop lists no findings to read', async () => {
      const reader = openSqliteEventStore(store, { readOnly: true });
      const before = reader.lastEventId();
      reader.close();
      const { exitCode, stderr } = await answerWith(testMapText('spec/**'), 'fix', '1');
      assert.equal(exitCode, 1);
      assert.match(stderr, /foedrum answer/);
      const after = openSqliteEventStore(store, { readOnly: true });
      try {
        assert.equal(after.lastEventId(), before);
      } finally {
        after.close();
      }
    });
  });

  describe('with the test map in the Brewery', () => {
    // The repository has a map too, with other tests: it is not read.
    beforeEach(() => {
      mkdirSync(join(brewery.path, 'test-maps', 'acme'), { recursive: true });
      writeFileSync(join(brewery.path, 'foedrum.jsonc'), config({}, { testMap: 'brewery' }));
      writeFileSync(join(brewery.path, 'test-maps', 'acme', 'web.jsonc'), testMapText('spec/**'));
    });

    it('schedules the Gauger for a fix on a test file the Gauger committed, read with the Brewery’s map', async () => {
      const scheduled = await answered(testMapText('test/**'), 'fix', '1', 'ignore', '2,3');
      assert.deepStrictEqual(scheduled, [{ stepId: 'gauge', route: viaFindings }]);
    });
  });
});
