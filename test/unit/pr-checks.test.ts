// The checks GitHub runs on an open pull request's head: a fake reader answers the head
// and its checks, and the command log is the real one on a store in memory.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { formatReplay } from '../../src/cli/replay.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import type { Batch } from '../../src/engine/fold.ts';
import { createIntake, type IntakeNotice } from '../../src/engine/intake.ts';
import type { PullRequestState } from '../../src/engine/issue-claims.ts';
import {
  checkPassed,
  type PullRequestCheckReader,
  type ReadCheck,
  recordChecks,
} from '../../src/engine/pr-checks.ts';
import { openOf, pullRequestKey, pushKey } from '../../src/engine/pull-request.ts';
import { claimedPullRequestsOf } from '../../src/engine/pull-request-claims.ts';
import { pullRequestProblem } from '../../src/engine/pull-request-fix.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { checkLines, renderStatus } from '../../src/engine/status-comment.ts';
import {
  type CheckConclusion,
  type CheckLog,
  type Event,
  MAX_HEAD_CHECKS,
  MAX_LOG_UNREAD_LENGTH,
  MOST_FAILED_CHECKS,
  type PullRequestOrigin,
} from '../../src/schemas/events.ts';
import type { PushResult } from '../../src/schemas/store.ts';
import { blockersNotRead } from '../helpers/blockers.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeGitHub } from '../helpers/fake-github.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { answeredPost, answeredStop, posted, stopped, tasting } from '../helpers/guest-rounds.ts';
import { addedByAuthor } from '../helpers/labels-added.ts';
import { baseChecked, baseTip } from '../helpers/open-pull-request.ts';
import { claimOrigin } from '../helpers/pull-request-claim.ts';

const web = 'acme/web';
const pullRequest = 'https://github.com/acme/web/pull/12';
const head = 'a'.repeat(40);
const moved = 'f'.repeat(40);
const first = new Date('2026-10-26T09:00:00.000Z');
const recipes = fakeRecipes({
  half: fakeRecipe({ steps: ['plan'], pullRequests: [pullRequest] }),
});
const succeeded: Ending = {
  kind: 'succeeded',
  output: { status: 'done', summary: 'Done', assumptions: [] },
};

const passed = (name: string, url?: string): ReadCheck => ({
  name,
  kind: 'check_run',
  conclusion: 'success',
  ...(url === undefined ? {} : { url }),
});
const running = (name: string): ReadCheck => ({ name, kind: 'check_run' });
const failing = (name: string, conclusion: CheckConclusion, url?: string): ReadCheck => ({
  name,
  kind: 'check_run',
  conclusion,
  ...(url === undefined ? {} : { url }),
});

/** A failed Actions job: a check run with the id of its job, whose log the reader reads. */
const failedJob = (name: string, job: number): ReadCheck => ({
  ...failing(name, 'failure', `https://github.com/acme/web/actions/runs/1/job/${job}`),
  job,
});

/**
 * A reader whose pull request heads `state.head`, with the checks of each head in `checks`, and
 * the log of each job in `logs`.
 */
const fakeReader = (
  checks: Record<string, readonly ReadCheck[] | Error>,
  logs: Record<number, CheckLog | Error> = {},
) => {
  const state = { head: head as string | Error };
  const calls: string[] = [];
  const reader: PullRequestCheckReader = {
    head: async (url) => {
      calls.push(`head ${url}`);
      if (state.head instanceof Error) throw state.head;
      return state.head;
    },
    checks: async (url, sha) => {
      calls.push(`checks ${url} ${sha.slice(0, 1)}`);
      const found = checks[sha];
      if (found === undefined) throw new Error(`no checks for ${sha}`);
      if (found instanceof Error) throw found;
      return found;
    },
    log: async (url, job) => {
      calls.push(`log ${url} ${job}`);
      const found = logs[job];
      if (found === undefined) throw new Error(`no log for ${job}`);
      if (found instanceof Error) throw found;
      return found;
    },
  };
  return { reader, state, calls };
};

describe('recordChecks', () => {
  let store: EventStore;
  let log: CommandLog;
  let failures: { what: string; error: unknown }[];
  let now: Date;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    failures = [];
    now = first;
  });
  afterEach(() => store.close());

  const accept = (command: Parameters<CommandLog['issue']>[0]): void =>
    assert.equal(log.issue(command, now).kind, 'accepted');
  const ledger = (key: Parameters<typeof effectKey.encode>[0], result: unknown): void =>
    accept({
      kind: 'record',
      event: eventBuilders['effect.applied']({ key: effectKey.encode(key), result }),
    });
  /**
   * `web-7` on tap with the pull request its ledger opened and the commit its push recorded; with
   * `claim`, its order also claimed the pull request numbered `issue`.
   */
  const onTap = (batchId = 'web-7', issue = 7, claim?: PullRequestOrigin): void => {
    accept({
      kind: 'order',
      batchId,
      order: { issue, repo: web },
      ...(claim === undefined ? {} : { claimedPullRequest: claim }),
    });
    accept({ kind: 'route', batchId, recipe: 'half', reason: 'label', source: 'label' });
    const ref = { batchId, stepId: 'plan', attempt: 1 };
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
    });
    accept({ kind: 'finish', ...ref, ending: succeeded });
    const pushed: PushResult = { branch: 'foedrum/x/acme.web', commit: head, from: 'start' };
    ledger(pushKey(batchId), pushed);
    ledger(pullRequestKey(batchId), pullRequest);
  };
  const batch = (batchId = 'web-7'): Batch => {
    const found = log.state().batches.get(batchId);
    assert.ok(found);
    return found;
  };
  const types = (): string[] =>
    store
      .eventsAfter(0)
      .map(({ event }) => event.type)
      .filter((type) => type.startsWith('pull_request.checks'));
  const pass = (reader: PullRequestCheckReader, signal = new AbortController().signal) =>
    recordChecks(
      { log, reader, clock: () => now, failed: (what, error) => failures.push({ what, error }) },
      signal,
    );

  it('records nothing but since when while a check runs, and says it waits for them', async () => {
    onTap();
    const { reader } = fakeReader({ [head]: [passed('build'), running('test')] });
    await pass(reader);
    now = new Date('2026-10-26T10:00:00.000Z');
    await pass(reader);
    assert.deepStrictEqual(batch().pullRequestChecks, {
      [pullRequest]: { kind: 'pending', head, since: first.toISOString() },
    });
    assert.deepStrictEqual(types(), ['pull_request.checks_pending']);
    assert.deepStrictEqual(checkLines(log.state(), batch()), [
      `- <${pullRequest}> waits for its checks on \`aaaaaaaa\` since 2026-10-26 09:00 UTC`,
    ]);
    assert.deepStrictEqual(failures, []);
  });

  it('records finished checks once, each with its name, conclusion and link', async () => {
    onTap();
    const checks = [
      passed('build', 'https://github.com/acme/web/actions/runs/1/job/1'),
      { name: 'ci/coverage', kind: 'status', conclusion: 'neutral' } as const,
      failing('docs', 'skipped'),
    ];
    const { reader, calls } = fakeReader({ [head]: [running('build')] });
    await pass(reader);
    const finished = fakeReader({ [head]: checks });
    await pass(finished.reader);
    await pass(finished.reader);
    // The pass itself skips what did not change: nothing is refused and reported.
    assert.deepStrictEqual(failures, []);
    assert.deepStrictEqual(batch().pullRequestChecks, {
      [pullRequest]: { kind: 'finished', head, checks },
    });
    assert.deepStrictEqual(types(), [
      'pull_request.checks_pending',
      'pull_request.checks_finished',
    ]);
    // A head recorded finished is read again each pass, and what did not change records nothing.
    assert.deepStrictEqual(calls, [`head ${pullRequest}`, `checks ${pullRequest} a`]);
    assert.deepStrictEqual(finished.calls, [
      `head ${pullRequest}`,
      `checks ${pullRequest} a`,
      `head ${pullRequest}`,
      `checks ${pullRequest} a`,
    ]);
    assert.deepStrictEqual(checkLines(log.state(), batch()), [
      `- <${pullRequest}> passed its checks on \`aaaaaaaa\``,
    ]);
  });

  it('records checks that finished before any pass saw them run, without a pending record', async () => {
    onTap();
    await pass(fakeReader({ [head]: [passed('build')] }).reader);
    assert.deepStrictEqual(types(), ['pull_request.checks_finished']);
  });

  it('counts failed, cancelled, timed-out, action-required, stale, startup-failed, errored and unknown as failed', () => {
    const failed: CheckConclusion[] = [
      'failure',
      'cancelled',
      'timed_out',
      'action_required',
      'stale',
      'startup_failure',
      'error',
      'unknown',
    ];
    for (const conclusion of failed) assert.equal(checkPassed(conclusion), false, conclusion);
    for (const conclusion of ['success', 'neutral', 'skipped'] as const) {
      assert.equal(checkPassed(conclusion), true, conclusion);
    }
  });

  for (const conclusion of ['failure', 'cancelled', 'timed_out', 'action_required'] as const) {
    it(`says a ${conclusion} check failed, with its link`, async () => {
      onTap();
      const url = 'https://github.com/acme/web/actions/runs/1/job/9';
      await pass(
        fakeReader({ [head]: [passed('build'), failing('test', conclusion, url)] }).reader,
      );
      assert.deepStrictEqual(checkLines(log.state(), batch()), [
        `- <${pullRequest}> failed its checks on \`aaaaaaaa\`: test (${conclusion}) <${url}>`,
      ]);
    });
  }

  it('says a failing commit status failed, and how many more failed', async () => {
    onTap();
    const checks: ReadCheck[] = [
      { name: 'ci/coverage', kind: 'status', conclusion: 'error' },
      {
        name: 'ci/<b>lint</b>',
        kind: 'status',
        conclusion: 'failure',
        url: 'https://ci.example/1',
      },
      failing('test', 'failure'),
    ];
    await pass(fakeReader({ [head]: checks }).reader);
    // The first failing check with a link is named; a name is escaped, as every text from GitHub.
    assert.deepStrictEqual(checkLines(log.state(), batch()), [
      `- <${pullRequest}> failed its checks on \`aaaaaaaa\`: ci/&lt;b&gt;lint&lt;/b&gt; (failure) <https://ci.example/1>, and 2 more`,
    ]);
  });

  it('records a head with no checks as such, but only on a pass after the one that saw none', async () => {
    onTap();
    const { reader } = fakeReader({ [head]: [] });
    await pass(reader);
    assert.deepStrictEqual(types(), ['pull_request.checks_pending']);
    assert.deepStrictEqual(checkLines(log.state(), batch()), [
      `- <${pullRequest}> waits for its checks on \`aaaaaaaa\` since 2026-10-26 09:00 UTC`,
    ]);
    await pass(reader);
    await pass(reader);
    assert.deepStrictEqual(types(), [
      'pull_request.checks_pending',
      'pull_request.checks_finished',
    ]);
    assert.deepStrictEqual(failures, []);
    assert.deepStrictEqual(batch().pullRequestChecks?.[pullRequest], {
      kind: 'finished',
      head,
      checks: [],
    });
    assert.deepStrictEqual(checkLines(log.state(), batch()), [
      `- <${pullRequest}> has no checks on \`aaaaaaaa\``,
    ]);
  });

  for (const [what, checks] of [
    ['no checks', []],
    ['a running check', [running('build')]],
  ] as const) {
    it(`waits again for a head that moved while the one before it waited, with ${what} on it`, async () => {
      onTap();
      const { reader, state } = fakeReader({ [head]: [running('build')], [moved]: checks });
      await pass(reader);
      state.head = moved;
      now = new Date('2026-10-26T11:00:00.000Z');
      await pass(reader);
      // The pending record of the head before never counts for this one.
      assert.deepStrictEqual(batch().pullRequestChecks?.[pullRequest], {
        kind: 'pending',
        head: moved,
        since: '2026-10-26T11:00:00.000Z',
      });
      assert.deepStrictEqual(types(), [
        'pull_request.checks_pending',
        'pull_request.checks_pending',
      ]);
    });
  }

  it('names the first failing check when none has a link, and counts the rest', async () => {
    onTap();
    const checks: ReadCheck[] = [
      passed('build'),
      failing('test', 'failure'),
      { name: 'ci/coverage', kind: 'status', conclusion: 'error' },
    ];
    await pass(fakeReader({ [head]: checks }).reader);
    assert.deepStrictEqual(checkLines(log.state(), batch()), [
      `- <${pullRequest}> failed its checks on \`aaaaaaaa\`: test (failure), and 1 more`,
    ]);
  });

  it('shows no checks line once the pull request ended', async () => {
    onTap();
    await pass(fakeReader({ [head]: [running('build')] }).reader);
    accept({
      kind: 'record',
      event: eventBuilders['pull_request.ended']({
        batchId: 'web-7',
        pullRequest,
        state: 'merged',
      }),
    });
    assert.deepStrictEqual(checkLines(log.state(), batch()), []);
  });

  it('reads a head that moved from the start, and an old record never counts for it', async () => {
    onTap();
    const { reader, state } = fakeReader({
      [head]: [passed('build')],
      [moved]: [running('build')],
    });
    await pass(reader);
    state.head = moved;
    now = new Date('2026-10-26T11:00:00.000Z');
    await pass(reader);
    assert.deepStrictEqual(batch().pullRequestChecks?.[pullRequest], {
      kind: 'pending',
      head: moved,
      since: '2026-10-26T11:00:00.000Z',
    });
    assert.deepStrictEqual(checkLines(log.state(), batch()), [
      `- <${pullRequest}> waits for its checks on \`ffffffff\` since 2026-10-26 11:00 UTC`,
    ]);
    // Back on the first head: read again, since the latest record names another.
    state.head = head;
    await pass(reader);
    assert.deepStrictEqual(batch().pullRequestChecks?.[pullRequest]?.head, head);
    assert.deepStrictEqual(types(), [
      'pull_request.checks_finished',
      'pull_request.checks_pending',
      'pull_request.checks_finished',
    ]);
  });

  it('reads no pull request that ended, nor one whose branch someone else pushed to', async () => {
    onTap('web-7');
    onTap('web-8', 8);
    accept({
      kind: 'record',
      event: eventBuilders['pull_request.ended']({
        batchId: 'web-7',
        pullRequest,
        state: 'closed',
      }),
    });
    accept({
      kind: 'record',
      event: eventBuilders['pull_request.base_checked']({
        batchId: 'web-8',
        pullRequest,
        branch: 'main',
        tip: 'c'.repeat(40),
        branchMoved: moved,
      }),
    });
    const { reader, calls } = fakeReader({ [head]: [passed('build')] });
    await pass(reader);
    assert.deepStrictEqual(calls, []);
    assert.deepStrictEqual(types(), []);
  });

  it('reads no pull request that ended while hand pushes are followed', async () => {
    onTap();
    accept({
      kind: 'record',
      event: eventBuilders['pull_request.ended']({
        batchId: 'web-7',
        pullRequest,
        state: 'merged',
      }),
    });
    const { reader, calls } = fakeReader({ [head]: [passed('build')] });
    await recordChecks(
      {
        log,
        reader,
        clock: () => now,
        failed: (what, error) => failures.push({ what, error }),
        followsHandPushes: true,
      },
      new AbortController().signal,
    );
    assert.deepStrictEqual(calls, []);
    assert.deepStrictEqual(types(), []);
  });

  it('reports a read that fails, records nothing, and tries again next pass', async () => {
    onTap();
    const { reader, state } = fakeReader({ [head]: new Error('GitHub answered 502') });
    await pass(reader);
    state.head = new Error('no network');
    await pass(reader);
    assert.deepStrictEqual(
      failures.map(({ what, error }) => [what, (error as Error).message]),
      [
        [`reading the checks of ${pullRequest}`, 'GitHub answered 502'],
        [`reading the checks of ${pullRequest}`, 'no network'],
      ],
    );
    assert.deepStrictEqual(types(), []);
    state.head = head;
    await pass(fakeReader({ [head]: [passed('build')] }).reader);
    assert.deepStrictEqual(types(), ['pull_request.checks_finished']);
  });

  it('records nothing once its pass is given up', async () => {
    onTap();
    const stop = new AbortController();
    const reader: PullRequestCheckReader = {
      head: async () => head,
      checks: async () => {
        stop.abort();
        return [passed('build')];
      },
      log: async () => ({ excerpt: 'never read' }),
    };
    await pass(reader, stop.signal);
    assert.deepStrictEqual(types(), []);
  });

  it(`keeps the first ${MAX_HEAD_CHECKS} checks, failed first, and counts the rest`, async () => {
    onTap();
    const checks = [
      ...Array.from({ length: MAX_HEAD_CHECKS + 5 }, (_, n) => passed(`job ${n}`)),
      failing('late', 'failure'),
    ];
    await pass(fakeReader({ [head]: checks }).reader);
    const record = batch().pullRequestChecks?.[pullRequest];
    assert.equal(record?.kind, 'finished');
    assert.equal(record.checks.length, MAX_HEAD_CHECKS);
    assert.equal(record.checks[0]?.name, 'late');
    assert.equal(record.checks[1]?.name, 'job 0');
    assert.equal(record.more, 6);
  });

  it('counts the failed checks a record left out when every check it kept failed', async () => {
    onTap();
    const checks = [
      ...Array.from({ length: MAX_HEAD_CHECKS + 20 }, (_, n) => failing(`job ${n}`, 'failure')),
      ...Array.from({ length: 10 }, (_, n) => passed(`ok ${n}`)),
    ];
    await pass(fakeReader({ [head]: checks }).reader);
    // 120 failed, but the record keeps 100 and counts 30 left out, failed or not: at least 99 more.
    assert.deepStrictEqual(checkLines(log.state(), batch()), [
      `- <${pullRequest}> failed its checks on \`aaaaaaaa\`: job 0 (failure), and at least 99 more`,
    ]);
  });

  it(`records exactly ${MAX_HEAD_CHECKS} checks with no count of more, and one more again`, async () => {
    onTap();
    const checks = Array.from({ length: MAX_HEAD_CHECKS }, (_, n) => passed(`job ${n}`));
    await pass(fakeReader({ [head]: checks }).reader);
    const record = batch().pullRequestChecks?.[pullRequest];
    assert.equal(record?.kind, 'finished');
    assert.equal(record.more, undefined);
    // Only the count of the rest differs: still a change of what GitHub says.
    await pass(fakeReader({ [head]: [...checks, passed('one more')] }).reader);
    const again = batch().pullRequestChecks?.[pullRequest];
    assert.equal(again?.kind, 'finished');
    assert.equal(again.more, 1);
    assert.deepStrictEqual(types(), [
      'pull_request.checks_finished',
      'pull_request.checks_finished',
    ]);
    assert.deepStrictEqual(failures, []);
  });

  it('refuses a record of a head that says what its latest record says', () => {
    onTap();
    const finished = eventBuilders['pull_request.checks_finished']({
      batchId: 'web-7',
      pullRequest,
      head,
      checks: [],
    });
    const pending = eventBuilders['pull_request.checks_pending']({
      batchId: 'web-7',
      pullRequest,
      head,
      since: first.toISOString(),
    });
    accept({ kind: 'record', event: pending });
    assert.equal(log.issue({ kind: 'record', event: pending }, now).kind, 'refused');
    accept({ kind: 'record', event: finished });
    assert.equal(log.issue({ kind: 'record', event: finished }, now).kind, 'refused');
    // The same checks in another order say the same.
    const two = [passed('b'), passed('a')].map((check) => ({
      ...check,
      conclusion: 'success' as const,
    }));
    accept({ kind: 'record', event: { ...finished, checks: two } });
    assert.equal(
      log.issue({ kind: 'record', event: { ...finished, checks: [...two].reverse() } }, now).kind,
      'refused',
    );
    // A check that came late, and a re-run that passed, are each recorded on the same head.
    accept({ kind: 'record', event: pending });
    accept({ kind: 'record', event: finished });
    // Nor a record of a pull request the batch did not open.
    const stranger = {
      ...finished,
      head: moved,
      pullRequest: 'https://github.com/acme/web/pull/99',
    };
    assert.equal(log.issue({ kind: 'record', event: stranger }, now).kind, 'refused');
  });

  it('records a re-run on the same head that passed after its checks failed', async () => {
    onTap();
    const url = 'https://github.com/acme/web/actions/runs/1/job/9';
    await pass(fakeReader({ [head]: [failing('test', 'failure', url)] }).reader);
    await pass(fakeReader({ [head]: [passed('test', url)] }).reader);
    assert.deepStrictEqual(types(), [
      'pull_request.checks_finished',
      'pull_request.checks_finished',
    ]);
    assert.deepStrictEqual(checkLines(log.state(), batch()), [
      `- <${pullRequest}> passed its checks on \`aaaaaaaa\``,
    ]);
  });

  it("keeps each failed Actions job's log on its check, and reads none of anything else", async () => {
    onTap();
    const { reader, calls } = fakeReader(
      {
        [head]: [
          { ...passed('build'), job: 1 },
          failedJob('test', 9),
          { name: 'deploy', kind: 'status', conclusion: 'error' },
          failing('lint', 'failure'),
        ],
      },
      { 9: { excerpt: 'not ok 1 - adds' } },
    );
    await pass(reader);
    assert.deepStrictEqual(failures, []);
    assert.deepStrictEqual(batch().pullRequestChecks?.[pullRequest], {
      kind: 'finished',
      head,
      checks: [
        {
          name: 'test',
          kind: 'check_run',
          conclusion: 'failure',
          url: 'https://github.com/acme/web/actions/runs/1/job/9',
          log: { excerpt: 'not ok 1 - adds' },
        },
        { name: 'deploy', kind: 'status', conclusion: 'error' },
        { name: 'lint', kind: 'check_run', conclusion: 'failure' },
        { name: 'build', kind: 'check_run', conclusion: 'success' },
      ],
    });
    assert.deepStrictEqual(
      calls.filter((call) => call.startsWith('log')),
      [`log ${pullRequest} 9`],
    );
  });

  it('reads no job log of a head someone else pushed, which it still follows, and records the failed check without one', async () => {
    onTap();
    const found = baseChecked('web-7', head, baseTip, { branchMoved: moved }, pullRequest);
    assert.ok(found.type === 'pull_request.base_checked');
    accept({ kind: 'record', event: found });
    const { reader, state, calls } = fakeReader(
      { [moved]: [failedJob('test', 9)] },
      { 9: { excerpt: 'not ok 1 - adds' } },
    );
    state.head = moved;
    await recordChecks(
      {
        log,
        reader,
        followsHandPushes: true,
        clock: () => now,
        failed: (what, error) => failures.push({ what, error }),
      },
      new AbortController().signal,
    );
    assert.deepStrictEqual(batch().pullRequestChecks?.[pullRequest], {
      kind: 'finished',
      head: moved,
      checks: [
        {
          name: 'test',
          kind: 'check_run',
          conclusion: 'failure',
          url: 'https://github.com/acme/web/actions/runs/1/job/9',
        },
      ],
    });
    assert.deepStrictEqual(calls, [`head ${pullRequest}`, `checks ${pullRequest} f`]);
    assert.deepStrictEqual(failures, []);
  });

  it('reads no log again on a pass whose record did not change', async () => {
    onTap();
    const { reader, calls } = fakeReader(
      { [head]: [failedJob('test', 9)] },
      { 9: { excerpt: 'not ok 1 - adds' } },
    );
    await pass(reader);
    await pass(reader);
    assert.deepStrictEqual(types(), ['pull_request.checks_finished']);
    assert.equal(calls.filter((call) => call.startsWith('log')).length, 1);
  });

  it('records a re-run that turned the job green without a log, and reads none', async () => {
    onTap();
    await pass(
      fakeReader({ [head]: [failedJob('test', 9)] }, { 9: { excerpt: 'not ok 1' } }).reader,
    );
    const green = fakeReader({ [head]: [{ ...passed('test'), job: 9 }] });
    await pass(green.reader);
    assert.deepStrictEqual(batch().pullRequestChecks?.[pullRequest], {
      kind: 'finished',
      head,
      checks: [{ name: 'test', kind: 'check_run', conclusion: 'success' }],
    });
    assert.deepStrictEqual(
      green.calls.filter((call) => call.startsWith('log')),
      [],
    );
  });

  it(`reads the logs of the first ${MOST_FAILED_CHECKS} failed jobs only`, async () => {
    onTap();
    const jobs = Array.from({ length: MOST_FAILED_CHECKS + 2 }, (_, n) => failedJob(`t${n}`, n));
    const logs = Object.fromEntries(jobs.map((_, n) => [n, { excerpt: `log ${n}` }]));
    const { reader, calls } = fakeReader({ [head]: jobs }, logs);
    await pass(reader);
    const record = batch().pullRequestChecks?.[pullRequest];
    assert.equal(record?.kind, 'finished');
    assert.deepStrictEqual(
      record.checks.map(({ log }) => log),
      [
        ...jobs.slice(0, MOST_FAILED_CHECKS).map((_, n) => ({ excerpt: `log ${n}` })),
        undefined,
        undefined,
      ],
    );
    assert.equal(calls.filter((call) => call.startsWith('log')).length, MOST_FAILED_CHECKS);
  });

  it('reports a log read to try again, records nothing, and reads it again next pass', async () => {
    onTap();
    const limited = new Error("GitHub's rate limit holds requests until 2026-10-26T09:10:00.000Z");
    const checks = { [head]: [failedJob('test', 9)] };
    await pass(fakeReader(checks, { 9: limited }).reader);
    assert.deepStrictEqual(
      failures.map(({ what, error }) => [what, (error as Error).message]),
      [[`reading the job logs of ${pullRequest}`, limited.message]],
    );
    assert.deepStrictEqual(types(), []);
    const again = fakeReader(checks, { 9: { excerpt: 'not ok 1 - adds' } });
    await pass(again.reader);
    assert.deepStrictEqual(batch().pullRequestChecks?.[pullRequest], {
      kind: 'finished',
      head,
      checks: [
        {
          name: 'test',
          kind: 'check_run',
          conclusion: 'failure',
          url: 'https://github.com/acme/web/actions/runs/1/job/9',
          log: { excerpt: 'not ok 1 - adds' },
        },
      ],
    });
  });

  it('reads the logs of a record for at most a minute, and records the rest as not read', async () => {
    onTap();
    const jobs = [failedJob('a', 1), failedJob('b', 2), failedJob('c', 3), failedJob('d', 4)];
    const read: number[] = [];
    const reader: PullRequestCheckReader = {
      head: async () => head,
      checks: async () => jobs,
      log: async (_url, job) => {
        read.push(job);
        // Each read takes 40 s of the pass.
        now = new Date(now.getTime() + 40_000);
        return { excerpt: `log ${job}` };
      },
    };
    await pass(reader);
    assert.deepStrictEqual(read, [1, 2]);
    const record = batch().pullRequestChecks?.[pullRequest];
    assert.equal(record?.kind, 'finished');
    const logs = record.checks.map(({ log }) => log);
    assert.deepStrictEqual(logs.slice(0, 2), [{ excerpt: 'log 1' }, { excerpt: 'log 2' }]);
    for (const log of logs.slice(2)) {
      assert.ok(log !== undefined && 'unread' in log, JSON.stringify(log));
      assert.match(log.unread, /not read within/);
      assert.ok(log.unread.length <= MAX_LOG_UNREAD_LENGTH);
    }
    // Recorded, so the next pass reads no log of it again.
    await pass(reader);
    assert.deepStrictEqual(read, [1, 2]);
  });

  it("shares the minute among a pass's records, and a record that would start late waits for the next pass", async () => {
    onTap('web-7');
    onTap('web-8', 8);
    const read: number[] = [];
    const reader: PullRequestCheckReader = {
      head: async () => head,
      checks: async () => [failedJob('a', 1), failedJob('b', 2)],
      log: async (_url, job) => {
        read.push(job);
        now = new Date(now.getTime() + 40_000);
        return { excerpt: `log ${job}` };
      },
    };
    await pass(reader);
    // web-7 used the pass's minute; web-8 has no record yet, and no read of its own.
    assert.deepStrictEqual(read, [1, 2]);
    assert.equal(batch('web-8').pullRequestChecks, undefined);
    const logsOf = (batchId: string) => {
      const record = batch(batchId).pullRequestChecks?.[pullRequest];
      assert.equal(record?.kind, 'finished');
      return record.checks.map(({ log }) => log);
    };
    assert.deepStrictEqual(logsOf('web-7'), [{ excerpt: 'log 1' }, { excerpt: 'log 2' }]);
    // The next pass has a minute of its own: web-7 is unchanged, web-8 reads its logs.
    await pass(reader);
    assert.deepStrictEqual(read, [1, 2, 1, 2]);
    assert.deepStrictEqual(logsOf('web-8'), [{ excerpt: 'log 1' }, { excerpt: 'log 2' }]);
    assert.deepStrictEqual(failures, []);
  });

  it('starts no read once the minute is up to the millisecond', async () => {
    onTap();
    const jobs = [failedJob('a', 1), failedJob('b', 2), failedJob('c', 3)];
    const read: number[] = [];
    const reader: PullRequestCheckReader = {
      head: async () => head,
      checks: async () => jobs,
      log: async (_url, job) => {
        read.push(job);
        now = new Date(now.getTime() + 30_000);
        return { excerpt: `log ${job}` };
      },
    };
    await pass(reader);
    assert.deepStrictEqual(read, [1, 2]);
  });

  it('goes on to the next pull request after a log read to try again', async () => {
    onTap('web-7');
    onTap('web-8', 8);
    let reads = 0;
    const reader: PullRequestCheckReader = {
      head: async () => head,
      checks: async () => [failedJob('test', 9)],
      log: async () => {
        reads++;
        if (reads === 1) throw new Error("GitHub's rate limit holds requests");
        return { excerpt: 'not ok 1 - adds' };
      },
    };
    await pass(reader);
    assert.equal(failures.length, 1);
    assert.equal(batch('web-7').pullRequestChecks, undefined);
    assert.equal(batch('web-8').pullRequestChecks?.[pullRequest]?.kind, 'finished');
  });

  it('records nothing once its pass is given up while it reads a log', async () => {
    onTap();
    const stop = new AbortController();
    const reader: PullRequestCheckReader = {
      head: async () => head,
      checks: async () => [failedJob('test', 9)],
      log: async () => {
        stop.abort();
        throw new Error('stopped');
      },
    };
    await pass(reader, stop.signal);
    assert.deepStrictEqual(types(), []);
    assert.deepStrictEqual(failures, []);
  });

  it('waits again for a check that registers on a head after its checks finished', async () => {
    onTap();
    await pass(fakeReader({ [head]: [passed('build')] }).reader);
    now = new Date('2026-10-26T09:01:00.000Z');
    await pass(fakeReader({ [head]: [passed('build'), running('test')] }).reader);
    assert.deepStrictEqual(batch().pullRequestChecks?.[pullRequest], {
      kind: 'pending',
      head,
      since: '2026-10-26T09:01:00.000Z',
    });
    assert.deepStrictEqual(checkLines(log.state(), batch()), [
      `- <${pullRequest}> waits for its checks on \`aaaaaaaa\` since 2026-10-26 09:01 UTC`,
    ]);
    await pass(fakeReader({ [head]: [passed('build'), failing('test', 'failure')] }).reader);
    assert.deepStrictEqual(types(), [
      'pull_request.checks_finished',
      'pull_request.checks_pending',
      'pull_request.checks_finished',
    ]);
    assert.deepStrictEqual(checkLines(log.state(), batch()), [
      `- <${pullRequest}> failed its checks on \`aaaaaaaa\`: test (failure)`,
    ]);
  });

  it('shows no checks line once someone else pushed to the branch, since they are read no more', async () => {
    onTap();
    await pass(fakeReader({ [head]: [running('build')] }).reader);
    accept({
      kind: 'record',
      event: eventBuilders['pull_request.base_checked']({
        batchId: 'web-7',
        pullRequest,
        branch: 'main',
        tip: 'c'.repeat(40),
        branchMoved: moved,
      }),
    });
    assert.deepStrictEqual(checkLines(log.state(), batch()), []);
  });

  it('shows its line in the status comment and its events in replay', async () => {
    onTap();
    await pass(fakeReader({ [head]: [running('build')] }).reader);
    const text = renderStatus(batch(), undefined, { open: openOf(log.state(), batch()) });
    assert.match(
      text,
      // On its one line.
      /\*\*Pull requests\*\*\n- <https:\/\/github\.com\/acme\/web\/pull\/12> waits for its checks on `aaaaaaaa` since 2026-10-26 09:00 UTC$/,
    );
    assert.match(formatReplay(batch(), store.eventsAfter(0)), /pull_request\.checks_pending/);
  });

  describe('a pull request a guest tasting was of, claimed by a batch on tap (#2113)', () => {
    /** Appends what the guest tastings of earlier passes left in the log. */
    const seed = (events: readonly Event[]): void =>
      store.withTransaction((tx) => {
        for (const event of events) tx.append(event);
      });
    /** The tasting of `acme/web#<issue>` at `head`; the URL of #12 is `pullRequest`. */
    const round = (batchId = 'web-12', issue = 12) => ({ batchId, head, issue });

    it('records the checks on the head of a claimed pull request once its brief was answered post', async () => {
      seed(answeredPost(round()));
      const { reader, calls } = fakeReader({ [head]: [passed('build')] });
      await pass(reader);
      assert.deepStrictEqual(calls, [`head ${pullRequest}`, `checks ${pullRequest} a`]);
      assert.deepStrictEqual(batch('web-12').pullRequestChecks, {
        [pullRequest]: { kind: 'finished', head, checks: [passed('build')] },
      });
      assert.deepStrictEqual(failures, []);
    });

    it('reads the head a claimed pull request has now, not the one its batch was approved at', async () => {
      seed(posted(round()));
      const { reader, state } = fakeReader({ [moved]: [running('build')] });
      state.head = moved;
      await pass(reader);
      assert.deepStrictEqual(batch('web-12').pullRequestChecks, {
        [pullRequest]: { kind: 'pending', head: moved, since: first.toISOString() },
      });
      assert.deepStrictEqual(failures, []);
    });

    it('reads no job log of a claimed pull request, whose workflow its author wrote, and records the failed check without one', async () => {
      seed(posted(round()));
      const { reader, calls } = fakeReader(
        { [head]: [failedJob('test', 9)] },
        { 9: { excerpt: 'not ok 1 - adds' } },
      );
      await pass(reader);
      assert.deepStrictEqual(batch('web-12').pullRequestChecks?.[pullRequest], {
        kind: 'finished',
        head,
        checks: [
          {
            name: 'test',
            kind: 'check_run',
            conclusion: 'failure',
            url: 'https://github.com/acme/web/actions/runs/1/job/9',
          },
        ],
      });
      assert.deepStrictEqual(calls, [`head ${pullRequest}`, `checks ${pullRequest} a`]);
      assert.deepStrictEqual(failures, []);
    });

    it('reads only the open pull request of its own of a batch that also claimed one', async () => {
      onTap('web-7', 7, claimOrigin(head));
      assert.deepStrictEqual(claimedPullRequestsOf(batch()), [
        'https://github.com/acme/web/pull/7',
      ]);
      const { reader, calls } = fakeReader({ [head]: [passed('build')] });
      await pass(reader);
      assert.deepStrictEqual(calls, [`head ${pullRequest}`, `checks ${pullRequest} a`]);
      assert.deepStrictEqual(batch().pullRequestChecks, {
        [pullRequest]: { kind: 'finished', head, checks: [passed('build')] },
      });
      assert.deepStrictEqual(failures, []);
    });

    it('reads each claimed pull request once a pass however many rounds of it are on tap, and records it for the latest of them', async () => {
      const other = 'https://github.com/acme/web/pull/13';
      seed([
        ...posted(round()),
        ...posted(round('web-13', 13)),
        ...posted({ batchId: 'web-12-2', head: moved, issue: 12 }),
      ]);
      // The live head is the one the earlier round of #12 was approved at, not the latest one's.
      const { reader, calls } = fakeReader({ [head]: [passed('build')] });
      await pass(reader);
      assert.deepStrictEqual([...calls].sort(), [
        `checks ${pullRequest} a`,
        `checks ${other} a`,
        `head ${pullRequest}`,
        `head ${other}`,
      ]);
      const finished = { kind: 'finished', head, checks: [passed('build')] };
      assert.deepStrictEqual(batch('web-12-2').pullRequestChecks, { [pullRequest]: finished });
      assert.deepStrictEqual(batch('web-13').pullRequestChecks, { [other]: finished });
      assert.equal(batch('web-12').pullRequestChecks, undefined);
      assert.deepStrictEqual(failures, []);
    });

    it('records the checks of a claimed pull request for its latest round on tap while a newer round is tasting', async () => {
      seed([...posted(round()), ...tasting({ batchId: 'web-12-2', head: moved, issue: 12 })]);
      const { reader, state } = fakeReader({ [moved]: [passed('build')] });
      state.head = moved;
      await pass(reader);
      assert.deepStrictEqual(batch('web-12').pullRequestChecks, {
        [pullRequest]: { kind: 'finished', head: moved, checks: [passed('build')] },
      });
      assert.equal(batch('web-12-2').pullRequestChecks, undefined);
      assert.deepStrictEqual(failures, []);
    });

    it('reports a claimed pull request whose head it cannot read, and goes on to the next', async () => {
      const claimed = 'https://github.com/acme/web/pull/13';
      seed(posted(round('web-13', 13)));
      onTap();
      const { reader } = fakeReader({ [head]: [passed('build')] });
      await pass({
        ...reader,
        head: async (url) => {
          if (url === claimed) throw new Error('GitHub answered 502');
          return head;
        },
      });
      assert.deepStrictEqual(
        failures.map(({ what, error }) => [what, (error as Error).message]),
        [[`reading the checks of ${claimed}`, 'GitHub answered 502']],
      );
      assert.equal(batch('web-13').pullRequestChecks, undefined);
      assert.equal(batch('web-7').pullRequestChecks?.[pullRequest]?.kind, 'finished');
    });

    it('regression: reads no claimed pull request that ended', async () => {
      seed(posted(round()));
      accept({
        kind: 'record',
        event: eventBuilders['pull_request.ended']({
          batchId: 'web-12',
          pullRequest,
          state: 'closed',
        }),
      });
      const { reader, calls } = fakeReader({ [head]: [passed('build')] });
      await pass(reader);
      assert.deepStrictEqual(calls, []);
      assert.deepStrictEqual(types(), []);
    });

    it("reads a claimed pull request no more once the intake's own pass was told it merged", async () => {
      seed(posted(round()));
      const { reader, calls } = fakeReader({ [head]: [passed('build')] });
      let answer: PullRequestState = 'open';
      const notices: IntakeNotice[] = [];
      const intake = createIntake({
        log,
        tracker: {
          issues: async () => [],
          pullRequest: async () => answer,
          labelsAdded: addedByAuthor(() => []),
          blockers: blockersNotRead,
        },
        claims: fakeGitHub().host,
        claimant: { brewery: 'alice/brewery', login: 'alice' },
        authors: ['alice'],
        repositories: [],
        capacity: 5,
        clock: () => now,
        report: (notice) => notices.push(notice),
        checks: reader,
      });
      await intake.poll();
      assert.deepStrictEqual(calls, [`head ${pullRequest}`, `checks ${pullRequest} a`]);
      answer = 'merged';
      // The pass that learns of the merge may still read it: only the passes after it may not.
      await intake.poll();
      calls.length = 0;
      await intake.poll();
      assert.deepStrictEqual(calls, []);
      assert.deepStrictEqual(notices, []);
    });

    it('regression: reads no claimed pull request of a batch that is tasting, waits at its brief or was answered stop', async () => {
      seed([
        ...tasting(round()),
        ...stopped(round('web-13', 13)),
        ...answeredStop(round('web-14', 14)),
      ]);
      assert.deepStrictEqual(
        ['web-12', 'web-13', 'web-14'].map((batchId) => batch(batchId).lane.kind),
        ['brewing', 'stuck', 'cancelled'],
      );
      const { reader, calls } = fakeReader({ [head]: [passed('build')] });
      await pass(reader);
      assert.deepStrictEqual(calls, []);
      assert.deepStrictEqual(types(), []);
    });

    it('records a failed check of a claimed pull request, and keeps it out of what a batch does with a pull request of its own', async () => {
      seed(posted(round()));
      await pass(fakeReader({ [head]: [failing('test', 'failure')] }).reader);
      assert.deepStrictEqual(batch('web-12').pullRequestChecks?.[pullRequest], {
        kind: 'finished',
        head,
        checks: [failing('test', 'failure')],
      });
      assert.equal(batch('web-12').lane.kind, 'on_tap');
      assert.equal(openOf(log.state(), batch('web-12')), undefined);
      assert.equal(pullRequestProblem(log.state(), batch('web-12')), undefined);
    });
  });
});
