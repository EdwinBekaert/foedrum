// What the red proof and the follow-up of a later round do where a real run differs from a tidy
// one: a test placed by its path in a scratch tree, a run its time limit ends, a deleted test file,
// a recipe chosen again while a round waits, and survivors left by a round its own red test proved.
// Through createMappedProof and the command log on fakes; no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { TestRunEnd } from '../../src/checks/check-runner.ts';
import { createMappedProof } from '../../src/checks/mapped-proof.ts';
import { readingOn } from '../../src/checks/setup.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import { mutantsCapEffects } from '../../src/engine/mutants-cap.ts';
import { pullRequestKey, pushKey } from '../../src/engine/pull-request.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { survivorText } from '../../src/engine/survivors.ts';
import type { ReportedTest } from '../../src/formats/test-report.ts';
import type { Event, MutantRecord } from '../../src/schemas/events.ts';
import type { TestMap } from '../../src/schemas/test-map.ts';
import { fakeGit, ok } from '../helpers/attempt-worktrees.ts';
import { gitOnHistory, lineOf } from '../helpers/commit-history.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { done } from '../helpers/follow-on-endings.ts';
import { attemptStartedAt, tipOf } from '../helpers/gauge-attempts.ts';
import { mutantsHost } from '../helpers/mutants-host.ts';
import { blockedOn, clampSurvivor } from '../helpers/survivor-rounds.ts';

const root = join('/work', 'acme.api', 'attempts', '12-1', 'red', '1');
const deadlineAt = '2026-10-18T12:30:00.000Z';
/** The batch's base, where the first round started. */
const start = 'a'.repeat(40);
/** Where the code step ended and the round for the survivor started. */
const coded = 'c'.repeat(40);
const redStart = 'b'.repeat(40);

const testFile = 'test/add.test.mjs';
const olderFile = 'test/old.test.mjs';
const survivor: MutantRecord = {
  file: 'src/add.mjs',
  line: 1,
  description: 'add subtracts',
  original: 'export const add = (a, b) => a + b;',
  replacement: 'export const add = (a, b) => a - b;',
  verdict: { kind: 'survived' },
  durationMs: 0,
};
const map: TestMap = {
  derivedFrom: { globs: ['**/package.json'], paths: ['package.json'] },
  modules: [
    {
      name: 'web',
      code: ['src/**'],
      tests: { paths: ['test/**'] },
      testReport: { format: 'tap', path: 'web.tap' },
      coverage: 'none',
    },
  ],
};

const patch = (path: string, from: string, to: string, ...hunk: string[]): string =>
  [`diff --git a/${path} b/${path}`, `--- ${from}`, `+++ ${to}`, ...hunk, ''].join('\n');
const firstRound = patch(
  testFile,
  '/dev/null',
  `b/${testFile}`,
  '@@ -0,0 +1,3 @@',
  "+test('adds two numbers', () => {",
  '+  assert.equal(add(1, 2), 3);',
  '+});',
);
const strengthened = patch(
  testFile,
  `a/${testFile}`,
  `b/${testFile}`,
  '@@ -2 +2 @@',
  '-  assert.equal(add(1, 2), 3);',
  '+  assert.equal(add(-1, -2), -3);',
);
const deletedFile = patch(
  olderFile,
  `a/${olderFile}`,
  '/dev/null',
  '@@ -1 +0,0 @@',
  "-test('adds two numbers again', () => {});",
);

/** A batch whose mutant step found the survivor, sent the Gauger back for it, and now proves red. */
const events: Event[] = (() => {
  const [scheduled, started] = attemptStartedAt('mutants', 1, coded);
  assert.ok(scheduled && started);
  return [
    eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
    recipeChosenBy.label({ batchId: '12-1', recipe: 'nip', reason: 'l', source: 'label' }),
    ...attemptStartedAt('gauge', 1, start),
    scheduled,
    started,
    eventBuilders['step.finished']({
      batchId: '12-1',
      stepId: 'mutants',
      attempt: 1,
      outcome: { kind: 'failed', retryable: false, reason: 'blocked (findings): a mutant lived' },
      mutants: [survivor],
    }),
    ...attemptStartedAt('gauge', 2, coded, { route: { from: 'mutants', why: 'findings' } }),
    ...attemptStartedAt('red', 1, redStart).slice(0, 2),
  ];
})();

/**
 * A batch whose Taster of the tests sent the Gauger back on code, a person choosing another recipe
 * between that round's scheduling and its start.
 */
const tasterSent: Event[] = (() => {
  const [scheduled, ...rest] = attemptStartedAt('gauge', 2, coded, {
    route: { from: 'taste-tests', why: 'findings' },
  });
  assert.ok(scheduled);
  return [
    eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
    recipeChosenBy.label({ batchId: '12-1', recipe: 'nip', reason: 'l', source: 'label' }),
    ...attemptStartedAt('gauge', 1, start, {
      output: { tests: ['adds two numbers'], regressionTests: [] },
    }),
    scheduled,
    recipeChosenBy.human({ batchId: '12-1', recipe: 'pint' }),
    ...rest,
    ...attemptStartedAt('red', 1, redStart).slice(0, 2),
  ];
})();

/**
 * The red proof of a round that changed `round`, a survivor round unless `history` says otherwise,
 * where every test passes on its code and a run of a tree holding a survivor's edit ends as
 * `mutated` says for that tree's folder.
 */
const prove = async (
  round: string,
  mutated: (tree: string) => TestRunEnd = () => assert.fail('no survivor is run'),
  history: readonly Event[] = events,
) => {
  const { git: reading } = fakeGit((_cwd, args) => {
    if (args[0] === 'cat-file') return ok(`${survivor.original}\n`);
    if (args.includes('--diff-filter=D')) return ok('');
    if (args[0] === 'ls-tree') return ok(`src/add.mjs\0${testFile}\0${olderFile}\0`);
    const range = args
      .flatMap((arg) => arg.split(/\.{2,3}/))
      .filter((arg) => /^[0-9a-f]{40}$/.test(arg))
      .join('..');
    return ok(range === `${coded}..${tipOf(2)}` ? round : firstRound);
  });
  const { git } = gitOnHistory(lineOf(start, tipOf(1), coded, tipOf(2)), reading);
  let trees = 0;
  const { proveRed } = createMappedProof({
    git,
    clone: () => join('/work', 'acme.api', 'clone.git'),
    repositoryChecks: () => ({
      build: null,
      typecheck: null,
      lint: null,
      format: null,
      test: 'npm test',
    }),
    platform: 'linux',
    clock: () => new Date('2026-10-18T12:00:00.000Z'),
    reports: { clear: () => {}, read: () => ({ kind: 'missing' }) },
    testReportsOf: () => ({
      reports: [{ tests: [passing('adds two numbers', testFile)], other: '' }],
    }),
    readingIn: (check, result) => readingOn(check, result, false),
    runCheck: async () => ({ exitCode: 0, stdout: '', stderr: '', output: '', durationMs: 0 }),
    prepare: () => undefined,
    testMap: {
      at: async () => ({ kind: 'map', map }),
      reports: () => ({ paths: [] }),
      // A link leads to the scratch trees, as to macOS's /tmp.
      realPath: (path) => path.replace('/scratch', '/private/scratch'),
      isFolder: () => false,
    },
    cellarman: (_recipe, stepId) => stepId === 'implement',
    testsTaster: (recipe, stepId) => recipe === 'nip' && stepId === 'taste-tests',
    scratch: {
      tree:
        () =>
        async (_commit, use, options = {}) => {
          trees += 1;
          return use(`/scratch/${options.edit === undefined ? 'plain' : 'edited'}/${trees}`);
        },
      testRun: async ({ path }) =>
        path.startsWith('/scratch/edited')
          ? mutated(path)
          : ran([passing('adds two numbers', testFile)]),
    },
  });
  const batch = fold(history).batches.get('12-1');
  assert.ok(batch);
  const end = await proveRed(
    batch,
    { batchId: '12-1', stepId: 'red', attempt: 1 },
    { repo: 'acme/api', path: root, branch: 'foedrum/12-1/red/1', commit: redStart },
    deadlineAt,
    'gauge',
    new AbortController().signal,
    async () => start,
  );
  return end.ending;
};

const passing = (name: string, file: string): ReportedTest => ({
  name,
  result: 'passed',
  leaf: true,
  detail: '',
  location: { file, line: 1 },
});
const ran = (tests: ReportedTest[]): TestRunEnd => ({
  kind: 'ran',
  reading: {
    result: 'exited',
    check: 'test',
    command: 'npm test',
    durationMs: 0,
    exitCode: tests.some(({ result }) => result === 'failed') ? 1 : 0,
    tail: '',
  },
  reports: [{ tests, other: '' }],
});
const noKill = {
  kind: 'failed',
  retryable: false,
  reason: `the red proof of step gauge failed: no new test fails on a surviving mutant: ${survivorText(survivor)}`,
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

describe("a round the Taster of the tests sent, the batch's recipe chosen again meanwhile", () => {
  it('is told by the recipe it was scheduled under, and may rewrite a first-round line', async () => {
    assert.deepEqual(await prove(strengthened, undefined, tasterSent), {
      kind: 'succeeded',
      output: { shownBy: ['adds two numbers'] },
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
