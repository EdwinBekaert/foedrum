// What single Rows of the table of what stands say beyond their cells: until when, on which other
// batch, step, question or commit. Through runCli on an in-memory event store: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { Command } from '../../src/engine/decide.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { MASH_OVERRIDE_REASON } from '../../src/engine/mash-in.ts';
import { PROOF_CHANGED_QUESTION } from '../../src/engine/order-changes.ts';
import type { Recipe } from '../../src/engine/recipes.ts';
import type { Event } from '../../src/schemas/events.ts';
import { append, eventsOf } from '../helpers/barkeeper.ts';
import {
  ASSISTANT,
  accepts,
  asks,
  at,
  attemptEvents,
  BREW_TIP,
  barkeeper,
  changed,
  decisions,
  fail,
  findings,
  heldProof,
  history,
  issue,
  nextAttempt,
  PERSON,
  PLAN_TIP,
  QUESTION,
  ran,
  recipes,
  refuses,
  review,
  reviewStop,
  reviewsRead,
  rewindTo,
  START,
  storeOf,
  TIP,
} from '../helpers/barkeeper-stands.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { firstHead, fixPullRequest, pushed } from '../helpers/open-pull-request.ts';

const succeeded = (output: unknown = null) =>
  ({ kind: 'succeeded', output: output as null }) as const;

/** An attempt of `stepId` succeeds, and the batch waits with a review of it. */
const reviewedAgain = (store: EventStore, stepId: string): void => {
  review(store, stepId, ran(store, stepId));
};

/** A batch `batchId` of issue `of` that is live, one step read, Stuck once its attempts are used up. */
const otherBatch = (batchId: string, of: number, more: Record<string, unknown> = {}): Event[] => [
  eventBuilders['batch.ordered']({ batchId, order: { issue: of }, routeBy: at, ...more }),
  recipeChosenBy.router({ batchId, recipe: 'all' }),
  ...attemptEvents(
    'brew',
    1,
    { kind: 'failed', retryable: true, reason: 'the check failed' },
    {},
    batchId,
  ),
  eventBuilders['batch.stuck']({
    batchId,
    reason: {
      kind: 'attempts_exhausted',
      stepId: 'brew',
      attempts: 2,
      lastReason: 'the check failed',
    },
    options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
    at,
  }),
];

describe('a question a person answered', () => {
  const mashed = (): EventStore => {
    const store = storeOf([
      eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 }, routeBy: at }),
      recipeChosenBy.router({ batchId: 'b1', recipe: 'mash-in' }),
    ]);
    const which = 'Which recipe brews this order?';
    asks(store, 'innkeep', which, ['nip', 'repitch']);
    issue(store, {
      kind: 'answer',
      batchId: 'b1',
      answers: [{ q: which, answer: 'nip' }],
      ...PERSON,
    });
    return store;
  };
  const askedAgain = (store: EventStore, reason: string): void => {
    fail(store, 'taste');
    issue(store, { kind: 'recipe', batchId: 'b1', recipe: 'mash-in', reason, ...PERSON });
    asks(store, 'innkeep', 'Which recipe brews this order?', ['nip', 'repitch']);
  };

  it('is refused again after a person chose mash-in, and accepted after foedrum mash --override', async () => {
    const chosen = mashed();
    askedAgain(chosen, 'ask it once more');
    await refuses(chosen, ['answer', '100', 'nip'], /answer|recipe/i);
    const overridden = mashed();
    askedAgain(overridden, MASH_OVERRIDE_REASON);
    await accepts(overridden, ['answer', '100', 'nip']);
  });

  it('leaves another question to the Barkeeper', async () => {
    const store = storeOf();
    decisions.questionAnswered(store);
    asks(store, 'brew', 'Which queue should the job use?');
    await accepts(store, ['answer', '100', 'sqlite']);
  });

  it('stays refused after foedrum mash --override at a step that chooses no recipe', async () => {
    // A Brewery's own mash-in may ask before the step that chooses the recipe.
    const own = fakeRecipes({
      all: recipes.find('all') as Recipe,
      'mash-in': fakeRecipe({ steps: ['scout', 'innkeep'], chooses: ['innkeep'] }),
    });
    const store = storeOf();
    decisions.questionAnswered(store);
    fail(store, 'brew');
    const override = createCommandLog({ store, recipes: own }).issue(
      {
        kind: 'recipe',
        batchId: 'b1',
        recipe: 'mash-in',
        reason: MASH_OVERRIDE_REASON,
        ...PERSON,
      } as unknown as Command,
      new Date(at),
    );
    assert.equal(override.kind, 'accepted');
    asks(store, 'scout');
    await refuses(store, ['answer', '100', 'redis'], /answer/i, { recipes: () => own });
  });

  it('is read by its text, so another step asking it is refused too', async () => {
    const store = storeOf();
    decisions.questionAnswered(store);
    asks(store, 'plan', QUESTION);
    await refuses(store, ['answer', '100', 'redis'], /answer/i);
  });
});

describe('a finding a person marked fix', () => {
  const fixed = (): EventStore => {
    const store = storeOf();
    decisions.markedFix(store);
    return store;
  };

  it('refuses a move past the step it went back to', async () => {
    const store = fixed();
    fail(store, 'plan');
    await refuses(store, ['skip', '100'], /fix/i);
  });

  it('refuses ignoring the finding in other words until the step approved', async () => {
    const store = fixed();
    findings(store, 'taste', 'the poll waits for ever');
    await refuses(store, ['answer', '100', 'fix', '1', 'ignore', '2'], /fix/i);
    ran(store, 'taste');
    findings(store, 'taste', 'the poll waits for ever');
    await accepts(store, ['answer', '100', 'fix', '1', 'ignore', '2']);
  });

  it('leaves a retry at a review of a step it does not cover', async () => {
    const store = fixed();
    reviewedAgain(store, 'gate');
    await accepts(store, ['retry', '100']);
  });

  it('leaves ignoring a finding of another step', async () => {
    const store = fixed();
    findings(store, 'brew');
    await accepts(store, ['answer', '100', 'fix', '1', 'ignore', '2']);
  });

  const lifts: Readonly<Record<string, (store: EventStore) => void>> = {
    retries: (store) => decisions.retried(store),
    rewinds: (store) => decisions.rewound(store),
    'chooses a recipe': (store) => decisions.recipeChosen(store),
  };
  for (const [does, lift] of Object.entries(lifts)) {
    it(`takes a retry of the plan's review again once a person ${does}`, async () => {
      for (const decide of [decisions.markedFix, decisions.lautered]) {
        const held = storeOf();
        decide(held);
        reviewedAgain(held, 'plan');
        await refuses(held, ['retry', '100'], /fix|lauter|correct/i);
        const lifted = storeOf();
        decide(lifted);
        lift(lifted);
        reviewedAgain(lifted, 'plan');
        await accepts(lifted, ['retry', '100']);
      }
    });
  }
});

describe('a retry of a person', () => {
  it('refuses approving a gate written before it, and takes one written after', async () => {
    const before = storeOf();
    decisions.retried(before);
    review(before, 'gate');
    await refuses(before, ['approve', '100'], /retr/i);
    const after = storeOf();
    decisions.retried(after);
    reviewedAgain(after, 'gate');
    await accepts(after, ['approve', '100']);
  });

  it('refuses a rewind to a step after the stop', async () => {
    const store = storeOf();
    decisions.retried(store);
    fail(store, 'brew');
    await refuses(store, rewindTo('tidy'), /retr/i);
  });

  it('takes an answer that fixes one finding and ignores another, which moves past nothing', async () => {
    const store = storeOf();
    fail(store, 'taste');
    issue(store, { kind: 'retry', batchId: 'b1', ...PERSON });
    findings(store, 'taste');
    await accepts(store, ['answer', '100', 'fix', '1', 'ignore', '2']);
  });

  it('of a batch a person stopped refuses pausing it, by name or with --all', async () => {
    const store = storeOf();
    decisions.stopped(store);
    issue(store, { kind: 'retry', batchId: 'b1', ...PERSON });
    fail(store, 'brew');
    await refuses(store, ['pause', '100'], /retr|stop|paus|continu/i);
    await refuses(store, ['pause', '--all'], /retr|stop|paus|continu/i);
    await refuses(store, ['cancel', '100'], /retr|stop/i);
  });

  it('of a batch a person stopped refuses no pause once that batch has ended', async () => {
    const store = storeOf();
    decisions.stopped(store);
    issue(store, { kind: 'retry', batchId: 'b1', ...PERSON });
    fail(store, 'brew');
    issue(store, { kind: 'cancel', batchId: 'b1', ...PERSON });
    append(store, otherBatch('b2', 100));
    await accepts(store, ['pause', '100']);
    await accepts(store, ['pause', '--all']);
  });
});

describe('what a person decided about a stop, at another one', () => {
  it('refuses a rewind to a later step of a batch a person stopped', async () => {
    const store = storeOf();
    decisions.stopped(store);
    await refuses(store, rewindTo('tidy'), /stop/i);
  });

  it("takes a rewind to the stop's own step, which moves past nothing", async () => {
    const store = storeOf();
    decisions.lautered(store);
    fail(store, 'lauter');
    await accepts(store, rewindTo('lauter'));
  });

  it('refuses a rewind to a step between the one a person rewound to and their stop', async () => {
    const store = storeOf();
    fail(store, 'brew');
    issue(store, {
      kind: 'rewind',
      batchId: 'b1',
      toStepId: 'plan',
      shas: { 'acme/api': TIP },
      ...PERSON,
    });
    fail(store, 'tidy');
    await refuses(store, rewindTo('brew'), /rewound/i);
  });

  it('refuses answer stop, which ends the batch', async () => {
    const stopped = storeOf();
    decisions.skipped(stopped);
    changed(stopped);
    await refuses(stopped, ['answer', '100', 'stop'], /skip/i);
  });

  it('refuses answer close at a verdict, which ends the batch, and takes brew there', () => {
    // A claimed order: only its report can be closed. Its command is asked of the log, as the
    // CLI would need the Brewery's alias of the target repository.
    const report = 'Is this report a bug?';
    const atVerdict = (): EventStore => {
      const store = storeOf(history({ ordered: { order: { issue: 100, repo: 'acme/api' } } }));
      decisions.skipped(store);
      const verdict = { verdict: 'not_a_bug', evidence: ['the docs ask for it'] };
      asks(store, 'tidy', report, ['brew', 'close'], verdict);
      return store;
    };
    const decided = (answer: string) =>
      createCommandLog({ store: atVerdict(), recipes }).issue(
        {
          kind: 'answer',
          batchId: 'b1',
          answers: [{ q: report, answer }],
          ...ASSISTANT,
        } as unknown as Command,
        new Date(at),
      );
    const closed = decided('close');
    assert.equal(closed.kind, 'refused');
    assert.match(closed.kind === 'refused' ? closed.reason : '', /\bbea\b/);
    assert.equal(decided('brew').kind, 'accepted');
  });

  it('refuses end, another recipe and a rewind back once a person skipped a held proof', async () => {
    const skipped = (): EventStore => {
      const store = storeOf();
      heldProof(store);
      issue(store, {
        kind: 'answer',
        batchId: 'b1',
        answers: [{ q: PROOF_CHANGED_QUESTION, answer: 'skip' }],
        ...PERSON,
      });
      fail(store, 'tidy');
      return store;
    };
    for (const args of [['cancel', '100'], ['recipe', '100', 'nip', 'smaller'], rewindTo('brew')]) {
      await refuses(skipped(), args, /skip/i);
    }
  });

  it('takes a retry and a skip elsewhere once a person moved on the batch they stopped', async () => {
    const movesOn = [
      ['retry', {}],
      ['skip', {}],
      ['rewind', { toStepId: 'brew', shas: { 'acme/api': TIP } }],
      ['recipe', { recipe: 'all', reason: 'the order wants it' }],
    ] as const;
    for (const [kind, more] of movesOn) {
      for (const command of ['retry', 'skip']) {
        const store = storeOf();
        decisions.stopped(store);
        issue(store, { kind, batchId: 'b1', ...more, ...PERSON });
        fail(store, 'tidy');
        await accepts(store, [command, '100']);
      }
    }
  });

  it('takes the skip of another proof that is held', async () => {
    const store = storeOf();
    decisions.continuedProof(store);
    heldProof(store, 'rule-b');
    await accepts(store, ['answer', '100', 'skip']);
  });
});

describe('a plan a person approved', () => {
  const subOrder = (store: EventStore): void => {
    append(store, [
      eventBuilders['order.decomposed']({ subOrders: [{ issue: 101, repo: 'acme/api' }] }),
      ...otherBatch('b2', 101, {
        parentBatchId: 'b1',
        plan: { batchId: 'b1', stepId: 'plan', attempt: 1, entry: 'api' },
      }),
    ]);
  };

  it('refuses end and another recipe on each sub-order of that plan', async () => {
    const approved = (): EventStore => {
      const store = storeOf();
      decisions.approved(store);
      subOrder(store);
      return store;
    };
    await refuses(approved(), ['cancel', '101'], /approv/i);
    await refuses(approved(), ['recipe', '101', 'nip', 'smaller'], /approv/i);
    await accepts(approved(), ['retry', '101']);
    const unapproved = storeOf();
    subOrder(unapproved);
    await accepts(unapproved, ['cancel', '101']);
    // Only a sign-off carries over: another decision on the parent holds no sub-order.
    const retried = storeOf();
    decisions.retried(retried);
    subOrder(retried);
    await accepts(retried, ['cancel', '101']);
  });
});

describe('a pause of a person', () => {
  it('of another order refuses continue --all, and leaves the Barkeeper its own', async () => {
    const ownPause = async (): Promise<EventStore> => {
      const store = storeOf([...history(), ...otherBatch('b2', 101)]);
      issue(store, { kind: 'pause', order: { issue: 101 }, ...PERSON });
      fail(store, 'brew');
      await accepts(store, ['pause', '100']);
      return store;
    };
    await refuses(await ownPause(), ['continue', '--all'], /paus/i);
    await accepts(await ownPause(), ['continue', '100']);
    await accepts(await ownPause(), ['pause', '--all']);
  });

  it('of the whole Brewery refuses end, continue --all and a pause in its place', async () => {
    const store = storeOf();
    decisions.pausedAll(store);
    fail(store, 'brew');
    await refuses(store, ['cancel', '100'], /paus/i);
    await refuses(store, ['continue', '--all'], /paus/i);
    await refuses(store, ['pause', '--all'], /paus/i);
  });
});

describe('a continue or a rank of a person', () => {
  const kinds = { continued: decisions.continued, ranked: decisions.ranked } as const;
  for (const [name, decide] of Object.entries(kinds)) {
    it(`refuses the Barkeeper until the order has ended: ${name}`, async () => {
      const store = storeOf();
      decide(store);
      fail(store, 'brew');
      await refuses(store, ['pause', '--all'], /continu|paus|rank/i);
      issue(store, { kind: 'cancel', batchId: 'b1', ...PERSON });
      append(store, otherBatch('b2', 100));
      await accepts(store, ['pause', '100']);
      await accepts(store, ['cancel', '100']);
    });
  }

  it('refuses the Barkeeper still while another batch of the order is live', async () => {
    const store = storeOf();
    decisions.continued(store);
    append(store, otherBatch('b2', 100));
    issue(store, { kind: 'cancel', batchId: 'b2', ...PERSON });
    fail(store, 'brew');
    await refuses(store, ['pause', '100'], /continu/i);
  });

  it('with --all leaves an order first ordered later to be paused by name, never all', async () => {
    const store = storeOf();
    decisions.continuedAll(store);
    // Every batch open at the continue ends, so no order of then is left to refuse the pause.
    for (const batchId of ['b1', '908-1']) {
      issue(store, { kind: 'cancel', batchId, ...PERSON });
    }
    append(store, otherBatch('b3', 102));
    await refuses(store, ['pause', '--all'], /continu|paus/i);
    await accepts(store, ['pause', '102']);
    await accepts(store, ['cancel', '102']);
  });
});

describe('a review that asks for changes', () => {
  /** The review recorded, and the batch sent back to brew for it. */
  const sentBack = (): EventStore => {
    const store = storeOf();
    reviewsRead(store);
    const attempt = { batchId: 'b1', stepId: 'brew', attempt: nextAttempt(store, 'brew') };
    append(store, [
      eventBuilders['step.scheduled']({
        ...attempt,
        deadlineAt: at,
        route: {
          from: 'open',
          why: 'pull_request',
          pullRequest: fixPullRequest,
          head: firstHead,
          cause: 'review',
          reviews: [1],
        },
      }),
      eventBuilders['step.started']({ ...attempt, at }),
    ]);
    return store;
  };

  it('refuses moving past every stop while it has not sent the batch back', async () => {
    const store = storeOf();
    reviewsRead(store);
    fail(store, 'plan');
    await refuses(store, ['skip', '100'], /review/i);
  });

  it('once it sent the batch back refuses moving past that step, and no other', async () => {
    const there = sentBack();
    fail(there, 'brew');
    await refuses(there, ['skip', '100'], /review/i);
    const elsewhere = sentBack();
    fail(elsewhere, 'plan');
    await accepts(elsewhere, ['skip', '100']);
  });

  it('once it sent the batch back refuses a rewind to or before that step only', async () => {
    for (const step of ['plan', 'brew']) {
      const store = sentBack();
      fail(store, 'tidy');
      await refuses(store, rewindTo(step), /review/i);
    }
    const later = sentBack();
    fail(later, 'tidy');
    await accepts(later, rewindTo('taste'));
  });

  it('takes a retry at its own stop, which goes back for the same reviews', async () => {
    // With the pull request open, so the engine itself would take a skip of the step.
    const atOwnStop = (): EventStore => {
      const store = storeOf();
      const attempt = { batchId: 'b1', stepId: 'open', attempt: 1 };
      append(store, [
        eventBuilders['step.scheduled']({ ...attempt, deadlineAt: at }),
        eventBuilders['step.started']({ ...attempt, at }),
        pushed('b1', firstHead),
        eventBuilders['effect.applied']({
          key: JSON.stringify(['b1', 'pull_request']),
          result: fixPullRequest,
        }),
        eventBuilders['step.finished']({
          ...attempt,
          at,
          outcome: succeeded({ pullRequest: fixPullRequest }),
        }),
      ]);
      reviewsRead(store);
      reviewStop(store);
      return store;
    };
    await refuses(atOwnStop(), ['skip', '100'], /review/i);
    await accepts(atOwnStop(), ['retry', '100']);
  });

  it("once it sent the batch back still refuses moving past the pull request step's stop", async () => {
    const store = sentBack();
    // With the pull request open, so the engine itself would take a skip of the step.
    append(store, [
      pushed('b1', firstHead),
      eventBuilders['effect.applied']({
        key: JSON.stringify(['b1', 'pull_request']),
        result: fixPullRequest,
      }),
    ]);
    fail(store, 'open');
    await refuses(store, ['skip', '100'], /review/i);
  });

  it('read again holds no work done since it was first read', async () => {
    const store = storeOf(history({ end: BREW_TIP }));
    reviewsRead(store);
    ran(store, 'tidy', succeeded(), { from: BREW_TIP, tip: TIP });
    reviewsRead(store);
    fail(store, 'tidy');
    await accepts(store, rewindTo('tidy', BREW_TIP));
  });

  it('refuses nothing when the record names no review of a person of the Brewery', async () => {
    const store = storeOf();
    reviewsRead(store, []);
    fail(store, 'brew');
    await accepts(store, ['cancel', '100']);
  });
});

describe('a recipe label on a batch not yet routed', () => {
  const ordered = eventBuilders['batch.ordered']({
    batchId: 'b1',
    order: { issue: 100 },
    routeBy: at,
  });
  const unrouted: Readonly<Record<string, readonly Event[]>> = {
    Ordered: [ordered],
    'Stuck at routing': [
      ordered,
      eventBuilders['batch.stuck']({
        batchId: 'b1',
        reason: { kind: 'routing', deadlineAt: at },
        options: ['retry', 'recipe', 'cancel'],
        at,
      }),
    ],
  };
  const commands = [
    ['cancel', '100'],
    ['recipe', '100', 'nip', 'smaller'],
  ];

  /** Each command is refused for the labels `read` gives of the issue, and records nothing. */
  const refusedFor = async (read: () => Promise<readonly string[]>): Promise<void> => {
    for (const events of Object.values(unrouted)) {
      for (const args of commands) {
        const store = storeOf(events);
        const count = eventsOf(store).length;
        const issues: number[] = [];
        const result = await barkeeper(store, args, {
          orderLabels: (order) => {
            issues.push(order.issue);
            return read();
          },
        });
        assert.notEqual(result.exitCode, 0, result.stdout);
        assert.match(result.stderr, /label/i);
        assert.equal(eventsOf(store).length, count);
        assert.deepEqual(issues, [100]);
      }
    }
  };

  it('refuses end and another recipe', async () => {
    await refusedFor(async () => ['bug', 'recipe:nip']);
  });

  it('refuses them for a label that names the version of a recipe: regression test', async () => {
    await refusedFor(async () => ['bug', 'recipe:project/nip']);
  });

  it('is taken to be there when the labels cannot be read', async () => {
    await refusedFor(() => Promise.reject(new Error('gh: could not connect')));
  });

  it('is what refuses them: with no recipe label both are accepted', async () => {
    for (const events of Object.values(unrouted)) {
      for (const args of commands) {
        await accepts(storeOf(events), args, { orderLabels: async () => ['bug'] });
      }
    }
  });
});

describe('the children of a parallel group', () => {
  const group = (): EventStore => {
    const stepped = (stepId: string, from: string, tip: string): Event[] =>
      attemptEvents(stepId, 1, succeeded(), { from, tip });
    return storeOf([
      eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 }, routeBy: at }),
      recipeChosenBy.router({ batchId: 'b1', recipe: 'grouped' }),
      ...stepped('plan', START, PLAN_TIP),
      ...stepped('taste', PLAN_TIP, PLAN_TIP),
      ...stepped('smell', PLAN_TIP, PLAN_TIP),
      ...stepped('tidy', PLAN_TIP, TIP),
    ]);
  };
  const retriedAtTaste = (): EventStore => {
    const store = group();
    fail(store, 'taste');
    issue(store, { kind: 'retry', batchId: 'b1', ...PERSON });
    return store;
  };

  it('count as one step: what a person decided at one stands for the others', async () => {
    const past = retriedAtTaste();
    fail(past, 'smell');
    await refuses(past, ['skip', '100'], /retr/i);
    const back = retriedAtTaste();
    fail(back, 'tidy');
    await refuses(back, rewindTo('smell'), /retr/i);
    const fixed = group();
    findings(fixed, 'taste');
    issue(fixed, {
      kind: 'answer',
      batchId: 'b1',
      answers: [],
      findings: { fix: 'all', ignore: [] },
      ...PERSON,
    });
    fail(fixed, 'smell');
    await refuses(fixed, ['skip', '100'], /fix/i);
  });
});

describe('a rewind after a decision whose row refuses going back', () => {
  /** Skipped at taste with the work up to BREW_TIP; then more work up to TIP, and a brew on it. */
  const worked = (): EventStore => {
    const store = storeOf(history({ end: BREW_TIP }));
    fail(store, 'taste');
    issue(store, { kind: 'skip', batchId: 'b1', ...PERSON });
    ran(store, 'tidy', succeeded(), { from: BREW_TIP, tip: TIP });
    ran(store, 'brew', succeeded(), { from: TIP, tip: TIP });
    return store;
  };
  const stuck = (): EventStore => {
    const store = worked();
    fail(store, 'tidy');
    return store;
  };

  it('refuses a commit that lacks work held at that decision', async () => {
    await refuses(stuck(), rewindTo('tidy', PLAN_TIP), /skip/i);
    await accepts(stuck(), rewindTo('tidy', BREW_TIP));
    await accepts(stuck(), rewindTo('tidy', TIP));
  });

  it('refuses when git cannot tell whether a commit holds that work', async () => {
    await refuses(stuck(), rewindTo('tidy', TIP), /skip/i, {
      firstParentLine: async () => ({ refused: 'acme/api: git could not read the line' }),
    });
  });

  it('measures from the latest such decision', async () => {
    const retried = (): EventStore => {
      const store = worked();
      fail(store, 'brew');
      issue(store, { kind: 'retry', batchId: 'b1', ...PERSON });
      fail(store, 'tidy');
      return store;
    };
    await refuses(retried(), rewindTo('tidy', BREW_TIP), /retr/i);
    await accepts(retried(), rewindTo('tidy', TIP));
  });

  it('measures from the commits a person rewound to', async () => {
    const store = storeOf();
    fail(store, 'brew');
    issue(store, {
      kind: 'rewind',
      batchId: 'b1',
      toStepId: 'brew',
      shas: { 'acme/api': BREW_TIP },
      ...PERSON,
    });
    fail(store, 'tidy');
    await accepts(store, rewindTo('tidy', BREW_TIP));
  });

  it('measures from no later decision whose row takes going back', async () => {
    const store = storeOf(history({ end: BREW_TIP }));
    fail(store, 'taste');
    issue(store, { kind: 'skip', batchId: 'b1', ...PERSON });
    ran(store, 'tidy', succeeded(), { from: BREW_TIP, tip: TIP });
    issue(store, { kind: 'pause', order: { issue: 100 }, ...PERSON });
    fail(store, 'tidy');
    await accepts(store, rewindTo('tidy', BREW_TIP));
  });
});
