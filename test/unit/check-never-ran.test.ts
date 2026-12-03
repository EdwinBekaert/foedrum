// A failing check on a batch's open pull request that never ran the tests (a job cancelled, a job
// GitHub gave no runner): the engine runs it again and counts no fix round, the batch stays On tap;
// the same check never running twice in a row on the same head stops the batch with `no_runner`.
// A check that ran its tests and failed sends the batch back for a round, as before (#1373, amends
// ADR 0432 and ADR 0219). The command log is the real one on a store in memory, and no test reaches
// GitHub (ADR 0021).

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { CommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import type { CheckConclusion, Event, HeadCheck } from '../../src/schemas/events.ts';
import { answeredRound, checksRoute, doneWith } from '../helpers/answered-round.ts';
import { judgedLog, judgedNow, recorded, tickOf } from '../helpers/judged-checks-log.ts';
import {
  checksFinished,
  checksPending,
  failedCheck,
  firstHead,
  fixPullRequest,
  openedOnTap,
  passedCheck,
  secondHead,
} from '../helpers/open-pull-request.ts';

/** `ci / test` as a job that finished without running a test: its conclusion says why. */
const neverRan = (conclusion: CheckConclusion): HeadCheck => ({ ...failedCheck, conclusion });

/** The conclusions of a job GitHub cancelled or gave no runner. */
const NEVER_RAN = ['cancelled', 'startup_failure'] as const;

const rerunOf = (head: string) => ({
  kind: 'rerun_checks',
  batchId: 'b1',
  pullRequest: fixPullRequest,
  head,
});

describe('a failing check that never ran the tests (#1373, amends ADR 0432 and ADR 0219)', () => {
  const stores: EventStore[] = [];
  afterEach(() => {
    for (const store of stores.splice(0)) store.close();
  });

  const logOf = (events: readonly Event[]): CommandLog => {
    const opened = judgedLog(events);
    stores.push(opened.store);
    return opened.log;
  };
  const issued = (log: CommandLog, command: ReturnType<typeof tickOf>[number] | undefined) => {
    assert.ok(command, 'no command to issue');
    const decision = log.issue(command, judgedNow);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    return decision.kind === 'accepted' ? decision.events : [];
  };
  const plans = (log: CommandLog): number | undefined =>
    log.state().batches.get('b1')?.steps.get('plan')?.attempts.size;
  const laneOf = (log: CommandLog): string | undefined => log.state().batches.get('b1')?.lane.kind;

  for (const conclusion of NEVER_RAN) {
    describe(`a job that finished ${conclusion}`, () => {
      const cancelledLog = (): CommandLog =>
        logOf([
          ...openedOnTap(),
          checksFinished('b1', firstHead, [neverRan(conclusion), passedCheck]),
        ]);

      it(`reruns the ${conclusion} job instead of sending the batch back for a round`, () => {
        assert.deepStrictEqual(tickOf(cancelledLog()), [rerunOf(firstHead)]);
      });

      it(`counts no round when the rerun of the ${conclusion} job is asked for, and keeps the batch On tap`, () => {
        const log = cancelledLog();
        assert.deepStrictEqual(tickOf(log), [rerunOf(firstHead)]);
        const events = issued(log, tickOf(log)[0]);
        assert.ok(
          events.some((event) => event.type === 'pull_request.checks_rerun'),
          JSON.stringify(events),
        );
        assert.ok(!events.some((event) => event.type === 'step.scheduled'));
        assert.equal(plans(log), 1);
        assert.equal(laneOf(log), 'on_tap');
        assert.deepStrictEqual(tickOf(log), []);
      });

      it(`stops the batch with no_runner when the ${conclusion} job never runs on the second try either`, () => {
        const log = cancelledLog();
        assert.deepStrictEqual(tickOf(log), [rerunOf(firstHead)]);
        issued(log, tickOf(log)[0]);
        recorded(log, checksPending('b1', firstHead));
        recorded(log, checksFinished('b1', firstHead, [neverRan(conclusion), passedCheck]));
        const commands = tickOf(log);
        assert.equal(commands.length, 1, JSON.stringify(commands));
        const events = issued(log, commands[0]);
        assert.ok(!events.some((event) => event.type === 'step.scheduled'));
        const stuck = events.at(-1);
        assert.equal(stuck?.type, 'batch.stuck');
        const reason = stuck?.type === 'batch.stuck' ? stuck.reason : undefined;
        const cause: string | undefined =
          reason?.kind === 'pull_request_failed' ? reason.cause?.kind : undefined;
        assert.equal(cause, 'no_runner');
        assert.equal(plans(log), 1);
        assert.equal(laneOf(log), 'stuck');
      });
    });
  }

  it('reruns again, and does not stop, when another job than the first never ran the second time', () => {
    const build: HeadCheck = {
      name: 'ci / build',
      kind: 'check_run',
      conclusion: 'cancelled',
      url: 'https://github.com/acme/api/actions/runs/3/job/4',
    };
    const log = logOf([
      ...openedOnTap(),
      checksFinished('b1', firstHead, [neverRan('cancelled'), passedCheck]),
    ]);
    assert.deepStrictEqual(tickOf(log), [rerunOf(firstHead)]);
    issued(log, tickOf(log)[0]);
    recorded(log, checksPending('b1', firstHead));
    recorded(
      log,
      checksFinished('b1', firstHead, [{ ...failedCheck, conclusion: 'success' }, build]),
    );
    assert.deepStrictEqual(tickOf(log), [rerunOf(firstHead)]);
    const events = issued(log, tickOf(log)[0]);
    assert.ok(
      events.some((event) => event.type === 'pull_request.checks_rerun'),
      JSON.stringify(events),
    );
    assert.ok(!events.some((event) => event.type === 'batch.stuck'));
    assert.equal(plans(log), 1);
    assert.equal(laneOf(log), 'on_tap');
  });

  it('counts a round when a cancelled job and a test job that failed are on the same head: regression test', () => {
    const build: HeadCheck = {
      name: 'ci / build',
      kind: 'check_run',
      conclusion: 'cancelled',
      url: 'https://github.com/acme/api/actions/runs/3/job/4',
    };
    const log = logOf([...openedOnTap(), checksFinished('b1', firstHead, [failedCheck, build])]);
    const commands = tickOf(log);
    assert.equal(commands.length, 1, JSON.stringify(commands));
    assert.equal(commands[0]?.kind, 'fix_pull_request');
    const events = issued(log, commands[0]);
    const scheduled = events.find((event) => event.type === 'step.scheduled');
    assert.ok(scheduled?.type === 'step.scheduled', JSON.stringify(events));
    assert.equal(scheduled.stepId, 'plan');
    assert.equal(plans(log), 2);
    assert.equal(laneOf(log), 'brewing');
  });

  it('reruns a cancelled job on a batch whose rounds are used up, instead of stopping it', () => {
    const log = logOf([
      ...openedOnTap(),
      checksFinished('b1', firstHead),
      ...answeredRound(checksRoute(), doneWith([]), secondHead, 2),
      checksFinished('b1', secondHead, [neverRan('cancelled'), passedCheck]),
    ]);
    assert.deepStrictEqual(tickOf(log), [rerunOf(secondHead)]);
    issued(log, tickOf(log)[0]);
    assert.equal(laneOf(log), 'on_tap');
    assert.equal(plans(log), 2);
  });

  it('sends the batch back for a round when a test job failed: regression test', () => {
    const log = logOf([...openedOnTap(), checksFinished('b1', firstHead)]);
    assert.deepStrictEqual(tickOf(log), [
      {
        kind: 'fix_pull_request',
        batchId: 'b1',
        pullRequest: fixPullRequest,
        head: firstHead,
        cause: { kind: 'checks' },
      },
    ]);
    const events = issued(log, tickOf(log)[0]);
    const scheduled = events.find((event) => event.type === 'step.scheduled');
    assert.ok(scheduled?.type === 'step.scheduled', JSON.stringify(events));
    assert.equal(scheduled.stepId, 'plan');
    assert.equal(plans(log), 2);
    assert.equal(laneOf(log), 'brewing');
  });
});
