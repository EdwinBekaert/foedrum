// Which right each command of the Barkeeper needs, by its name or by the stop it answers, and what
// no right lets it do. Through the command log on an in-memory event store: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { Command } from '../../src/engine/decide.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { planOf } from '../../src/schemas/plan.ts';
import {
  append,
  BARKEEPER,
  because,
  eventsOf,
  grantsBut,
  grantsOf,
  KINDS,
  type Kind,
} from '../helpers/barkeeper.ts';
import {
  briefStop,
  changedStop,
  evaluationStop,
  failedStop,
  findingsStop,
  gateStop,
  heldProofStop,
  planStop,
  proposalsStop,
  pushStop,
  questionsStop,
  recipeStop,
  replies,
  sanitizeStop,
  scopeStop,
  stopRecipes,
  verdictStop,
} from '../helpers/barkeeper-stops.ts';
import { commandRefusedEvent, eventBuilders } from '../helpers/events.ts';
import { planTouching } from '../helpers/sub-order-plan.ts';

const now = new Date('2026-10-15T12:00:00.000Z');
const who = { by: 'ada', via: BARKEEPER, ...because } as const;
const of = { batchId: 'b1', ...who } as const;

const logOf = (events: readonly Event[], grants: readonly Event[] = []) => {
  const store = openSqliteEventStore(':memory:');
  append(store, [...events, ...grants]);
  return { store, log: createCommandLog({ store, recipes: stopRecipes }) };
};
type Log = ReturnType<typeof logOf>;

/** How `command` is decided and the events it adds. */
const issue = ({ store, log }: Log, command: Command) => {
  const before = eventsOf(store).length;
  const decision = log.issue(command, now);
  return { decision, added: eventsOf(store).slice(before) };
};

const accepted = (log: Log, command: Command): Event[] => {
  const { decision, added } = issue(log, command);
  assert.equal(decision.kind, 'accepted', decision.kind === 'refused' ? decision.reason : '');
  return added;
};

/** The record of the refusal of `command`, which wanted the right of `kind`. */
const refusalOf = (command: Command, kind: Kind): unknown => {
  const event = commandRefusedEvent({
    kind,
    command: command.kind,
    by: 'ada',
    at: now.toISOString(),
  });
  return 'batchId' in command
    ? event
    : Object.fromEntries(Object.entries(event).filter(([name]) => name !== 'batchId'));
};

/**
 * `command` at `events` needs the right of `kind` and no other: refused and recorded with every
 * other kind handed over, accepted once that one is handed over too.
 */
const needs = (kind: Kind, events: () => Event[], command: Command): void => {
  const log = logOf(events(), grantsBut(kind));
  const { decision, added } = issue(log, command);
  assert.equal(decision.kind, 'refused');
  assert.deepEqual(added, [refusalOf(command, kind)]);
  append(log.store, grantsOf([kind]));
  accepted(log, command);
};

describe('the kind an answer takes from the stop it answers', () => {
  it('takes the kind recipe at a recipe choice', () => {
    needs('recipe', recipeStop, { kind: 'answer', ...of, ...replies.recipe });
  });

  it('takes the kind findings at open findings', () => {
    needs('findings', findingsStop, {
      kind: 'answer',
      ...of,
      answers: [],
      findings: { fix: [1], ignore: [2] },
    });
  });

  it('takes the kind questions at the questions of a step', () => {
    needs('questions', questionsStop, { kind: 'answer', ...of, ...replies.questions });
  });

  it('takes the kind verdict at a verdict', () => {
    needs('verdict', verdictStop, { kind: 'answer', ...of, ...replies.verdict });
  });

  it('takes the kind evaluation at what openPullRequest asks', () => {
    needs('evaluation', evaluationStop, { kind: 'answer', ...of, ...replies.evaluation });
  });

  it('takes the kind brief for post at a guest brief', () => {
    needs('brief', briefStop, { kind: 'answer', ...of, ...replies.brief });
  });

  it('takes the kind cancel for stop at a changed issue', () => {
    needs('cancel', changedStop, { kind: 'answer', ...of, ...replies.changedStop });
  });

  it('takes the kind cancel for stop at a secret in the issue', () => {
    needs('cancel', sanitizeStop, { kind: 'answer', ...of, ...replies.sanitizeStop });
  });

  it('takes the kind cancel for stop at a refused push', () => {
    needs('cancel', pushStop, { kind: 'answer', ...of, ...replies.pushStop });
  });

  it('takes the kind cancel for stop at a guest brief', () => {
    needs('cancel', briefStop, { kind: 'answer', ...of, ...replies.briefStop });
  });

  it('takes the kind skip for skip at a held proof', () => {
    needs('skip', heldProofStop, { kind: 'answer', ...of, ...replies.proofSkip });
  });
});

describe('the kind a command takes by its name', () => {
  it('takes the kind plan for approve of a plan', () => {
    needs('plan', planStop, { kind: 'approve', ...of });
  });

  it('takes the kind plan for approve of a scope', () => {
    needs('plan', scopeStop, { kind: 'approve', ...of });
  });

  it('takes the kind gate for approve of a human gate', () => {
    needs('gate', gateStop, { kind: 'approve', ...of });
  });

  it('takes the kind recipe for recipe', () => {
    needs('recipe', failedStop, { kind: 'recipe', ...of, recipe: 'nip', reason: 'smaller' });
  });

  it('takes the kind retry for retry', () => {
    needs('retry', failedStop, { kind: 'retry', ...of });
  });

  it('takes the kind rewind for rewind', () => {
    needs('rewind', failedStop, {
      kind: 'rewind',
      ...of,
      toStepId: 'plan',
      shas: { 'acme/api': 'a'.repeat(40) },
    });
  });

  it('takes the kind skip for skip', () => {
    needs('skip', failedStop, { kind: 'skip', ...of });
  });

  it('takes the kind skip for skip of a step that proposes and used up its attempts, with no list', () => {
    needs('skip', () => failedStop('ideas', 'crop'), { kind: 'skip', ...of });
  });

  it('takes the kind cancel for cancel', () => {
    needs('cancel', failedStop, { kind: 'cancel', ...of });
  });

  it('takes the kind pause for pause', () => {
    needs('pause', failedStop, { kind: 'pause', ...who });
  });

  it('takes the kind pause for continue', () => {
    // The Barkeeper's own pause: one of a person is not its to lift.
    const paused = () => [eventBuilders['order.paused']({ by: 'ada', via: BARKEEPER })];
    needs('pause', paused, { kind: 'continue', ...who });
  });
});

/**
 * With every kind handed over, `command` at `events` is still refused and does nothing, while
 * `other`, a command of one of those kinds at the same stop, is accepted.
 */
const neverHandedOver = (events: () => Event[], command: Command, other: Command): void => {
  const log = logOf(events(), grantsOf(KINDS));
  const { decision, added } = issue(log, command);
  assert.equal(decision.kind, 'refused');
  // What stays the engineer's is no missing right, so no record of one is added either.
  assert.deepEqual(added, []);
  accepted(log, other);
};

describe('what no right lets the Barkeeper do', () => {
  it('refuses allow on a refused push with every kind handed over', () => {
    neverHandedOver(
      pushStop,
      { kind: 'answer', ...of, ...replies.pushAllow },
      { kind: 'answer', ...of, ...replies.pushStop },
    );
  });

  it('refuses continue at a sanitize stop with every kind handed over', () => {
    neverHandedOver(
      sanitizeStop,
      { kind: 'answer', ...of, ...replies.sanitizeContinue },
      { kind: 'answer', ...of, ...replies.sanitizeStop },
    );
  });

  it('refuses keep at a sanitize stop with every kind handed over', () => {
    neverHandedOver(
      sanitizeStop,
      { kind: 'answer', ...of, ...replies.sanitizeKeep },
      { kind: 'answer', ...of, ...replies.sanitizeStop },
    );
  });

  it('refuses a list of proposals answered with numbers with every kind handed over', () => {
    neverHandedOver(
      proposalsStop,
      { kind: 'answer', ...of, ...replies.proposalNumbers },
      { kind: 'cancel', ...of },
    );
  });

  it('refuses a list of proposals answered with none with every kind handed over', () => {
    neverHandedOver(
      proposalsStop,
      { kind: 'answer', ...of, ...replies.proposalsNone },
      { kind: 'cancel', ...of },
    );
  });

  it('refuses skip at a list of proposals with every kind handed over', () => {
    neverHandedOver(
      proposalsStop,
      { kind: 'skip', ...of },
      { kind: 'skip', batchId: 'b1', by: 'ada', via: 'terminal' },
    );
  });

  it('refuses continue at a changed issue with every kind handed over', () => {
    neverHandedOver(
      changedStop,
      { kind: 'answer', ...of, ...replies.changedContinue },
      { kind: 'answer', ...of, ...replies.changedStop },
    );
  });

  it('refuses continue at a held proof with every kind handed over', () => {
    neverHandedOver(
      heldProofStop,
      { kind: 'answer', ...of, ...replies.proofContinue },
      { kind: 'answer', ...of, ...replies.proofSkip },
    );
  });
});

/** A plan of two sub-orders, the second with `facts` when given. */
const planOfTwo = (facts?: unknown[]) => {
  const plan = planTouching(['src/a.ts']);
  const [first] = plan.subOrders;
  assert.ok(first);
  const second = {
    ...first,
    id: 'ui',
    repo: 'acme/web',
    ...(facts === undefined ? {} : { facts }),
  };
  return { ...plan, subOrders: [first, second] };
};

/** A plan of two sub-orders, the second with one fact from the web. */
const planWithFact = () => {
  const plan = planOfTwo([
    { fact: 'the API takes 100 calls a minute', sources: ['https://example.com/limits'] },
  ]);
  assert.equal(planOf(plan)?.subOrders[1]?.facts?.length, 1, 'the fixture holds no fact');
  return plan;
};

describe("the Barkeeper's approve of a plan with facts", () => {
  it('is refused and says why, with facts in any sub-order and plan handed over', () => {
    const log = logOf(planStop(planWithFact()), grantsOf(['plan']));
    const { decision, added } = issue(log, { kind: 'approve', ...of });
    assert.equal(decision.kind, 'refused');
    assert.match(decision.kind === 'refused' ? decision.reason : '', /\bfacts?\b/i);
    assert.deepEqual(added, []);
    accepted(log, { kind: 'approve', batchId: 'b1', by: 'ada', via: 'terminal' });
  });

  it('is refused at a human gate after a plan with facts, with gate handed over', () => {
    const log = logOf(gateStop(planWithFact()), grantsOf(['gate']));
    const { decision, added } = issue(log, { kind: 'approve', ...of });
    assert.equal(decision.kind, 'refused');
    assert.match(decision.kind === 'refused' ? decision.reason : '', /\bfacts?\b/i);
    assert.deepEqual(added, []);
    // The same batch without facts is the Barkeeper's to sign off.
    accepted(logOf(gateStop(planOfTwo()), grantsOf(['gate'])), { kind: 'approve', ...of });
  });

  it('is accepted for a plan without facts with plan handed over', () => {
    const plan = planOfTwo();
    assert.equal(planOf(plan)?.subOrders.length, 2, 'the fixture is no plan');
    const added = accepted(logOf(planStop(plan), grantsOf(['plan'])), { kind: 'approve', ...of });
    assert.ok(added.some(({ type }) => type === 'batch.approved'));
  });

  it('is accepted for a plan whose list of facts is empty with plan handed over', () => {
    const plan = planOfTwo([]);
    assert.deepEqual(planOf(plan)?.subOrders[1]?.facts, [], 'the fixture holds no empty list');
    accepted(logOf(planStop(plan), grantsOf(['plan'])), { kind: 'approve', ...of });
  });
});

describe('a command of the Barkeeper that anyone would be refused', () => {
  it('is refused as anyone’s is, with no record of the right it lacks', () => {
    const log = logOf(failedStop());
    const byPerson = { kind: 'retry', batchId: 'b1', by: 'ada', via: 'terminal' } as const;
    accepted(log, byPerson);
    // The batch brews now, so there is nothing left to retry.
    const anyone = issue(log, byPerson).decision;
    assert.equal(anyone.kind, 'refused');
    const { decision, added } = issue(log, { kind: 'retry', ...of });
    assert.deepEqual(decision, anyone);
    assert.deepEqual(added, []);
  });
});

/** The via of each of `events` that names one. */
const viasOf = (events: readonly Event[]): string[] =>
  events.flatMap((event) => ('via' in event ? [String(event.via)] : []));

describe('who a command is from', () => {
  it('records via barkeeper on the events of an accepted command of the Barkeeper', () => {
    const log = logOf(questionsStop(), grantsOf(['questions']));
    const added = accepted(log, { kind: 'answer', ...of, ...replies.questions });
    const types = added.map(({ type }) => type);
    assert.ok(types.includes('input.received') && types.includes('batch.resumed'), `${types}`);
    assert.deepEqual([...new Set(viasOf(added))], ['barkeeper']);
  });

  it('decides the same commands from the terminal and the plugin with no right: regression test', () => {
    for (const via of ['terminal', 'plugin'] as const) {
      const from = { batchId: 'b1', by: 'ada', via } as const;
      const cases: [() => Event[], Command][] = [
        [questionsStop, { kind: 'answer', ...from, ...replies.questions }],
        [pushStop, { kind: 'answer', ...from, ...replies.pushAllow }],
        [sanitizeStop, { kind: 'answer', ...from, ...replies.sanitizeKeep }],
        [proposalsStop, { kind: 'answer', ...from, ...replies.proposalNumbers }],
        [changedStop, { kind: 'answer', ...from, ...replies.changedContinue }],
        [heldProofStop, { kind: 'answer', ...from, ...replies.proofContinue }],
        [planStop, { kind: 'approve', ...from }],
        [failedStop, { kind: 'retry', ...from }],
        [failedStop, { kind: 'pause', by: 'ada', via }],
      ];
      for (const [events, command] of cases) {
        const added = accepted(logOf(events()), command);
        assert.deepEqual([...new Set(viasOf(added))], [via], command.kind);
      }
    }
  });
});
