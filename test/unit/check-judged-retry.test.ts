// A person's retry of a batch the same check stopped, after its one rerun failed again (#1323, ADR
// 0432): the retried round has no rerun to offer, so it may not judge the failure not this change's
// with no commit, and its prompt says no rerun comes. The command log is the real one on a store in
// memory, and no test reaches GitHub (ADR 0021).

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { noCommitAnswersOf, routeOf } from '../../src/brewers/attempt-plan.ts';
import type { CommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import type { Batch } from '../../src/engine/fold.ts';
import { answeredRound, checksRoute, doneWith } from '../helpers/answered-round.ts';
import { judgedLog, judgedNow, recorded, tickOf } from '../helpers/judged-checks-log.ts';
import {
  checksFinished,
  checksPending,
  firstHead,
  openedOnTap,
} from '../helpers/open-pull-request.ts';

const notOurs = doneWith([{ disposition: 'not-this-changes', why: 'a runner limit' }]);
const person = { batchId: 'b1', by: 'ann', via: 'terminal' } as const;

describe('the round a person retries after the rerun failed again (#1323, ADR 0432)', () => {
  let store: EventStore | undefined;
  afterEach(() => store?.close());

  const batchOf = (log: CommandLog): Batch => {
    const found = log.state().batches.get('b1');
    assert.ok(found, 'the log holds no batch b1');
    return found;
  };
  const issued = (log: CommandLog) => {
    const [command, ...rest] = tickOf(log);
    assert.ok(command, 'the tick gave no command');
    assert.equal(rest.length, 0);
    const decision = log.issue(command as never, judgedNow);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };

  /** The batch Stuck because its failed check, judged not this change's, failed again once rerun. */
  const stoppedAfterRerun = (): CommandLog => {
    const opened = judgedLog([
      ...openedOnTap(),
      checksFinished('b1', firstHead),
      ...answeredRound(checksRoute(), notOurs),
    ]);
    store = opened.store;
    const { log } = opened;
    issued(log);
    recorded(log, checksPending('b1', firstHead));
    recorded(log, checksFinished('b1', firstHead));
    issued(log);
    assert.equal(batchOf(log).lane.kind, 'stuck');
    return log;
  };

  /** The retried round: its attempt of `plan`, after a person's retry. */
  const retried = (log: CommandLog) => {
    const decision = log.issue({ kind: 'retry', ...person }, judgedNow);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    const scheduled = decision.kind === 'accepted' ? decision.events.at(-1) : undefined;
    assert.equal(scheduled?.type, 'step.scheduled');
    const attempt = scheduled?.type === 'step.scheduled' ? scheduled.attempt : 0;
    return { batchId: 'b1', stepId: 'plan', attempt };
  };

  it('sends the batch back to the step, as the control of the cases below', () => {
    const log = stoppedAfterRerun();
    const ref = retried(log);
    assert.equal(ref.attempt, 3);
    assert.equal(batchOf(log).lane.kind, 'brewing');
  });

  it('may not judge the failure not this change’s with no commit, since no rerun follows', () => {
    const log = stoppedAfterRerun();
    const ref = retried(log);
    assert.deepStrictEqual(noCommitAnswersOf(batchOf(log), ref), []);
  });

  it('tells its brewer no rerun comes, and offers fixed or a question, not not-this-changes', () => {
    const log = stoppedAfterRerun();
    const ref = retried(log);
    const planned = routeOf(batchOf(log), ref, () => undefined);
    assert.ok(planned, 'the retried round has no route input');
    assert.ok(planned.text.includes('ci / test'), planned.text);
    assert.match(
      planned.text,
      /no rerun|not (be )?rerun|cannot (be )?rerun|does not run (it|the (failed )?check) again/i,
    );
    assert.doesNotMatch(planned.text, /once more/);
    assert.match(planned.text, /^- `fixed`/m);
    assert.match(planned.text, /needs_input/);
    assert.doesNotMatch(planned.text, /^- `not-this-changes`/m);
    assert.doesNotMatch(planned.text, /stops the batch if the same check fails again/);
  });
});
