// A failing check the record keeps as failed before the repository's named CI test step (`beforeTests`,
// #1758, amends ADR 0530) never ran the tests, as a cancelled job with no log never did: the engine
// runs it again and counts no fix round, and the same check failing before the tests twice in a row on
// the same head stops the batch with `no_runner`. A check that failed in the test step, or whose steps
// the record cannot tell, sends the batch back for a round as before. The command log is the real one
// on a store in memory, and no test reaches GitHub.

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { CommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import type { Event, HeadCheck } from '../../src/schemas/events.ts';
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

/** `ci / test` as a job that failed in a step before the tests, with the log of that step. */
const beforeTests: HeadCheck = {
  ...failedCheck,
  log: { excerpt: '##[error]Process completed with exit code 1.' },
  beforeTests: true,
};
/** `ci / build` as a job that failed in a step before the tests too. */
const buildBeforeTests: HeadCheck = {
  name: 'ci / build',
  kind: 'check_run',
  conclusion: 'failure',
  url: 'https://github.com/acme/api/actions/runs/3/job/4',
  beforeTests: true,
};
/** `ci / test` as a job whose tests ran and failed. */
const ranTests: HeadCheck = { ...failedCheck, log: { excerpt: 'not ok 1 - adds' } };
/** `ci / build` as a job that failed with no step recorded. */
const buildFailed: HeadCheck = {
  name: 'ci / build',
  kind: 'check_run',
  conclusion: 'failure',
  url: 'https://github.com/acme/api/actions/runs/3/job/4',
};

const rerunOf = (head: string) => ({
  kind: 'rerun_checks',
  batchId: 'b1',
  pullRequest: fixPullRequest,
  head,
});

describe('a failing check that failed before the repository’s test step (#1758, amends ADR 0530)', () => {
  const stores: EventStore[] = [];
  afterEach(() => {
    for (const store of stores.splice(0)) store.close();
  });

  const logOf = (events: readonly Event[]): CommandLog => {
    const opened = judgedLog(events);
    stores.push(opened.store);
    return opened.log;
  };
  const finishedLog = (checks: readonly HeadCheck[]): CommandLog =>
    logOf([...openedOnTap(), checksFinished('b1', firstHead, checks)]);
  const issued = (log: CommandLog, command: ReturnType<typeof tickOf>[number] | undefined) => {
    assert.ok(command, 'no command to issue');
    const decision = log.issue(command, judgedNow);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    return decision.kind === 'accepted' ? decision.events : [];
  };
  const plans = (log: CommandLog): number | undefined =>
    log.state().batches.get('b1')?.steps.get('plan')?.attempts.size;
  const laneOf = (log: CommandLog): string | undefined => log.state().batches.get('b1')?.lane.kind;

  it('runs the job again instead of sending the batch back for a round, and keeps the batch On tap', () => {
    const log = finishedLog([beforeTests, passedCheck]);
    assert.deepStrictEqual(tickOf(log), [rerunOf(firstHead)]);
    const events = issued(log, tickOf(log)[0]);
    assert.ok(events.some((event) => event.type === 'pull_request.checks_rerun'));
    assert.ok(!events.some((event) => event.type === 'step.scheduled'));
    assert.equal(plans(log), 1);
    assert.equal(laneOf(log), 'on_tap');
    assert.deepStrictEqual(tickOf(log), []);
  });

  it('runs two jobs that both failed before the tests again together, with no round', () => {
    const log = finishedLog([beforeTests, buildBeforeTests]);
    assert.deepStrictEqual(tickOf(log), [rerunOf(firstHead)]);
  });

  it('runs the job again on a batch whose rounds are used up, instead of stopping it', () => {
    const log = logOf([
      ...openedOnTap(),
      checksFinished('b1', firstHead),
      ...answeredRound(checksRoute(), doneWith([]), secondHead, 2),
      checksFinished('b1', secondHead, [beforeTests, passedCheck]),
    ]);
    assert.deepStrictEqual(tickOf(log), [rerunOf(secondHead)]);
    issued(log, tickOf(log)[0]);
    assert.equal(laneOf(log), 'on_tap');
    assert.equal(plans(log), 2);
  });

  it('stops the batch with no_runner, and counts no round, when the same job fails before the tests again on the rerun', () => {
    const log = finishedLog([beforeTests, passedCheck]);
    assert.deepStrictEqual(tickOf(log), [rerunOf(firstHead)]);
    issued(log, tickOf(log)[0]);
    recorded(log, checksPending('b1', firstHead));
    recorded(log, checksFinished('b1', firstHead, [beforeTests, passedCheck]));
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

  it('sends the batch back for a round when a job that failed before the tests is beside one that failed with no step recorded: regression test', () => {
    const log = finishedLog([beforeTests, buildFailed]);
    const [command] = tickOf(log);
    assert.equal(command?.kind, 'fix_pull_request');
  });

  it('sends the batch back for a round when the job that failed before the tests fails in its test step on the rerun', () => {
    const log = finishedLog([beforeTests, passedCheck]);
    assert.deepStrictEqual(tickOf(log), [rerunOf(firstHead)]);
    issued(log, tickOf(log)[0]);
    recorded(log, checksPending('b1', firstHead));
    recorded(log, checksFinished('b1', firstHead, [ranTests, passedCheck]));
    const commands = tickOf(log);
    assert.equal(commands.length, 1, JSON.stringify(commands));
    assert.equal(commands[0]?.kind, 'fix_pull_request');
  });

  it('sends the batch back for a round when the job failed in its test step: regression test', () => {
    const log = finishedLog([ranTests, passedCheck]);
    const [command] = tickOf(log);
    assert.equal(command?.kind, 'fix_pull_request');
    issued(log, command);
    assert.equal(plans(log), 2);
    assert.equal(laneOf(log), 'brewing');
  });

  it('sends the batch back for a round when the job failed and its steps are not known: regression test', () => {
    const log = finishedLog([failedCheck, passedCheck]);
    assert.equal(tickOf(log)[0]?.kind, 'fix_pull_request');
  });
});
