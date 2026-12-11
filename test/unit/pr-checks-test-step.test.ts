// A failed Actions job whose first failed step comes before the repository's named CI test step never
// ran the tests: the pass reads the job's steps and records the check as such, so it reruns with no
// round (#1758, amends ADR 0530). A fake reader answers the head, its checks and each job's steps, and
// the command log is the real one on a store in memory.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import type { Batch } from '../../src/engine/fold.ts';
import {
  type JobStep,
  type PullRequestCheckReader,
  type ReadCheck,
  recordChecks,
} from '../../src/engine/pr-checks.ts';
import { pullRequestKey, pushKey } from '../../src/engine/pull-request.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import {
  type CheckConclusion,
  type CheckLog,
  type HeadCheck,
  MOST_FAILED_CHECKS,
} from '../../src/schemas/events.ts';
import type { PushResult } from '../../src/schemas/store.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';

const web = 'acme/web';
const pullRequest = 'https://github.com/acme/web/pull/12';
const head = 'a'.repeat(40);
const now = new Date('2026-12-11T09:00:00.000Z');
const recipes = fakeRecipes({
  half: fakeRecipe({ steps: ['plan'], pullRequests: [pullRequest] }),
});
const succeeded: Ending = {
  kind: 'succeeded',
  output: { status: 'done', summary: 'Done', assumptions: [] },
};
const excerpt: CheckLog = { excerpt: '##[error]Process completed with exit code 1.' };

/** A failed Actions job: a check run with the id of its job. */
const failedJob = (name: string, job: number): ReadCheck => ({
  name,
  kind: 'check_run',
  conclusion: 'failure',
  url: `https://github.com/acme/web/actions/runs/1/job/${job}`,
  job,
});
const passedJob = (name: string, job: number): ReadCheck => ({
  ...failedJob(name, job),
  conclusion: 'success',
});

const stepsOf = (...named: [string, CheckConclusion | undefined][]): JobStep[] =>
  named.map(([name, conclusion]) => (conclusion === undefined ? { name } : { name, conclusion }));

/** A job that failed in the step that sets up the machine, before `Test` ran. */
const failedBefore = stepsOf(
  ['Set up job', 'success'],
  ['Disable 8dot3 names', 'failure'],
  ['Test', 'skipped'],
);

/** A reader whose steps, by job, are `steps`; each call it gets is in `calls`. */
const fakeReader = (
  checks: readonly ReadCheck[],
  steps: Record<number, readonly JobStep[] | undefined | Error>,
) => {
  const calls: string[] = [];
  const reader: PullRequestCheckReader = {
    head: async () => head,
    checks: async () => checks,
    log: async () => excerpt,
    steps: async (_url, job) => {
      calls.push(`steps ${job}`);
      const found = steps[job];
      if (found instanceof Error) throw found;
      return found;
    },
  };
  return { reader, calls };
};

describe('recordChecks and the repository’s CI test step (#1758, amends ADR 0530)', () => {
  let store: EventStore;
  let log: CommandLog;
  let failures: { what: string; error: unknown }[];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    failures = [];
    const batchId = 'web-7';
    const accept = (command: Parameters<CommandLog['issue']>[0]): void =>
      assert.equal(log.issue(command, now).kind, 'accepted');
    accept({ kind: 'order', batchId, order: { issue: 7, repo: web } });
    accept({ kind: 'route', batchId, recipe: 'half', reason: 'label', source: 'label' });
    const ref = { batchId, stepId: 'plan', attempt: 1 };
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
    });
    accept({ kind: 'finish', ...ref, ending: succeeded });
    const pushed: PushResult = { branch: 'foedrum/x/acme.web', commit: head, from: 'start' };
    for (const [key, result] of [
      [pushKey(batchId), pushed],
      [pullRequestKey(batchId), pullRequest],
    ] as const) {
      accept({
        kind: 'record',
        event: eventBuilders['effect.applied']({ key: effectKey.encode(key), result }),
      });
    }
  });
  afterEach(() => store.close());

  const batch = (): Batch => {
    const found = log.state().batches.get('web-7');
    assert.ok(found);
    return found;
  };
  const types = (): string[] =>
    store
      .eventsAfter(0)
      .map(({ event }) => event.type)
      .filter((type) => type.startsWith('pull_request.checks'));
  const recorded = (): readonly HeadCheck[] => {
    const record = batch().pullRequestChecks?.[pullRequest];
    assert.equal(record?.kind, 'finished');
    return record.checks;
  };
  const pass = (
    reader: PullRequestCheckReader,
    testStep: (repo: string) => string | undefined = (repo) => (repo === web ? 'Test' : undefined),
  ) =>
    recordChecks(
      {
        log,
        reader,
        clock: () => now,
        failed: (what, error) => failures.push({ what, error }),
        testStep,
      },
      new AbortController().signal,
    );

  it('records a failed job whose first failed step comes before the named test step as failed before the tests', async () => {
    const { reader } = fakeReader([failedJob('ci / test', 9), passedJob('ci / lint', 10)], {
      9: failedBefore,
    });
    await pass(reader);
    assert.deepStrictEqual(recorded(), [
      {
        name: 'ci / test',
        kind: 'check_run',
        conclusion: 'failure',
        url: 'https://github.com/acme/web/actions/runs/1/job/9',
        log: excerpt,
        beforeTests: true,
      },
      {
        name: 'ci / lint',
        kind: 'check_run',
        conclusion: 'success',
        url: 'https://github.com/acme/web/actions/runs/1/job/10',
      },
    ]);
    assert.deepStrictEqual(failures, []);
  });

  it('reads the steps of a failed job only: a job that passed has none read', async () => {
    const { reader, calls } = fakeReader([failedJob('ci / test', 9), passedJob('ci / lint', 10)], {
      9: failedBefore,
      10: stepsOf(['Test', 'success']),
    });
    await pass(reader);
    assert.deepStrictEqual(calls, ['steps 9']);
  });

  it('reads the steps of a record once: a later pass that finds the checks as they were reads and records nothing', async () => {
    const { reader, calls } = fakeReader([failedJob('ci / test', 9)], { 9: failedBefore });
    await pass(reader);
    await pass(reader);
    assert.deepStrictEqual(calls, ['steps 9']);
    assert.deepStrictEqual(types(), ['pull_request.checks_finished']);
  });

  it(`reads the steps of the first ${MOST_FAILED_CHECKS} failed jobs only, as it reads their logs, and flags no job past them`, async () => {
    const jobs = Array.from({ length: MOST_FAILED_CHECKS + 2 }, (_, n) =>
      failedJob(`ci / leg ${n}`, n + 1),
    );
    const steps = Object.fromEntries(jobs.map(({ job }) => [job, failedBefore]));
    const { reader, calls } = fakeReader(jobs, steps);
    await pass(reader);
    assert.equal(calls.length, MOST_FAILED_CHECKS);
    assert.deepStrictEqual(
      recorded().map(({ beforeTests }) => beforeTests === true),
      jobs.map((_, n) => n < MOST_FAILED_CHECKS),
    );
  });

  it('reports a steps read that fails, records nothing, and reads again on the next pass', async () => {
    const broken = fakeReader([failedJob('ci / test', 9)], { 9: new Error('GitHub answered 502') });
    await pass(broken.reader);
    assert.equal(failures.length, 1);
    const error = failures[0]?.error;
    assert.ok(error instanceof Error);
    assert.equal(error.message, 'GitHub answered 502');
    assert.deepStrictEqual(types(), []);
    await pass(fakeReader([failedJob('ci / test', 9)], { 9: failedBefore }).reader);
    assert.deepStrictEqual(types(), ['pull_request.checks_finished']);
    assert.equal(recorded()[0]?.beforeTests, true);
  });

  // The rest stay as they are: a failure the named step does not clearly precede counts a round, as
  // every failed check did before the repository could name a step.
  it('flags no job whose named test step failed itself: regression test', async () => {
    const ran = stepsOf(['Set up job', 'success'], ['Test', 'failure']);
    await pass(fakeReader([failedJob('ci / test', 9)], { 9: ran }).reader);
    assert.equal(recorded()[0]?.beforeTests, undefined);
  });

  it('flags no job whose first failed step comes after the named test step: regression test', async () => {
    const after = stepsOf(['Test', 'success'], ['Upload coverage', 'failure']);
    await pass(fakeReader([failedJob('ci / test', 9)], { 9: after }).reader);
    assert.equal(recorded()[0]?.beforeTests, undefined);
  });

  it('flags no job that has no step of the named name, whatever failed in it: regression test', async () => {
    const lint = stepsOf(['Set up job', 'success'], ['Run lint', 'failure']);
    await pass(fakeReader([failedJob('ci / lint', 9)], { 9: lint }).reader);
    assert.equal(recorded()[0]?.beforeTests, undefined);
  });

  it('flags no job whose steps hold no failed step: regression test', async () => {
    const stopped = stepsOf(['Set up job', 'success'], ['Test', 'cancelled']);
    await pass(fakeReader([failedJob('ci / test', 9)], { 9: stopped }).reader);
    assert.equal(recorded()[0]?.beforeTests, undefined);
  });

  it('records the check as before when its steps cannot be read: regression test', async () => {
    await pass(fakeReader([failedJob('ci / test', 9)], { 9: undefined }).reader);
    assert.equal(recorded()[0]?.beforeTests, undefined);
    assert.deepStrictEqual(failures, []);
  });

  it('reads no steps for a repository that names no test step: regression test', async () => {
    const { reader, calls } = fakeReader([failedJob('ci / test', 9)], { 9: failedBefore });
    await pass(reader, () => undefined);
    assert.deepStrictEqual(calls, []);
    assert.equal(recorded()[0]?.beforeTests, undefined);
  });

  it('reads no steps for a repository other than the one that names the step: regression test', async () => {
    const { reader, calls } = fakeReader([failedJob('ci / test', 9)], { 9: failedBefore });
    await pass(reader, (repo) => (repo === 'acme/api' ? 'Test' : undefined));
    assert.deepStrictEqual(calls, []);
  });
});
