// A survey's check: one run of the confirmed test line against the test map
// the Maltster proposed, before the Gauger starts. A run that disagrees with the map fails the check
// back to the survey while its route has rounds, then sticks the batch on its environment, naming
// what disagreed; a survey that found the map fresh needs no run. Through injected maps, report
// paths and process runner.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createCheckRunner } from '../../src/checks/check-runner.ts';
import type { RepositoryChecks } from '../../src/checks/gravity.ts';
import type { ManifestFreshness, MapRead } from '../../src/checks/test-map.ts';
import { fold } from '../../src/engine/fold.ts';
import type { StepChecks } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { TestMap } from '../../src/schemas/test-map.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

const deadlineAt = '2026-10-31T12:30:00.000Z';
const now = new Date('2026-10-31T12:00:00.000Z');
const base = 'a'.repeat(40);
const tip = 'c'.repeat(40);
const pathOf = (stepId: string, attempt: number) =>
  join('/work', 'acme.api', 'attempts', '12-1', stepId, String(attempt));

/** A finished attempt of `stepId`, started at `commit`, and its route when one sent it. */
const attempt = (
  stepId: string,
  number: number,
  commit: string,
  outcome: Extract<Event, { type: 'step.finished' }>['outcome'],
  route?: { from: string; why: 'failed' },
): Event[] => [
  eventBuilders['step.scheduled']({
    batchId: '12-1',
    stepId,
    attempt: number,
    deadlineAt,
    ...(route === undefined ? {} : { route }),
  }),
  eventBuilders['step.started']({
    batchId: '12-1',
    stepId,
    attempt: number,
    worktree: {
      repo: 'acme/api',
      path: pathOf(stepId, number),
      branch: `foedrum/12-1/${stepId}/${number}`,
      commit,
    },
  }),
  eventBuilders['step.finished']({ batchId: '12-1', stepId, attempt: number, outcome }),
];

const proposed = { status: 'done', summary: 'Proposed the test map', map: 'new' };
const back = { from: 'survey-check', why: 'failed' } as const;
const disagreed = {
  kind: 'failed',
  retryable: false,
  reason: 'the test map the survey proposed disagrees with a run of acme/api',
} as const;

const ordered: Event[] = [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', reason: 'l' }),
];

/** The survey-check's attempt `number`, started at the survey's tip. */
const checking = (number: number): Event[] => [
  eventBuilders['step.scheduled']({
    batchId: '12-1',
    stepId: 'survey-check',
    attempt: number,
    deadlineAt,
  }),
  eventBuilders['step.started']({
    batchId: '12-1',
    stepId: 'survey-check',
    attempt: number,
    worktree: {
      repo: 'acme/api',
      path: pathOf('survey-check', number),
      branch: `foedrum/12-1/survey-check/${number}`,
      commit: tip,
    },
  }),
];

/** The first round: the survey proposed a map, and its check runs. */
const firstRound: Event[] = [
  ...ordered,
  ...attempt('survey', 1, base, { kind: 'succeeded', output: proposed }),
  ...checking(1),
];

/** The last round: the check sent the survey back once, which proposed again. */
const lastRound: Event[] = [
  ...ordered,
  ...attempt('survey', 1, base, { kind: 'succeeded', output: proposed }),
  ...attempt('survey-check', 1, tip, disagreed),
  ...attempt('survey', 2, base, { kind: 'succeeded', output: proposed }, back),
  ...checking(2),
];

const repository: RepositoryChecks = {
  build: null,
  typecheck: null,
  lint: null,
  format: null,
  test: 'npm test',
};

const map: TestMap = {
  derivedFrom: { globs: ['**/package.json'], paths: ['package.json'] },
  modules: [
    {
      name: 'api',
      code: ['src/**'],
      tests: { paths: ['test/**'] },
      testReport: { format: 'tap', path: 'reports/test.tap' },
      coverage: 'none',
    },
  ],
};

const setup = ({
  events = firstRound,
  /** The report paths each pattern finds in the worktree. */
  found = {} as Record<string, string[]>,
  testExit = 0,
  /** The test report foedrum.jsonc names. */
  testReport = undefined as { format: 'junit'; path: string } | undefined,
  /** The proposed map's manifests against the worktree's files. */
  manifests = { kind: 'fresh' } as ManifestFreshness,
  /** The repository's checks in foedrum.jsonc. */
  checksOf = repository,
  /** The map at the commit the survey started at, and the map it left. */
  surveyedFrom = { kind: 'none' } as MapRead,
  proposedMap = { kind: 'map', map } as MapRead,
  /** The maps at other commits, such as an earlier survey round's tip. */
  otherMaps = {} as Record<string, MapRead>,
} = {}) => {
  const ran: string[] = [];
  const stepChecks: StepChecks = {
    find: (recipe, stepId) =>
      recipe === 'nip' && stepId === 'survey-check' ? ['test'] : undefined,
    any: () => true,
    proves: () => undefined,
    redProof: () => undefined,
    surveys: (recipe, stepId) =>
      recipe === 'nip' && stepId === 'survey-check' ? { of: 'survey', maxRounds: 1 } : undefined,
    surveyCheck: () => ({ id: 'survey-check', of: 'survey' }),
  };
  const maps: Record<string, MapRead> = { ...otherMaps, [base]: surveyedFrom, [tip]: proposedMap };
  /** The signal each read of the map got, by the commit or branch read. */
  const signals = new Map<string, AbortSignal | undefined>();
  const runner = createCheckRunner({
    state: () => fold(events),
    checks: stepChecks,
    repositoryChecks: () => checksOf,
    testReport: () => testReport,
    exec: (file) => {
      ran.push(file);
      const output = 'ok 1 - lists the invoices\n';
      return Promise.resolve({ exitCode: testExit, stdout: output, stderr: '', output });
    },
    // The survey's change holds the test map only: no line of code to judge.
    git: async () => ({ code: 0, stdout: '', stderr: '' }),
    reports: { clear: () => {}, read: () => ({ kind: 'missing' }) },
    clone: () => join('/work', 'acme.api', 'clone.git'),
    env: { base: {}, forced: {} },
    clock: () => now,
    platform: 'linux',
    testMap: {
      // A branch holds what the commit its attempt started at holds: no merge here.
      at: async (_repo, rev, signal) => {
        signals.set(rev, signal);
        return maps[rev.startsWith('refs/heads/') ? tip : rev] ?? { kind: 'none' };
      },
      reports: (pattern) => ({ paths: found[pattern] ?? [] }),
      keptIn: () => 'repo',
      manifests: async () => manifests,
      // The survey's change touched the map, as a survey's does.
      touched: async () => ({ paths: ['.foedrum/test-map.jsonc'] }),
    },
  });
  const ref = events.findLast((event) => event.type === 'step.started');
  assert.ok(ref?.type === 'step.started');
  const start = () =>
    runner.start({
      ref: { batchId: ref.batchId, stepId: ref.stepId, attempt: ref.attempt },
      limits: { outDoc: { file: 'out.md', schema: undefined as never } },
    });
  const run = () => start().ended;
  return { run, start, ran, signals };
};

const reported = { 'reports/test.tap': [join(pathOf('survey-check', 1), 'reports', 'test.tap')] };

describe("createCheckRunner: a survey's check against one run (ADR 0298)", () => {
  it('passes a survey-check whose run writes its reports where the proposed map says: regression test', async () => {
    const { run, ran } = setup({ found: reported });
    const end = await run();
    assert.deepEqual(ran, ['npm test']);
    assert.equal(end.ending.kind, 'succeeded');
  });

  it("runs the full test, not the repository's testChanged, in a survey-check: regression test (ADR 0242)", async () => {
    const checksOf = { ...repository, testChanged: 'npm test -- --changed {base}' };
    const { run, ran } = setup({ found: reported, checksOf });
    await run();
    assert.deepEqual(ran, ['npm test']);
  });

  it('fails a survey-check whose run disagrees with the proposed map back to the survey', async () => {
    const { run } = setup();
    const end = await run();
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: false,
      reason:
        'the test map the survey proposed disagrees with a run of acme/api: module "api" wrote no test report at reports/test.tap',
    });
    // The readings stay as they ran.
    assert.deepEqual(
      end.readings?.map((reading) => [reading.check, reading.result]),
      [['test', 'exited']],
    );
  });

  it('fails a survey-check whose run writes a report outside the proposed map back to the survey', async () => {
    const outside = join(pathOf('survey-check', 1), 'out', 'junit.xml');
    const { run } = setup({
      found: { ...reported, 'out/junit.xml': [outside] },
      testReport: { format: 'junit', path: 'out/junit.xml' },
    });
    const end = await run();
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: false,
      reason:
        'the test map the survey proposed disagrees with a run of acme/api: out/junit.xml (a report outside the map)',
    });
  });

  it('sticks the batch on its environment when no proposed map agrees with a run', async () => {
    const { run } = setup({ events: lastRound });
    const end = await run();
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary:
        'no test map the survey proposed agrees with a run of acme/api: module "api" wrote no test report at reports/test.tap',
    });
  });

  it('sticks the batch on its environment when the run under the proposed map fails in its last round', async () => {
    const { run } = setup({ events: lastRound, testExit: 1 });
    const end = await run();
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary:
        'no test map the survey proposed agrees with a run of acme/api: the check "test" (npm test) failed with exit code 1',
    });
  });

  it('sends a survey-check whose proposed map is stale by its manifests back to the survey: regression test', async () => {
    const stale: ManifestFreshness = { kind: 'stale', added: ['svc/package.json'], removed: [] };
    const { run, ran } = setup({ found: reported, manifests: stale });
    const end = await run();
    // Read before the run, so no test line runs.
    assert.deepEqual(ran, []);
    assert.equal(end.ending.kind, 'failed');
    assert.match(
      end.ending.kind === 'failed' ? end.ending.reason : '',
      /^the test map the survey proposed disagrees with a run of acme\/api: the test map of acme\/api is stale: its derivedFrom\.globs match svc\/package\.json \(added\);/,
    );
  });

  it('sticks the batch on its environment when the map the survey proposed again is stale by its manifests: regression test', async () => {
    const stale: ManifestFreshness = { kind: 'stale', added: ['svc/package.json'], removed: [] };
    const { run } = setup({ events: lastRound, found: reported, manifests: stale });
    const end = await run();
    assert.equal(end.ending.kind === 'blocked' && end.ending.blockerKind, 'environment');
    assert.match(
      end.ending.kind === 'blocked' ? end.ending.summary : '',
      /^no test map the survey proposed agrees with a run of acme\/api: the test map of acme\/api is stale:/,
    );
  });

  it('counts only the rounds its route sent back, not a survey retried after a failure: regression test', async () => {
    const retried: Event[] = [
      ...ordered,
      ...attempt('survey', 1, base, { kind: 'failed', retryable: true, reason: 'testMapOnly' }),
      ...attempt('survey', 2, base, { kind: 'succeeded', output: proposed }),
      ...checking(1),
    ];
    const { run } = setup({ events: retried });
    const end = await run();
    assert.equal(end.ending.kind, 'failed');
  });

  it('counts only the rounds its own route sent back, not one another step sent: regression test', async () => {
    const other: Event[] = [
      ...ordered,
      ...attempt('survey', 1, base, { kind: 'succeeded', output: proposed }),
      ...attempt(
        'survey',
        2,
        base,
        { kind: 'succeeded', output: proposed },
        {
          from: 'red',
          why: 'failed',
        },
      ),
      ...checking(1),
    ];
    const { run } = setup({ events: other });
    const end = await run();
    assert.equal(end.ending.kind, 'failed');
  });

  it("skips the survey-check's run when the Brewery keeps the map: regression test", async () => {
    const kept = { status: 'done', summary: 'The Brewery keeps it', map: 'brewery' };
    const events = [
      ...ordered,
      ...attempt('survey', 1, base, { kind: 'succeeded', output: kept }),
      ...checking(1),
    ];
    const { run, ran } = setup({ events });
    const end = await run();
    assert.deepEqual(ran, []);
    assert.deepEqual(end, { ending: { kind: 'succeeded', output: null } });
  });

  const withDocs = (part: TestMap): MapRead => ({
    kind: 'map',
    map: { ...part, docs: { pages: [{ paths: ['README.md'], describes: ['src/**'] }] } } as TestMap,
  });
  /** A survey that found its map stale: the docs part was missing. */
  const added: Event[] = [
    ...ordered,
    ...attempt('survey', 1, base, {
      kind: 'succeeded',
      output: { status: 'done', summary: 'The docs part was missing', map: 'stale' },
    }),
    ...checking(1),
  ];

  it('the survey check runs nothing when the survey changed only the docs part', async () => {
    const { run, ran } = setup({
      events: added,
      surveyedFrom: { kind: 'map', map },
      proposedMap: withDocs(map),
    });
    const end = await run();
    assert.deepEqual(ran, []);
    assert.deepEqual(end, { ending: { kind: 'succeeded', output: null } });
  });

  /** The signal the read of `rev` got in a docs-only check, and the check, ended. */
  const readSignal = async (rev: string) => {
    const { start, signals } = setup({
      events: added,
      surveyedFrom: { kind: 'map', map },
      proposedMap: withDocs(map),
    });
    const check = start();
    await check.ended;
    return { signal: signals.get(rev), check };
  };

  it('hands the stop signal to the read of the map where the batch started', async () => {
    const { signal, check } = await readSignal(base);
    assert.equal(signal?.aborted, false);
    check.stop();
    assert.equal(signal?.aborted, true);
  });

  it('hands the stop signal to the read of the proposed map', async () => {
    const { signal, check } = await readSignal('refs/heads/foedrum/12-1/survey-check/1');
    assert.equal(signal?.aborted, false);
    check.stop();
    assert.equal(signal?.aborted, true);
  });

  it('runs the survey-check when the survey changed a module beside the docs part: regression test', async () => {
    const changed: TestMap = {
      ...map,
      modules: map.modules.map((module) => ({ ...module, code: ['lib/**'] })),
    };
    const { run, ran } = setup({
      events: added,
      found: reported,
      surveyedFrom: { kind: 'map', map },
      proposedMap: withDocs(changed),
    });
    await run();
    assert.deepEqual(ran, ['npm test']);
  });

  it('compares the proposed map with the map where the batch started in a second survey round', async () => {
    const changed: TestMap = {
      ...map,
      modules: map.modules.map((module) => ({ ...module, code: ['lib/**'] })),
    };
    // The first round changed a module; the second, which starts at its tip, added the docs only.
    const firstTip = 'b'.repeat(40);
    const events = [
      ...ordered,
      ...attempt('survey', 1, base, { kind: 'succeeded', output: proposed }),
      ...attempt('survey-check', 1, firstTip, disagreed),
      ...attempt('survey', 2, firstTip, { kind: 'succeeded', output: proposed }, back),
      ...checking(2),
    ];
    const { run, ran } = setup({
      events,
      found: {
        'reports/test.tap': [join(pathOf('survey-check', 2), 'reports', 'test.tap')],
      },
      surveyedFrom: { kind: 'map', map },
      proposedMap: withDocs(changed),
      otherMaps: { [firstTip]: { kind: 'map', map: changed } },
    });
    await run();
    assert.deepEqual(ran, ['npm test']);
  });

  it("skips the survey-check's run when the survey found the map fresh", async () => {
    const fresh = { status: 'done', summary: 'The test map is fresh', map: 'fresh' };
    const events = [
      ...ordered,
      ...attempt('survey', 1, base, { kind: 'succeeded', output: fresh }),
      ...checking(1),
    ];
    const { run, ran } = setup({ events });
    const end = await run();
    assert.deepEqual(ran, []);
    assert.deepEqual(end, { ending: { kind: 'succeeded', output: null } });
  });
});
