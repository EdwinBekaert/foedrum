// A step that chooses a verdict (ADR 1730): the check of a bug report that says it does not stand
// stops with its verdict and evidence, `foedrum answer <n> brew` goes on to the step after with the
// note it was given, and `foedrum answer <n> close` records the close and puts the batch on tap with
// no pull request. Through decide, the fold, the event and `foedrum answer`; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runCli } from '../../src/cli/run.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { worktreeClaims } from '../../src/engine/worktree-claims.ts';
import { Event, type StuckOption } from '../../src/schemas/events.ts';
import type { Question } from '../../src/schemas/step-outcome.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';

const at = '2026-10-15T12:00:00.000Z';
const evidence = [
  'Brewery order #212 built the fix and its pull request merged',
  'src/engine/decide.ts:1919 refuses the input the report sends',
];
const asked: Question = {
  q: 'Close the report as fixed on main, or brew it anyway?',
  options: ['close', 'brew'],
  recommended: 'close',
  whyBlocking: 'Closing comments on the report in public, so a person decides',
  verdict: 'fixed_on_main',
  evidence,
};
const note = 'The report names a second endpoint, which main still lacks';
const by = { by: 'octocat', via: 'comment' } as const;
const options: StuckOption[] = ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'];

const recipes = fakeRecipes({
  report: fakeRecipe({
    steps: ['read', 'check', 'act'],
    verdicts: ['check'],
    routes: { act: { findings: 'check' } },
  }),
  // A recipe that goes on tap only with the pull request its last step opens.
  opens: fakeRecipe({
    steps: ['check', 'act', 'open'],
    verdicts: ['check'],
    actions: { open: 'openPullRequest' },
  }),
  plain: fakeRecipe({ steps: ['plan', 'implement'] }),
});
const context: Context = { now: new Date(at), reminderMs: 48 * hour, routingMs: hour, recipes };

/**
 * The events of a batch Stuck at the first attempt of `stepId` on `question`: a claimed batch
 * of acme/api#100 when `repo` is given, a Brewery issue 100's batch otherwise.
 */
const stoppedAt = (
  recipe: string,
  {
    repo,
    stepId = 'check',
    question = asked,
    attempt = 1,
  }: { repo?: string; stepId?: string; question?: Question; attempt?: number } = {},
): Event[] => {
  const batchId = repo === undefined ? '100-1' : 'api-100';
  return [
    eventBuilders['batch.ordered']({
      batchId,
      order: repo === undefined ? { issue: 100 } : { issue: 100, repo },
      routeBy: at,
    }),
    recipeChosenBy.label({ batchId, recipe, reason: 'label' }),
    eventBuilders['step.scheduled']({ batchId, stepId, attempt, deadlineAt: at }),
    eventBuilders['step.started']({ batchId, stepId, attempt, at }),
    eventBuilders['batch.stuck']({
      batchId,
      reason: { kind: 'needs_input', stepId, questions: [question], choosesVerdict: true },
      options,
      remindAt: '2026-10-17T12:00:00.000Z',
      at,
    }),
  ];
};
const batchOf = (events: readonly Event[]) => {
  const [first] = events;
  assert.ok(first?.type === 'batch.ordered');
  return first.batchId;
};

const answer = (
  events: readonly Event[],
  text: string,
  given: { note?: string } = {},
): Command => ({
  kind: 'answer',
  batchId: batchOf(events),
  ...by,
  answers: [{ q: asked.q, answer: text }],
  ...given,
});
const decided = (events: readonly Event[], command: Command): Event[] => {
  const decision = decide(fold([...events]), command, context);
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  return decision.kind === 'accepted' ? [...decision.events] : [];
};
const refused = (events: readonly Event[], command: Command): string => {
  const decision = decide(fold([...events]), command, context);
  assert.equal(decision.kind, 'refused', JSON.stringify(decision));
  return decision.kind === 'refused' ? decision.reason : '';
};
const scheduledOf = (events: readonly Event[]): string[] =>
  events.flatMap((event) =>
    event.type === 'step.scheduled' ? [`${event.stepId}#${event.attempt}`] : [],
  );
const resumedOf = (events: readonly Event[]) => {
  const resumed = events.find((event) => event.type === 'batch.resumed');
  assert.ok(resumed?.type === 'batch.resumed', 'no batch.resumed');
  return resumed;
};

/**
 * The check ran again after a round back from `act`, and stopped again on `question`. With
 * `committed`, `act` ran in a worktree of acme/api and ended on the commit it made.
 */
const askedAgain = (
  recipe: string,
  question: Question,
  fields: { repo?: string; committed?: { base: string; tip: string } } = {},
): Event[] => {
  const { committed, ...stopping } = fields;
  const first = stoppedAt(recipe, stopping);
  const batchId = batchOf(first);
  const again = (attempt: number, stepId: string) => ({ batchId, stepId, attempt });
  const worktree =
    committed === undefined
      ? {}
      : {
          worktree: {
            repo: 'acme/api',
            path: `/work/acme.api/attempts/${batchId}/act/1`,
            branch: `foedrum/${batchId}/act/1`,
            commit: committed.base,
          },
        };
  return [
    ...first,
    eventBuilders['input.received']({
      batchId,
      stepId: 'check',
      answers: [{ q: asked.q, answer: 'brew' }],
    }),
    eventBuilders['batch.resumed']({ batchId, action: 'answer' }),
    eventBuilders['step.scheduled']({ ...again(1, 'act'), deadlineAt: at }),
    eventBuilders['step.started']({ ...again(1, 'act'), at, ...worktree }),
    eventBuilders['step.finished']({
      ...again(1, 'act'),
      at,
      ...(committed === undefined ? {} : { tip: committed.tip }),
    }),
    eventBuilders['step.scheduled']({
      ...again(2, 'check'),
      deadlineAt: at,
      route: { from: 'act', why: 'findings' },
    }),
    eventBuilders['step.started']({ ...again(2, 'check'), at }),
    eventBuilders['batch.stuck']({
      batchId,
      reason: { kind: 'needs_input', stepId: 'check', questions: [question], choosesVerdict: true },
      options,
      remindAt: '2026-10-17T12:00:00.000Z',
      at,
    }),
  ];
};

describe('the Stuck reason of a step that chooses a verdict (ADR 1730)', () => {
  const stuckBy = (recipe: string, stepId: string, question: Question = asked) => {
    const before = stoppedAt(recipe, { stepId, question }).slice(0, -1);
    const decision = decide(
      fold(before),
      {
        kind: 'finish',
        batchId: '100-1',
        stepId,
        attempt: 1,
        ending: { kind: 'needs_input', questions: [question] },
      },
      context,
    );
    const stuck = decision.kind === 'accepted' ? decision.events.at(-1) : undefined;
    return stuck?.type === 'batch.stuck' ? stuck.reason : undefined;
  };

  it('is marked as a verdict when the step that asked chooses a verdict', () => {
    assert.deepEqual(stuckBy('report', 'check'), {
      kind: 'needs_input',
      stepId: 'check',
      questions: [asked],
      choosesVerdict: true,
    });
  });

  it('is not marked when the step that asked chooses nothing: regression test', () => {
    const ordinary = { ...asked, options: ['yes', 'no'], recommended: 'yes' };
    assert.deepEqual(stuckBy('plain', 'plan', ordinary), {
      kind: 'needs_input',
      stepId: 'plan',
      questions: [ordinary],
    });
  });

  it('is marked again when the step asks again after a rewind past it', () => {
    // The check ran after a read, which the rewind goes back to.
    const [ordered, chosen, ...asking] = stoppedAt('report');
    const reading = { batchId: '100-1', stepId: 'read', attempt: 1 };
    const stopped = [
      ordered,
      chosen,
      eventBuilders['step.scheduled']({ ...reading, deadlineAt: at }),
      eventBuilders['step.started']({ ...reading, at }),
      eventBuilders['step.finished']({ ...reading, at }),
      ...asking,
    ] as Event[];
    const rewound = decided(stopped, {
      kind: 'rewind',
      batchId: '100-1',
      ...by,
      toStepId: 'read',
      shas: { 'acme/web': 'c'.repeat(40) },
    });
    const events = [
      ...stopped,
      ...rewound,
      eventBuilders['step.started']({ batchId: '100-1', stepId: 'read', attempt: 2, at }),
      eventBuilders['step.finished']({ batchId: '100-1', stepId: 'read', attempt: 2, at }),
      eventBuilders['step.scheduled']({
        batchId: '100-1',
        stepId: 'check',
        attempt: 2,
        deadlineAt: at,
      }),
      eventBuilders['step.started']({ batchId: '100-1', stepId: 'check', attempt: 2, at }),
    ];
    const decision = decide(
      fold(events),
      {
        kind: 'finish',
        batchId: '100-1',
        stepId: 'check',
        attempt: 2,
        ending: { kind: 'needs_input', questions: [asked] },
      },
      context,
    );
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    const stuck = decision.kind === 'accepted' ? decision.events.at(-1) : undefined;
    assert.ok(stuck?.type === 'batch.stuck', JSON.stringify(stuck));
    assert.deepEqual(stuck.reason, {
      kind: 'needs_input',
      stepId: 'check',
      questions: [asked],
      choosesVerdict: true,
    });
  });

  it('takes a retry as it takes one at any stop: the step runs again: regression test', () => {
    const events = decided(stoppedAt('report'), {
      kind: 'retry',
      batchId: '100-1',
      ...by,
    });
    assert.deepEqual(scheduledOf(events), ['check#2']);
  });
});

describe('decide answer: brew, the answer that goes on to the step after (ADR 1730)', () => {
  const stopped = stoppedAt('report');

  it('goes on to the step after, as an accepted proposal does, recording the answer at the step that asked', () => {
    const events = decided(stopped, answer(stopped, 'brew'));
    assert.deepEqual(scheduledOf(events), ['act#1']);
    const received = events.find((event) => event.type === 'input.received');
    assert.ok(received?.type === 'input.received');
    assert.equal(received.stepId, 'check');
    assert.deepEqual(received.answers, [{ q: asked.q, answer: 'brew' }]);
    assert.equal(resumedOf(events).closed, undefined);
  });

  it("gives the step after's attempt the note", () => {
    const events = decided(stopped, answer(stopped, 'brew', { note }));
    assert.equal(resumedOf(events).note, note);
    const batch = fold([...stopped, ...events]).batches.get('100-1');
    assert.deepEqual(batch?.answerNote, { note, for: { stepId: 'act', attempt: 1 } });
  });

  it('records no note when it was given none', () => {
    const events = decided(stopped, answer(stopped, 'brew'));
    assert.deepEqual(scheduledOf(events), ['act#1']);
    assert.equal(resumedOf(events).note, undefined);
    assert.equal(fold([...stopped, ...events]).batches.get('100-1')?.answerNote, undefined);
  });

  it('goes on after a route back to the step, to the attempt after the one it already had', () => {
    const again = askedAgain('report', { ...asked, verdict: 'duplicate' });
    const events = decided(again, answer(again, 'brew', { note }));
    assert.deepEqual(scheduledOf(events), ['act#2']);
    const batch = fold([...again, ...events]).batches.get('100-1');
    assert.deepEqual(batch?.answerNote, { note, for: { stepId: 'act', attempt: 2 } });
    // The answer adds no round to the route back from act: the rounds counted before it stand.
    const report = recipes.find('report');
    const before = fold(again).batches.get('100-1');
    assert.ok(report !== undefined && before !== undefined && batch !== undefined);
    assert.equal(report.rounds(batch, 'act', 'findings'), report.rounds(before, 'act', 'findings'));
  });
});

describe('decide answer: close, the answer that ends the batch on tap with no pull request (ADR 1730)', () => {
  const claimed = stoppedAt('report', { repo: 'acme/api' });

  it('records the close with its verdict and evidence, then puts the batch on tap with no pull request', () => {
    const events = decided(claimed, answer(claimed, 'close'));
    assert.deepEqual(
      events.map(({ type }) => type),
      ['input.received', 'batch.resumed', 'batch.on_tap'],
    );
    assert.deepEqual(resumedOf(events).closed, { verdict: 'fixed_on_main', evidence });
    const tap = events.at(-1);
    assert.ok(tap?.type === 'batch.on_tap');
    assert.deepEqual(tap.pullRequests, []);
    assert.deepEqual(scheduledOf(events), []);
  });

  it('records who closed it and from where, on the folded batch, on tap', () => {
    const events = decided(claimed, answer(claimed, 'close'));
    const batch = fold([...claimed, ...events]).batches.get('api-100');
    assert.deepEqual(batch?.lane, { kind: 'on_tap', pullRequests: [] });
    assert.deepEqual(batch?.closed, {
      verdict: 'fixed_on_main',
      evidence,
      by: 'octocat',
      via: 'comment',
    });
  });

  it("goes on tap with no pull request whatever the recipe's openPullRequest says", () => {
    const opening = stoppedAt('opens', { repo: 'acme/api' });
    const events = decided(opening, answer(opening, 'close'));
    const tap = events.at(-1);
    assert.ok(tap?.type === 'batch.on_tap', JSON.stringify(events));
    assert.deepEqual(tap.pullRequests, []);
    assert.deepEqual(scheduledOf(events), []);
  });

  it('closes after a later step committed with the verdict of the latest stop, ending on tap and not cancelled', () => {
    const again = askedAgain('report', { ...asked, verdict: 'duplicate' }, { repo: 'acme/api' });
    const events = decided(again, answer(again, 'close'));
    assert.deepEqual(resumedOf(events).closed, { verdict: 'duplicate', evidence });
    assert.deepEqual(
      events.map(({ type }) => type),
      ['input.received', 'batch.resumed', 'batch.on_tap'],
    );
  });

  it('keeps the branch of the step that committed, which no push recorded, once the batch is on tap (ADR 0084)', () => {
    const base = 'a'.repeat(40);
    const again = askedAgain(
      'report',
      { ...asked, verdict: 'duplicate' },
      { repo: 'acme/api', committed: { base, tip: 'b'.repeat(40) } },
    );
    const events = decided(again, answer(again, 'close'));
    const state = fold([...again, ...events]);
    const batch = state.batches.get('api-100');
    assert.deepEqual(batch?.lane, { kind: 'on_tap', pullRequests: [] });
    assert.deepEqual(batch?.taskTree, {
      kind: 'attempt',
      stepId: 'act',
      attempt: 1,
      repo: 'acme/api',
    });
    assert.deepEqual(
      worktreeClaims(state, []).unpushed,
      new Map([['foedrum/api-100/act/1', base]]),
    );
  });

  it('takes no note, naming the line to type', () => {
    const reason = refused(claimed, answer(claimed, 'close', { note }));
    assert.match(reason, /no --note/);
    assert.match(reason, /foedrum answer \S+ close\b/);
  });

  it('is refused on a batch that is no claimed order, with the line that says to cancel instead', () => {
    const own = stoppedAt('report');
    assert.match(refused(own, answer(own, 'close')), /foedrum cancel 100\b/);
  });
});

describe('decide answer: a word that is neither brew nor close (ADR 1730)', () => {
  const stopped = stoppedAt('report');

  for (const word of ['maybe', 'Close', 'close it', 'stop', '1']) {
    it(`refuses ${JSON.stringify(word)}, naming it and the lines to type`, () => {
      const reason = refused(stopped, answer(stopped, word));
      assert.ok(reason.includes(word), reason);
      assert.ok(reason.includes('foedrum answer 100 brew [--note "<text>"]'), reason);
      assert.ok(reason.includes('foedrum answer 100 close'), reason);
    });
  }

  it('still has the batch Stuck at the verdict after a refusal, so the next answer is read', () => {
    const decision = decide(fold([...stopped]), answer(stopped, 'maybe'), context);
    assert.equal(decision.kind, 'refused');
    assert.deepEqual(scheduledOf(decided(stopped, answer(stopped, 'brew'))), ['act#1']);
  });
});

describe('batch.resumed: the close of an answer (ADR 1730)', () => {
  it('refuses a close on anything but an answer, naming why', () => {
    const closed = { verdict: 'not_a_bug', evidence };
    const answered = Event.safeParse({
      ...eventBuilders['batch.resumed']({ action: 'answer' }),
      closed,
    });
    assert.ok(answered.success, JSON.stringify(answered.error?.issues));
    const result = Event.safeParse({
      ...eventBuilders['batch.resumed']({ action: 'retry' }),
      closed,
    });
    assert.equal(result.success, false);
    assert.match(JSON.stringify(result.error?.issues), /Only an answer takes closed/);
  });
});

describe('foedrum answer: brew and close at a verdict (ADR 1730)', () => {
  const seeded = () => {
    const store = openSqliteEventStore(':memory:');
    store.withTransaction((tx) => {
      for (const event of stoppedAt('report')) tx.append(event);
    });
    return store;
  };
  const run = async (argv: string[]) => {
    const store = seeded();
    try {
      const before = store.lastEventId();
      const result = await runCli(argv, storeCliContext(store, recipes));
      const events = store.eventsAfter(before).map(({ event }) => event);
      return { result, events };
    } finally {
      store.close();
    }
  };

  it('brew goes on to the step after', async () => {
    const { result, events } = await run(['answer', '100', 'brew']);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(scheduledOf(events), ['act#1']);
  });

  it('brew --note gives the note to the step after', async () => {
    const { result, events } = await run(['answer', '100', 'brew', '--note', note]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(resumedOf(events).note, note);
    assert.deepEqual(scheduledOf(events), ['act#1']);
  });

  it('close on a batch that is no claimed order is refused, saying to cancel instead, and appends nothing', async () => {
    const { result, events } = await run(['answer', '100', 'close']);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /foedrum cancel 100\b/);
    assert.deepEqual(events, []);
  });

  it('a wrong word is refused with the lines to type, and appends nothing', async () => {
    const { result, events } = await run(['answer', '100', 'maybe']);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, '');
    assert.ok(result.stderr.includes('foedrum answer 100 brew [--note "<text>"]'), result.stderr);
    assert.ok(result.stderr.includes('foedrum answer 100 close'), result.stderr);
    assert.deepEqual(events, []);
  });
});
