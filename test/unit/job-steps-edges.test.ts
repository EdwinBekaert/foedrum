// The edges of the pass that reads a failed job's steps beside the repository's named CI test step
// (#1758): a reader that has no steps to give, and a pass given up while the steps are read. The command
// log is the real one on a store in memory; a fake reader answers.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import {
  type PullRequestCheckReader,
  type ReadCheck,
  recordChecks,
} from '../../src/engine/pr-checks.ts';
import { pullRequestKey, pushKey } from '../../src/engine/pull-request.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { CheckLog } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';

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
const failedJob: ReadCheck = {
  name: 'ci / test',
  kind: 'check_run',
  conclusion: 'failure',
  url: 'https://github.com/acme/web/actions/runs/1/job/9',
  job: 9,
};
const failedBefore = [
  { name: 'Disable 8dot3 names', conclusion: 'failure' as const },
  { name: 'Test', conclusion: 'skipped' as const },
];

describe('recordChecks: the steps of a failed job, at its edges (#1758)', () => {
  let store: EventStore;
  let log: CommandLog;
  let failures: unknown[];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    failures = [];
    const accept = (command: Parameters<CommandLog['issue']>[0]): void =>
      assert.equal(log.issue(command, now).kind, 'accepted');
    accept({ kind: 'order', batchId: 'web-7', order: { issue: 7, repo: 'acme/web' } });
    accept({
      kind: 'route',
      batchId: 'web-7',
      recipe: 'half',
      reason: 'label',
      source: 'label',
    });
    const ref = { batchId: 'web-7', stepId: 'plan', attempt: 1 };
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
    });
    accept({ kind: 'finish', ...ref, ending: succeeded });
    for (const [key, result] of [
      [pushKey('web-7'), { branch: 'foedrum/x/acme.web', commit: head, from: 'start' }],
      [pullRequestKey('web-7'), pullRequest],
    ] as const) {
      accept({
        kind: 'record',
        event: eventBuilders['effect.applied']({ key: effectKey.encode(key), result }),
      });
    }
  });
  afterEach(() => store.close());

  const recorded = () =>
    log.state().batches.get('web-7')?.pullRequestChecks?.[pullRequest] ?? { kind: 'none' };
  const pass = (reader: PullRequestCheckReader, signal = new AbortController().signal) =>
    recordChecks(
      {
        log,
        reader,
        clock: () => now,
        failed: (_what, error) => failures.push(error),
        testStep: () => 'Test',
      },
      signal,
    );
  const reading = (steps?: PullRequestCheckReader['steps']): PullRequestCheckReader => ({
    head: async () => head,
    checks: async () => [failedJob],
    log: async () => excerpt,
    ...(steps === undefined ? {} : { steps }),
  });

  it('records the check as it was read when the reader has no steps to give, though the repository names a step', async () => {
    await pass(reading());
    const record = recorded();
    assert.equal(record.kind, 'finished');
    assert.deepStrictEqual(record.kind === 'finished' ? record.checks[0] : undefined, {
      name: 'ci / test',
      kind: 'check_run',
      conclusion: 'failure',
      url: 'https://github.com/acme/web/actions/runs/1/job/9',
      log: excerpt,
    });
    assert.deepStrictEqual(failures, []);
  });

  it('reports no failure and records nothing when the pass is given up while the steps are read', async () => {
    const stop = new AbortController();
    await pass(
      reading(async () => {
        stop.abort();
        throw new Error('the read was stopped');
      }),
      stop.signal,
    );
    assert.deepStrictEqual(failures, []);
    assert.equal(recorded().kind, 'none');
  });

  it('records nothing when the pass is given up as the steps come back', async () => {
    const stop = new AbortController();
    await pass(
      reading(async () => {
        stop.abort();
        return failedBefore;
      }),
      stop.signal,
    );
    assert.deepStrictEqual(failures, []);
    assert.equal(recorded().kind, 'none');
  });
});
