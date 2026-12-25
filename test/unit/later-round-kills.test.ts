// What the red proof and the follow-up of a later round do where a real run differs from a tidy
// one: a test placed by its path in a scratch tree, a run its time limit ends, a deleted test file,
// and survivors left by a round its own red test proved. Through createMappedProof and the command
// log on fakes; no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { TestRunEnd } from '../../src/checks/check-runner.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { mutantsCapEffects } from '../../src/engine/mutants-cap.ts';
import { pullRequestKey, pushKey } from '../../src/engine/pull-request.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ReportedTest } from '../../src/formats/test-report.ts';
import type { MutantRecord } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { done } from '../helpers/follow-on-endings.ts';
import {
  addSurvivor,
  passing,
  proveSurvivorRound,
  ran,
  strengthened,
  testFile,
  worktreePath,
} from '../helpers/later-round-proof.ts';
import {
  fileText,
  junitMap,
  junitTests,
  newFile,
  noKill,
  provenByKill,
  rewritten,
  testcase,
  testsuite,
  weakenedAt,
} from '../helpers/later-round-reports.ts';
import { mutantsHost } from '../helpers/mutants-host.ts';
import { blockedOn, clampSurvivor } from '../helpers/survivor-rounds.ts';

const olderFile = 'test/old.test.mjs';
const deletedFile = [
  `diff --git a/${olderFile} b/${olderFile}`,
  `--- a/${olderFile}`,
  '+++ /dev/null',
  '@@ -1 +0,0 @@',
  "-test('adds two numbers again', () => {});",
  '',
].join('\n');

/**
 * The red proof of a survivor round that changed `round`, where every test passes on its code and a
 * run of a tree holding a survivor's edit ends as `mutated` says for that tree's folder.
 */
const prove = async (
  round: string,
  mutated: (tree: string) => TestRunEnd = () => assert.fail('no survivor is run'),
) => {
  const end = await proveSurvivorRound({
    round,
    listed: ['src/add.mjs', testFile, olderFile],
    mutated: ({ path }) => mutated(path),
  });
  return end.ending;
};

describe('the kills of a survivor round that added no test', () => {
  it('counts a strengthened test the run places under the real path of its scratch tree', async () => {
    const ending = await prove(strengthened, (tree) => {
      const file = join(tree.replace('/scratch', '/private/scratch'), testFile);
      return ran([{ ...passing('adds two numbers', file), result: 'failed' }]);
    });
    assert.deepEqual(ending, { kind: 'succeeded', output: { shownBy: ['adds two numbers'] } });
  });

  it("counts no kill for a run its own time limit ends, which names no test of the round's", async () => {
    const ending = await prove(strengthened, () => ({
      kind: 'ran',
      reading: {
        result: 'killed',
        killed: 'timed-out',
        check: 'test',
        command: 'npm test',
        durationMs: 0,
        tail: '',
      },
      reports: [],
    }));
    assert.deepEqual(ending, noKill);
  });

  it('asks a kill of a round that only deleted a test file', async () => {
    const ending = await prove(deletedFile, () =>
      ran([{ ...passing('adds two numbers', testFile), result: 'failed' }]),
    );
    assert.deepEqual(ending, noKill);
  });
});

/** The test of the round failing on its code by its own assertion, placed in `file`. */
const ownRed = (file = testFile): ReportedTest => ({
  ...passing('adds two numbers', file),
  result: 'failed',
  assertion: true,
});

describe('a survivor round whose own red test fails on its code', () => {
  it("knows the test as its own where the report places it under the worktree's real path", async () => {
    const real = (path: string): string => path.replace('work', 'private-work');
    const end = await proveSurvivorRound({
      round: strengthened,
      onCode: [ownRed(join(real(worktreePath), testFile))],
      mutated: () => ran([passing('adds two numbers')]),
      realPath: real,
    });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
  });

  it('leaves a survivor whose run timed out to the follow-up when the round added no test', async () => {
    const end = await proveSurvivorRound({
      round: strengthened,
      onCode: [ownRed()],
      mutated: () => ({
        kind: 'ran',
        reading: {
          result: 'killed',
          killed: 'timed-out',
          check: 'test',
          command: 'npm test',
          durationMs: 0,
          tail: '',
        },
        reports: [],
      }),
    });
    assert.deepEqual(end.survivorsLeft, [addSurvivor]);
  });
});

/** A first round's two test files with a test of one name each, and their runner's JUnit. */
interface Namesakes {
  files: Record<string, string[]>;
  /** The test map's pattern for the files. */
  area: string;
  /** What the run reports, where a survivor fails the test of the first file. */
  report: (survivorRun: boolean) => ReportedTest[];
}

/** pytest's, which names a file by its dotted classname alone. */
const pytestZeros: Namesakes = {
  files: {
    'tests/test_add.py': ['def test_zero():', '    assert add(0, 0) == 0'],
    'tests/test_clamp.py': ['def test_zero():', '    assert clamp(0) == 0'],
  },
  area: 'tests/**',
  report: (survivorRun) =>
    junitTests(
      testsuite(
        'pytest',
        testcase({
          classname: 'tests.test_add',
          name: 'test_zero',
          ...(survivorRun ? { failure: { message: 'assert -1 == 0' } } : {}),
        }),
        testcase({ classname: 'tests.test_clamp', name: 'test_zero' }),
      ),
    ),
};

/** vitest's, which names a file by its path as the classname. */
const vitestZeros: Namesakes = {
  files: {
    'test/add.test.mjs': ["test('zero', () => {", '  expect(add(0, 0)).toBe(0);', '});'],
    'test/clamp.test.mjs': ["test('zero', () => {", '  expect(clamp(0)).toBe(0);', '});'],
  },
  area: 'test/**',
  report: (survivorRun) =>
    junitTests(
      testsuite(
        'test/add.test.mjs',
        testcase({
          classname: 'test/add.test.mjs',
          name: 'zero',
          ...(survivorRun
            ? { failure: { message: 'expected -1 to be 0', type: 'AssertionError' } }
            : {}),
        }),
      ),
      testsuite(
        'test/clamp.test.mjs',
        testcase({ classname: 'test/clamp.test.mjs', name: 'zero' }),
      ),
    ),
};

/** The red proof of a survivor round that wrote line 2 of each file `to` names. */
const proveZeroTests = (
  to: Readonly<Record<string, string>>,
  { files, area, report }: Namesakes = pytestZeros,
) => {
  const changed = Object.entries(files).map(([path, lines]) => {
    const line = to[path];
    const change =
      line === undefined
        ? { round: '', after: fileText(lines) }
        : rewritten(path, lines, { 2: line });
    return { path, lines, ...change };
  });
  return proveSurvivorRound({
    first: changed.map(({ path, lines }) => newFile(path, lines)).join(''),
    round: changed.map(({ round }) => round).join(''),
    files: Object.fromEntries(
      changed.map(({ path, lines, after }) => [path, { before: fileText(lines), after }]),
    ),
    listed: ['src/add.mjs', ...Object.keys(files)],
    map: junitMap({ name: 'api', tests: [area] }),
    onCode: report(false),
    mutated: () => ran(report(true)),
  });
};

describe('a survivor round with a test of one name in each of two test files', () => {
  it('refuses a line of a namesake in another test file than the killing test', async () => {
    const end = await proveZeroTests({
      'tests/test_add.py': '    assert add(-1, 1) == 0',
      'tests/test_clamp.py': '    clamp(0)',
    });
    assert.deepEqual(end.ending, weakenedAt('tests/test_clamp.py', 2));
  });

  it('refuses a line of a namesake in another test file, told apart by a path classname', async () => {
    const end = await proveZeroTests(
      {
        'test/add.test.mjs': '  expect(add(-1, 1)).toBe(0);',
        'test/clamp.test.mjs': '  clamp(0);',
      },
      vitestZeros,
    );
    assert.deepEqual(end.ending, weakenedAt('test/clamp.test.mjs', 2));
  });

  it('accepts a line of the killing test, whose namesake stands in another test file', async () => {
    const end = await proveZeroTests({ 'tests/test_add.py': '    assert add(-1, 1) == 0' });
    provenByKill(end.ending, /test_zero/);
  });

  it('counts no namesake of another file against the only test of its name in a file', async () => {
    const other = 'test/clamp.test.mjs';
    // The inner group's name stands on the next line, so no line that opens a group spells it.
    const unspelled = [
      "describe('arithmetic', () => {",
      '  describe(',
      "    'addition',",
      '    () => {',
      "      it('works', () => {",
      '        assert.equal(add(1, 2), 3);',
      '      });',
      '    },',
      '  );',
      '});',
    ];
    const clamping = ["test('works', () => {", '  assert.equal(clamp(12), 10);', '});'];
    const { round, after } = rewritten(testFile, unspelled, {
      6: '        assert.equal(add(-1, -2), -3);',
    });
    // node's JUnit: a file and no line on each test.
    const report = (root: string, survivorRun: boolean): ReportedTest[] =>
      junitTests(
        testsuite(
          'arithmetic',
          testsuite(
            'addition',
            testcase({
              name: 'works',
              classname: 'arithmetic.addition',
              file: join(root, testFile),
              ...(survivorRun ? { failure: { message: 'boom', type: 'testCodeFailure' } } : {}),
            }),
          ),
        ),
        testcase({ name: 'works', classname: 'test', file: join(root, other) }),
      );
    const end = await proveSurvivorRound({
      first: newFile(testFile, unspelled) + newFile(other, clamping),
      round,
      files: {
        [testFile]: { before: fileText(unspelled), after },
        [other]: { before: fileText(clamping), after: fileText(clamping) },
      },
      listed: ['src/add.mjs', testFile, other],
      onCode: report(worktreePath, false),
      mutated: ({ path }) => ran(report(path, true)),
    });
    provenByKill(end.ending, /works/);
  });
});

describe('a survivor round that renamed a test file', () => {
  it('judges the file by its new path, so a move out of the test areas changes not only tests', async () => {
    const moved = [
      `diff --git a/${testFile} b/src/add.test.mjs`,
      `--- a/${testFile}`,
      '+++ b/src/add.test.mjs',
      '@@ -2 +2 @@',
      '-  assert.equal(add(1, 2), 3);',
      '+  assert.equal(add(-1, -2), -3);',
      '',
    ].join('\n');
    const ending = await prove(moved, () =>
      ran([{ ...passing('adds two numbers'), result: 'failed' }]),
    );
    assert.deepEqual(ending, {
      kind: 'failed',
      retryable: false,
      reason:
        'the red proof of step gauge failed: no test fails, so none shows the behaviour missing',
    });
  });
});

describe('the note of the follow-up after a survivor round its own red test proved', () => {
  const batchId = '12-1';
  const now = new Date('2026-12-22T09:00:00.000Z');
  const at = '2026-12-22T08:00:00.000Z';
  const head = 'a'.repeat(40);
  const recipes = fakeRecipes({
    twice: fakeRecipe({
      steps: ['implement', 'red', 'brett', 'open'],
      checks: ['red'],
      actions: { open: 'openPullRequest' },
      blockingBrett: ['brett'],
      routes: { brett: { findings: 'implement' }, red: { failed: 'implement' } },
      maxRounds: 2,
      pullRequests: [],
    }),
  });
  let store: EventStore;
  let log: CommandLog;
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
  });
  afterEach(() => store.close());

  const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = log.issue(command, now);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  /** Starts the scheduled attempt of `stepId`. */
  const begin = (stepId: string) => {
    const attempts = log.state().batches.get(batchId)?.steps.get(stepId)?.attempts;
    const next = [...(attempts?.values() ?? [])].find(({ phase }) => phase === 'scheduled');
    assert.ok(next, `${stepId} is not scheduled`);
    const ref = { batchId, stepId, attempt: next.attempt };
    const worktree = { repo: 'acme/web', path: `/w/${stepId}`, branch: stepId, commit: head };
    accept({ kind: 'record', event: eventBuilders['step.started']({ at, ...ref, worktree }) });
    return ref;
  };
  const run = (
    stepId: string,
    ending: Ending = done(),
    found: { mutants?: MutantRecord[]; survivorsLeft?: MutantRecord[] } = {},
  ): void => {
    const ref = begin(stepId);
    accept({ kind: 'finish', ...ref, ending, ...found });
  };

  it('says the round left some alive, not that it killed none, while a send-back is left', async () => {
    accept({ kind: 'order', batchId, order: { issue: 12 } });
    accept({ kind: 'route', batchId, recipe: 'twice', reason: 'label', source: 'label' });
    run('implement');
    run('red');
    const lived = blockedOn(clampSurvivor.file, clampSurvivor.line, 'a mutant survived');
    run('brett', lived, { mutants: [clampSurvivor] });
    run('implement');
    run('red', done(), { survivorsLeft: [clampSurvivor] });
    run('brett', done(), { mutants: [] });
    const open = begin('open');
    for (const [key, result] of [
      [pushKey(batchId, 1), { branch: 'foedrum/12-1', commit: head, from: 'start' }],
      [pullRequestKey(batchId), 'https://github.com/acme/web/pull/31'],
    ] as const) {
      const event = eventBuilders['effect.applied']({ key: effectKey.encode(key), result });
      accept({ kind: 'record', event });
    }
    accept({ kind: 'finish', ...open, ending: done() });

    const { host, comments } = mutantsHost();
    const effects = mutantsCapEffects({ host, recipes, subOrderLines: 1500 });
    for (const key of effects.due(log.state(), batchId)) {
      const encoded = effectKey.encode(key);
      await effects.target.find(encoded);
      await effects.target.apply(encoded);
    }
    assert.equal(comments.length, 1);
    assert.match(comments[0]?.body ?? '', /^A round for the survivors of `brett` left some alive/);
    assert.doesNotMatch(comments[0]?.body ?? '', /killed none|used up/);
  });
});
