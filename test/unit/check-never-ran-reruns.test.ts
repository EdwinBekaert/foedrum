// A head rerun more than once: each rerun of it has its own effect, so a second is asked of the
// code host, and a rerun for checks that never ran the tests leaves the judged rerun's mark, so a
// judged check still runs again once. The command log is the real one on a store in memory, a
// fake host stands for GitHub.

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { checksRerunEffects } from '../../src/engine/checks-rerun.ts';
import type { CommandLog } from '../../src/engine/command-log.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import { noRerunWhy } from '../../src/engine/pull-request-fix.ts';
import {
  type Event,
  type HeadCheck,
  LOG_EMPTY,
  LOG_NOT_KEPT,
  MOST_FAILED_CHECKS,
} from '../../src/schemas/events.ts';
import { answeredRound, checksRoute, doneWith } from '../helpers/answered-round.ts';
import { eventBuilders } from '../helpers/events.ts';
import { judgedLog, judgedNow, recorded, tickOf } from '../helpers/judged-checks-log.ts';
import {
  checksFinished,
  checksPending,
  failedCheck,
  firstHead,
  fixPullRequest,
  openedOnTap,
  passedCheck,
} from '../helpers/open-pull-request.ts';

const cancelledTest: HeadCheck = { ...failedCheck, conclusion: 'cancelled' };
const cancelledBuild: HeadCheck = {
  name: 'ci / build',
  kind: 'check_run',
  conclusion: 'cancelled',
  url: 'https://github.com/acme/api/actions/runs/3/job/4',
};
const rerun = { batchId: 'b1', pullRequest: fixPullRequest, head: firstHead };
const keyOf = (effect: string) => effectKey.encode({ batchId: 'b1', effect });

describe('the effect of a head rerun more than once (#1373, ADR 0530)', () => {
  it('is due for the second rerun of the head, though the ledger holds the first', async () => {
    const reruns: { repo: string; run: number }[] = [];
    const effects = checksRerunEffects({
      host: {
        rerunFailedJobs: async (repo, run) => {
          reruns.push({ repo, run });
        },
      },
    });
    const first = keyOf(`rerun.${firstHead}`);
    const second = keyOf(`rerun.${firstHead}.2`);
    const log: Event[] = [
      ...openedOnTap(),
      checksFinished('b1', firstHead, [cancelledTest, passedCheck]),
      eventBuilders['pull_request.checks_rerun']({ ...rerun, never: [cancelledTest.name] }),
      eventBuilders['effect.applied']({ key: first, result: [1] }),
      checksPending('b1', firstHead),
      checksFinished('b1', firstHead, [{ ...failedCheck, conclusion: 'success' }, cancelledBuild]),
      eventBuilders['pull_request.checks_rerun']({ ...rerun, never: [cancelledBuild.name] }),
    ];
    assert.deepStrictEqual(
      effects.due(fold(log), 'b1').map((key) => effectKey.encode(key)),
      [second],
    );
    await effects.target.apply(second);
    assert.deepStrictEqual(reruns, [{ repo: 'acme/api', run: 3 }]);
  });
});

describe('a cancelled job by its log (#1373, ADR 0530)', () => {
  const stores: EventStore[] = [];
  afterEach(() => {
    for (const store of stores.splice(0)) store.close();
  });

  const commandOn = (check: HeadCheck): ReturnType<typeof tickOf>[number] | undefined => {
    const opened = judgedLog([...openedOnTap(), checksFinished('b1', firstHead, [check])]);
    stores.push(opened.store);
    const commands = tickOf(opened.log);
    assert.equal(commands.length, 1, JSON.stringify(commands));
    return commands[0];
  };
  const excerpt = { excerpt: '##[group]Run npm test\n##[error]The operation was canceled.' };

  it('sends the batch back for a round when its log has an excerpt, as a time limit ends the job', () => {
    assert.equal(commandOn({ ...cancelledTest, log: excerpt })?.kind, 'fix_pull_request');
  });

  for (const unread of [LOG_NOT_KEPT, LOG_EMPTY]) {
    it(`reruns a cancelled job whose log is unread because ${unread}, as it never started`, () => {
      assert.equal(commandOn({ ...cancelledTest, log: { unread } })?.kind, 'rerun_checks');
    });
  }

  for (const unread of [
    "gh's login may not read it (403)",
    'it has expired (410)',
    'GitHub answered 500',
    'spawn gh ENOENT',
    'it was not read within the minute a pass gives job logs',
  ]) {
    it(`sends the batch back for a round when a cancelled job's log is unread because ${unread}, as it may have run its tests`, () => {
      assert.equal(commandOn({ ...cancelledTest, log: { unread } })?.kind, 'fix_pull_request');
    });
  }

  it('reruns a cancelled job with no log recorded', () => {
    assert.equal(commandOn(cancelledTest)?.kind, 'rerun_checks');
  });

  it('reruns a job GitHub gave no runner, whatever its log holds', () => {
    const check: HeadCheck = { ...failedCheck, conclusion: 'startup_failure', log: excerpt };
    assert.equal(commandOn(check)?.kind, 'rerun_checks');
  });
});

describe('a cancelled job past the logs the record reads (#1373, ADR 0530, ADR 0228)', () => {
  const stores: EventStore[] = [];
  afterEach(() => {
    for (const store of stores.splice(0)) store.close();
  });

  /** A job of run `n`: cancelled when `n` is even, else given no runner; `log` as the record has it. */
  const cancelledJob = (n: number, log: HeadCheck['log']): HeadCheck => ({
    name: `ci / leg ${n}`,
    kind: 'check_run',
    conclusion: n % 2 === 0 ? 'cancelled' : 'startup_failure',
    url: `https://github.com/acme/api/actions/runs/${n}/job/${n}`,
    ...(log === undefined ? {} : { log }),
  });
  const commandOn = (checks: readonly HeadCheck[]): string | undefined => {
    const opened = judgedLog([...openedOnTap(), checksFinished('b1', firstHead, checks)]);
    stores.push(opened.store);
    return tickOf(opened.log)[0]?.kind;
  };
  const legs = (count: number, log: HeadCheck['log']): HeadCheck[] =>
    Array.from({ length: count }, (_, n) => cancelledJob(2 * (n + 1), log));

  it('sends the batch back for a round when a cancelled job past the first failed jobs has no log, as it was not read', () => {
    const first = legs(MOST_FAILED_CHECKS, { unread: LOG_NOT_KEPT });
    const late = cancelledJob(2 * (MOST_FAILED_CHECKS + 1), undefined);
    assert.equal(commandOn([...first, late]), 'fix_pull_request');
  });

  it('reruns when the first failed jobs, as many as the record reads, have no log', () => {
    assert.equal(commandOn(legs(MOST_FAILED_CHECKS, undefined)), 'rerun_checks');
  });

  it('reruns a job GitHub gave no runner past the first failed jobs, which has no log to read', () => {
    const first = legs(MOST_FAILED_CHECKS, { unread: LOG_NOT_KEPT });
    const late = cancelledJob(2 * MOST_FAILED_CHECKS + 1, undefined);
    assert.equal(late.conclusion, 'startup_failure');
    assert.equal(commandOn([...first, late]), 'rerun_checks');
  });
});

describe('a rerun for checks that never ran the tests after a judged one (#1373, ADR 0530)', () => {
  const stores: EventStore[] = [];
  afterEach(() => {
    for (const store of stores.splice(0)) store.close();
  });

  const issue = (log: CommandLog, kind: string): readonly Event[] => {
    const commands = tickOf(log);
    assert.equal(commands.length, 1, JSON.stringify(commands));
    const [command] = commands;
    assert.ok(command);
    assert.equal(command.kind, kind);
    const decision = log.issue(command, judgedNow);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    return decision.kind === 'accepted' ? decision.events : [];
  };

  it('still stops the batch with rerun when the judged check fails again, as the judged rerun is the head’s one', () => {
    const opened = judgedLog([
      ...openedOnTap(),
      checksFinished('b1', firstHead),
      ...answeredRound(
        checksRoute(),
        doneWith([{ disposition: 'not-this-changes', why: 'a runner limit' }]),
      ),
    ]);
    stores.push(opened.store);
    const { log } = opened;
    issue(log, 'rerun_checks');
    recorded(log, checksPending('b1', firstHead));
    recorded(log, checksFinished('b1', firstHead, [cancelledTest, passedCheck]));
    issue(log, 'rerun_checks');
    recorded(log, checksPending('b1', firstHead));
    recorded(log, checksFinished('b1', firstHead));
    const events = issue(log, 'fix_pull_request');
    assert.ok(!events.some((event) => event.type === 'step.scheduled'));
    const stuck = events.at(-1);
    const reason = stuck?.type === 'batch.stuck' ? stuck.reason : undefined;
    const cause = reason?.kind === 'pull_request_failed' ? reason.cause?.kind : undefined;
    assert.equal(cause, 'rerun');
    assert.equal(log.state().batches.get('b1')?.lane.kind, 'stuck');
  });

  it('stops the batch with no_runner when the check never runs again after the judged rerun', () => {
    const opened = judgedLog([
      ...openedOnTap(),
      checksFinished('b1', firstHead),
      ...answeredRound(
        checksRoute(),
        doneWith([{ disposition: 'not-this-changes', why: 'a runner limit' }]),
      ),
    ]);
    stores.push(opened.store);
    const { log } = opened;
    issue(log, 'rerun_checks');
    recorded(log, checksPending('b1', firstHead));
    recorded(log, checksFinished('b1', firstHead, [cancelledTest, passedCheck]));
    issue(log, 'rerun_checks');
    recorded(log, checksPending('b1', firstHead));
    recorded(log, checksFinished('b1', firstHead, [cancelledTest, passedCheck]));
    const events = issue(log, 'fix_pull_request');
    assert.ok(!events.some((event) => event.type === 'step.scheduled'));
    const stuck = events.at(-1);
    const reason = stuck?.type === 'batch.stuck' ? stuck.reason : undefined;
    const cause = reason?.kind === 'pull_request_failed' ? reason.cause?.kind : undefined;
    assert.equal(cause, 'no_runner');
  });
});

describe('a judged rerun after a rerun for checks that never ran the tests (#1373, ADR 0530)', () => {
  it('still follows a round’s not-this-changes, as the rerun before it was not the head’s judged one', () => {
    const batch = fold([
      ...openedOnTap(),
      checksFinished('b1', firstHead, [cancelledTest, passedCheck]),
      eventBuilders['pull_request.checks_rerun']({ ...rerun, never: [cancelledTest.name] }),
      checksPending('b1', firstHead),
      checksFinished('b1', firstHead),
    ]).batches.get('b1');
    assert.ok(batch);
    const failedChecks = { pullRequest: fixPullRequest, head: firstHead, failed: [failedCheck] };
    assert.equal(noRerunWhy(batch, failedChecks), undefined);
  });
});
