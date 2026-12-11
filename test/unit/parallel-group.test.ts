// A recipe's parallel group in the state machine (ADR 0168): its children run side by side, and
// the group ends, with its verdict, once every child has ended.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event, StuckReason } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { stored } from '../helpers/stored-finding.ts';

const now = new Date('2026-10-15T12:00:00.000Z');
const inAnHour = '2026-10-15T13:00:00.000Z';
const earlier = '2026-10-15T11:00:00.000Z';
const at = '2026-10-15T12:00:00.000Z';
const remindAt = '2026-10-17T12:00:00.000Z';
const by = { by: 'octocat', via: 'comment' } as const;

// Two lenses side by side after implement; correctness blocks and goes back to implement.
const context: Context = {
  now,
  reminderMs: 48 * hour,
  routingMs: hour,
  recipes: fakeRecipes({
    flight: fakeRecipe({
      steps: ['implement', 'tasting', 'polish'],
      groups: { tasting: ['correctness', 'security'] },
      routes: { correctness: { findings: 'implement' } },
    }),
  }),
};

const succeeded = { kind: 'succeeded', output: { verdict: 'approve' } } as const;
const changes = 'the Taster asks for changes: a missing deadline';
const blockedOutcome = {
  kind: 'failed',
  retryable: false,
  reason: `blocked (findings): ${changes}`,
} as const;
const finish = (stepId: string, ending: Extract<Command, { kind: 'finish' }>['ending']) =>
  ({ kind: 'finish', batchId: 'b1', stepId, attempt: 1, ending }) as const;
const blocked = { kind: 'blocked', blockerKind: 'findings', summary: changes } as const;

/** Batch b1 with implement done, and both children of the tasting group started. */
const inGroup: Event[] = [
  eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 }, routeBy: inAnHour }),
  recipeChosenBy.label({ batchId: 'b1', recipe: 'flight', reason: 'lens label' }),
  eventBuilders['step.scheduled']({
    batchId: 'b1',
    stepId: 'implement',
    attempt: 1,
    deadlineAt: earlier,
  }),
  eventBuilders['step.started']({ at, batchId: 'b1', stepId: 'implement', attempt: 1 }),
  eventBuilders['step.finished']({
    at,
    batchId: 'b1',
    stepId: 'implement',
    attempt: 1,
    outcome: { kind: 'succeeded', output: null },
  }),
  eventBuilders['step.scheduled']({
    batchId: 'b1',
    stepId: 'correctness',
    attempt: 1,
    deadlineAt: earlier,
  }),
  eventBuilders['step.scheduled']({
    batchId: 'b1',
    stepId: 'security',
    attempt: 1,
    deadlineAt: earlier,
  }),
  eventBuilders['step.started']({ at, batchId: 'b1', stepId: 'correctness', attempt: 1 }),
  eventBuilders['step.started']({ at, batchId: 'b1', stepId: 'security', attempt: 1 }),
];

const accepts = (events: Event[], command: Command, expected: Event[], within = context): void => {
  assert.deepStrictEqual(decide(fold(events), command, within), {
    kind: 'accepted',
    events: expected,
  });
};

describe('a parallel group (ADR 0168)', () => {
  it('schedules every child at once when the batch enters the group', () => {
    const before = inGroup.slice(0, 4);
    accepts(before, finish('implement', { kind: 'succeeded', output: null }), [
      eventBuilders['step.finished']({
        at,
        batchId: 'b1',
        stepId: 'implement',
        attempt: 1,
        outcome: { kind: 'succeeded', output: null },
      }),
      eventBuilders['step.scheduled']({
        batchId: 'b1',
        stepId: 'correctness',
        attempt: 1,
        deadlineAt: inAnHour,
      }),
      eventBuilders['step.scheduled']({
        batchId: 'b1',
        stepId: 'security',
        attempt: 1,
        deadlineAt: inAnHour,
      }),
    ]);
  });

  it('waits for the other children when one succeeds', () => {
    accepts(inGroup, finish('correctness', succeeded), [
      eventBuilders['step.finished']({
        at,
        batchId: 'b1',
        stepId: 'correctness',
        attempt: 1,
        outcome: succeeded,
      }),
    ]);
  });

  it('goes on to the step after the group once every child succeeded', () => {
    const securityApproved = eventBuilders['step.finished']({
      at,
      batchId: 'b1',
      stepId: 'security',
      attempt: 1,
      outcome: succeeded,
    });
    accepts([...inGroup, securityApproved], finish('correctness', succeeded), [
      eventBuilders['step.finished']({
        at,
        batchId: 'b1',
        stepId: 'correctness',
        attempt: 1,
        outcome: succeeded,
      }),
      eventBuilders['step.scheduled']({
        batchId: 'b1',
        stepId: 'polish',
        attempt: 1,
        deadlineAt: inAnHour,
      }),
    ]);
  });

  it('waits for the other children when a blocking child asks for changes', () => {
    accepts(inGroup, finish('correctness', blocked), [
      eventBuilders['step.finished']({
        at,
        batchId: 'b1',
        stepId: 'correctness',
        attempt: 1,
        outcome: blockedOutcome,
      }),
    ]);
  });

  it("sends the batch back along a blocking child's route once the group ended", () => {
    const correctnessBlocked = eventBuilders['step.finished']({
      at,
      batchId: 'b1',
      stepId: 'correctness',
      attempt: 1,
      outcome: blockedOutcome,
    });
    accepts([...inGroup, correctnessBlocked], finish('security', succeeded), [
      eventBuilders['step.finished']({
        at,
        batchId: 'b1',
        stepId: 'security',
        attempt: 1,
        outcome: succeeded,
      }),
      eventBuilders['step.scheduled']({
        batchId: 'b1',
        stepId: 'implement',
        attempt: 2,
        deadlineAt: inAnHour,
        route: { from: 'correctness', why: 'findings' },
      }),
    ]);
  });

  it('makes the batch Stuck at once when a child is blocked by findings with no route', () => {
    accepts(inGroup, finish('security', blocked), [
      eventBuilders['step.finished']({
        at,
        batchId: 'b1',
        stepId: 'security',
        attempt: 1,
        outcome: blockedOutcome,
      }),
      eventBuilders['batch.stuck']({
        at,
        batchId: 'b1',
        reason: { kind: 'blocked', stepId: 'security', blockerKind: 'findings', summary: changes },
        options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
        remindAt,
      }),
    ]);
  });

  it('retries a failed child alone, leaving its sibling running', () => {
    const failed = { kind: 'failed', retryable: true, reason: 'out doc missing' } as const;
    accepts(inGroup, finish('security', failed), [
      eventBuilders['step.finished']({
        at,
        batchId: 'b1',
        stepId: 'security',
        attempt: 1,
        outcome: failed,
      }),
      eventBuilders['step.scheduled']({
        batchId: 'b1',
        stepId: 'security',
        attempt: 2,
        deadlineAt: inAnHour,
        retry: true,
      }),
    ]);
  });

  describe('after a child made the batch Stuck', () => {
    const question = {
      q: 'Is the cache shared?',
      options: ['yes', 'no'],
      recommended: 'yes',
      whyBlocking: 'scope',
    };
    const reason: StuckReason = {
      kind: 'needs_input',
      stepId: 'correctness',
      questions: [question],
    };
    const all = ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'] as const;
    const asked = eventBuilders['step.finished']({
      at,
      batchId: 'b1',
      stepId: 'correctness',
      attempt: 1,
      outcome: { kind: 'needs_input', questions: [question] },
    });
    const stuckOnAll = eventBuilders['batch.stuck']({
      at,
      batchId: 'b1',
      reason,
      options: [...all],
      remindAt,
    });
    const securityApproved = eventBuilders['step.finished']({
      at,
      batchId: 'b1',
      stepId: 'security',
      attempt: 1,
      outcome: succeeded,
    });
    // security was still running, so Stuck abandoned it.
    const stuck = [...inGroup, asked, stuckOnAll];

    it('a retry schedules the child and every sibling that had not ended', () => {
      accepts(stuck, { kind: 'retry', batchId: 'b1', ...by }, [
        eventBuilders['batch.resumed']({ batchId: 'b1', ...by, action: 'retry' }),
        eventBuilders['step.scheduled']({
          batchId: 'b1',
          stepId: 'correctness',
          attempt: 2,
          deadlineAt: inAnHour,
          retry: true,
        }),
        eventBuilders['step.scheduled']({
          batchId: 'b1',
          stepId: 'security',
          attempt: 2,
          deadlineAt: inAnHour,
        }),
      ]);
    });

    it('a retry leaves a sibling that had ended as it was', () => {
      const ended = [...inGroup, securityApproved, asked, stuckOnAll];
      accepts(ended, { kind: 'retry', batchId: 'b1', ...by }, [
        eventBuilders['batch.resumed']({ batchId: 'b1', ...by, action: 'retry' }),
        eventBuilders['step.scheduled']({
          batchId: 'b1',
          stepId: 'correctness',
          attempt: 2,
          deadlineAt: inAnHour,
          retry: true,
        }),
      ]);
    });

    it('an answer schedules the child and every sibling that had not ended', () => {
      const answers = [{ q: question.q, answer: 'yes' }];
      accepts(stuck, { kind: 'answer', batchId: 'b1', ...by, answers }, [
        eventBuilders['input.received']({ batchId: 'b1', stepId: 'correctness', ...by, answers }),
        eventBuilders['batch.resumed']({ batchId: 'b1', ...by, action: 'answer' }),
        eventBuilders['step.scheduled']({
          batchId: 'b1',
          stepId: 'correctness',
          attempt: 2,
          deadlineAt: inAnHour,
          answered: true,
        }),
        eventBuilders['step.scheduled']({
          batchId: 'b1',
          stepId: 'security',
          attempt: 2,
          deadlineAt: inAnHour,
        }),
      ]);
    });

    it('a skip skips the rest of the group', () => {
      accepts(stuck, { kind: 'skip', batchId: 'b1', ...by }, [
        eventBuilders['batch.resumed']({ batchId: 'b1', ...by, action: 'skip' }),
        eventBuilders['step.scheduled']({
          batchId: 'b1',
          stepId: 'polish',
          attempt: 1,
          deadlineAt: inAnHour,
        }),
      ]);
    });

    it('a rewind to a child runs the whole group again', () => {
      const shas = { 'acme/api': 'a'.repeat(40) };
      const ended = [...inGroup, securityApproved, asked, stuckOnAll];
      accepts(ended, { kind: 'rewind', batchId: 'b1', ...by, toStepId: 'correctness', shas }, [
        eventBuilders['batch.rewound']({ batchId: 'b1', toStepId: 'correctness', ...by, shas }),
        eventBuilders['step.scheduled']({
          batchId: 'b1',
          stepId: 'correctness',
          attempt: 2,
          deadlineAt: inAnHour,
        }),
        eventBuilders['step.scheduled']({
          batchId: 'b1',
          stepId: 'security',
          attempt: 2,
          deadlineAt: inAnHour,
        }),
      ]);
    });
  });

  describe('after a limit stopped a child (#1754)', () => {
    const limits: [string, StuckReason][] = [
      ['its deadline', { kind: 'deadline_passed', stepId: 'correctness', deadlineAt: earlier }],
      [
        'a hung process',
        {
          kind: 'stalled',
          stepId: 'correctness',
          lastProgressAt: earlier,
          turnsWithoutProgress: 0,
        },
      ],
    ];
    for (const [why, reason] of limits) {
      it(`a retry schedules the child and every sibling that had not ended as retries, so each resumes its session: ${why}`, () => {
        const stuck = [
          ...inGroup,
          eventBuilders['batch.stuck']({
            at,
            batchId: 'b1',
            reason,
            options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
            remindAt,
          }),
        ];
        accepts(stuck, { kind: 'retry', batchId: 'b1', ...by }, [
          eventBuilders['batch.resumed']({ batchId: 'b1', ...by, action: 'retry' }),
          eventBuilders['step.scheduled']({
            batchId: 'b1',
            stepId: 'correctness',
            attempt: 2,
            deadlineAt: inAnHour,
            retry: true,
          }),
          eventBuilders['step.scheduled']({
            batchId: 'b1',
            stepId: 'security',
            attempt: 2,
            deadlineAt: inAnHour,
            retry: true,
          }),
        ]);
      });
    }
  });

  it('refuses a rewind to the group itself, which no attempt runs', () => {
    const question = { q: 'Is it shared?', options: ['yes'], recommended: 'yes', whyBlocking: 'x' };
    const reason: StuckReason = {
      kind: 'needs_input',
      stepId: 'correctness',
      questions: [question],
    };
    const all = ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'] as const;
    const asked = eventBuilders['step.finished']({
      at,
      batchId: 'b1',
      stepId: 'correctness',
      attempt: 1,
      outcome: { kind: 'needs_input', questions: [question] },
    });
    const stuck = [
      ...inGroup,
      asked,
      eventBuilders['batch.stuck']({ at, batchId: 'b1', reason, options: [...all], remindAt }),
    ];
    const shas = { 'acme/api': 'a'.repeat(40) };
    assert.deepStrictEqual(
      decide(
        fold(stuck),
        { kind: 'rewind', batchId: 'b1', ...by, toStepId: 'tasting', shas },
        context,
      ),
      {
        kind: 'refused',
        reason:
          'step tasting is a parallel group: rewind to one of its children, which runs the whole group again (ADR 0168)',
      },
    );
  });

  it('goes back along the first blocking child in the recipe, whichever ended first', () => {
    const both: Context = {
      ...context,
      recipes: fakeRecipes({
        flight: fakeRecipe({
          steps: ['implement', 'tasting', 'polish'],
          groups: { tasting: ['correctness', 'security'] },
          routes: { correctness: { findings: 'implement' }, security: { findings: 'implement' } },
        }),
      }),
    };
    const back = eventBuilders['step.scheduled']({
      batchId: 'b1',
      stepId: 'implement',
      attempt: 2,
      deadlineAt: inAnHour,
      route: { from: 'correctness', why: 'findings' },
    });
    for (const [first, last] of [
      ['correctness', 'security'],
      ['security', 'correctness'],
    ] as const) {
      const events = [
        ...inGroup,
        eventBuilders['step.finished']({
          at,
          batchId: 'b1',
          stepId: first,
          attempt: 1,
          outcome: blockedOutcome,
        }),
      ];
      assert.deepStrictEqual(decide(fold(events), finish(last, blocked), both), {
        kind: 'accepted',
        events: [
          eventBuilders['step.finished']({
            at,
            batchId: 'b1',
            stepId: last,
            attempt: 1,
            outcome: blockedOutcome,
          }),
          back,
        ],
      });
    }
  });

  it('makes the batch Stuck on a divergence when the group gained a child the batch never scheduled', () => {
    // The recipe file changed under the batch: style joined the group after it was entered.
    const grown: Context = {
      ...context,
      recipes: fakeRecipes({
        flight: fakeRecipe({
          steps: ['implement', 'tasting', 'polish'],
          groups: { tasting: ['correctness', 'security', 'style'] },
        }),
      }),
    };
    const summary =
      'the parallel group tasting of recipe flight has a child style the batch never scheduled: its file changed under the batch';
    assert.deepStrictEqual(
      decide(
        fold([
          ...inGroup,
          eventBuilders['step.finished']({
            at,
            batchId: 'b1',
            stepId: 'security',
            attempt: 1,
            outcome: succeeded,
          }),
        ]),
        finish('correctness', succeeded),
        grown,
      ),
      {
        kind: 'accepted',
        events: [
          eventBuilders['step.finished']({
            at,
            batchId: 'b1',
            stepId: 'correctness',
            attempt: 1,
            outcome: succeeded,
          }),
          eventBuilders['batch.stuck']({
            at,
            batchId: 'b1',
            reason: { kind: 'blocked', stepId: 'style', blockerKind: 'divergence', summary },
            options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
            remindAt,
          }),
        ],
      },
    );
  });

  it('waits for the children still in flight before it is Stuck on a child it gained', () => {
    const grown: Context = {
      ...context,
      recipes: fakeRecipes({
        flight: fakeRecipe({
          steps: ['implement', 'tasting', 'polish'],
          groups: { tasting: ['correctness', 'security', 'style'] },
        }),
      }),
    };
    assert.deepStrictEqual(decide(fold(inGroup), finish('correctness', succeeded), grown), {
      kind: 'accepted',
      events: [
        eventBuilders['step.finished']({
          at,
          batchId: 'b1',
          stepId: 'correctness',
          attempt: 1,
          outcome: succeeded,
        }),
      ],
    });
  });

  it('does not leave the group while a child the recipe dropped still runs', () => {
    // The recipe file changed under the batch: security left the group while its attempt ran.
    const shrunk: Context = {
      ...context,
      recipes: fakeRecipes({
        flight: fakeRecipe({
          steps: ['implement', 'tasting', 'polish'],
          groups: { tasting: ['correctness'] },
        }),
      }),
    };
    assert.deepStrictEqual(decide(fold(inGroup), finish('correctness', succeeded), shrunk), {
      kind: 'accepted',
      events: [
        eventBuilders['step.finished']({
          at,
          batchId: 'b1',
          stepId: 'correctness',
          attempt: 1,
          outcome: succeeded,
        }),
      ],
    });
  });
});

describe("a parallel group's findings, every child's along the group's route (ADR 0354)", () => {
  // Both children route back to implement, one round in all, which security's findings used.
  const routed: Context = {
    ...context,
    recipes: fakeRecipes({
      flight: fakeRecipe({
        steps: ['implement', 'tasting', 'polish'],
        groups: { tasting: ['correctness', 'security'] },
        routes: { correctness: { findings: 'implement' }, security: { findings: 'implement' } },
        maxRounds: 1,
      }),
    }),
  };
  const found = (why: string) =>
    ({
      file: 'src/wait.ts',
      line: 3,
      severity: 'minor',
      why,
      introduced: true,
      confidence: 0.9,
    }) as const;
  const finishAgain = (stepId: string, why: string) =>
    ({
      kind: 'finish',
      batchId: 'b1',
      stepId,
      attempt: 2,
      ending: { ...blocked, findings: [found(why)] },
    }) as const;
  /** Round 1 sent back by security, implement again, and both children started in round 2. */
  const roundTwo: Event[] = [
    ...inGroup,
    eventBuilders['step.finished']({
      at,
      batchId: 'b1',
      stepId: 'correctness',
      attempt: 1,
      outcome: succeeded,
    }),
    eventBuilders['step.finished']({
      at,
      batchId: 'b1',
      stepId: 'security',
      attempt: 1,
      outcome: blockedOutcome,
    }),
    eventBuilders['step.scheduled']({
      batchId: 'b1',
      stepId: 'implement',
      attempt: 2,
      deadlineAt: earlier,
      route: { from: 'security', why: 'findings' },
    }),
    eventBuilders['step.started']({ at, batchId: 'b1', stepId: 'implement', attempt: 2 }),
    eventBuilders['step.finished']({
      at,
      batchId: 'b1',
      stepId: 'implement',
      attempt: 2,
      outcome: { kind: 'succeeded', output: null },
    }),
    eventBuilders['step.scheduled']({
      batchId: 'b1',
      stepId: 'correctness',
      attempt: 2,
      deadlineAt: earlier,
    }),
    eventBuilders['step.scheduled']({
      batchId: 'b1',
      stepId: 'security',
      attempt: 2,
      deadlineAt: earlier,
    }),
    eventBuilders['step.started']({ at, batchId: 'b1', stepId: 'correctness', attempt: 2 }),
    eventBuilders['step.started']({ at, batchId: 'b1', stepId: 'security', attempt: 2 }),
  ];
  const correctnessNit = eventBuilders['step.finished']({
    at,
    batchId: 'b1',
    stepId: 'correctness',
    attempt: 2,
    outcome: blockedOutcome,
    findings: { kept: [stored(found('a nit'))], more: 0 },
  });

  it("waits for its siblings when a child's findings come after the group's rounds ran out", () => {
    accepts(roundTwo, finishAgain('correctness', 'a nit'), [correctnessNit], routed);
  });

  it("keeps ten open findings of the round's children, counting the rest with each child's own more: regression test", () => {
    const many = (why: string) => Array.from({ length: 6 }, (_, n) => found(`${why} ${n}`));
    const events = [
      ...roundTwo,
      eventBuilders['step.finished']({
        at,
        batchId: 'b1',
        stepId: 'correctness',
        attempt: 2,
        outcome: blockedOutcome,
        findings: { kept: many('a nit').map(stored), more: 2 },
      }),
    ];
    const decision = decide(
      fold(events),
      {
        kind: 'finish',
        batchId: 'b1',
        stepId: 'security',
        attempt: 2,
        ending: { ...blocked, findings: many('a leak') },
      },
      routed,
    );
    assert.equal(decision.kind, 'accepted');
    const stuck = decision.kind === 'accepted' ? decision.events.at(-1) : undefined;
    assert.ok(stuck?.type === 'batch.stuck' && stuck.reason.kind === 'blocked');
    const roundsOut = stuck.reason.roundsOut;
    assert.deepEqual(roundsOut?.open, [
      ...many('a nit').map(stored),
      ...many('a leak').slice(0, 4).map(stored),
    ]);
    // Two of the security child's six past the ten, and the two correctness recorded no more of.
    assert.equal(roundsOut?.more, 4);
  });

  it('makes the batch Stuck once the group ended, with every child of the round open', () => {
    const events = [...roundTwo, correctnessNit];
    accepts(
      events,
      finishAgain('security', 'a leak'),
      [
        eventBuilders['step.finished']({
          at,
          batchId: 'b1',
          stepId: 'security',
          attempt: 2,
          outcome: blockedOutcome,
          findings: { kept: [stored(found('a leak'))], more: 0 },
        }),
        eventBuilders['batch.stuck']({
          at,
          batchId: 'b1',
          reason: {
            kind: 'blocked',
            stepId: 'correctness',
            blockerKind: 'findings',
            summary: changes,
            roundsOut: {
              rounds: 1,
              open: [stored(found('a nit')), stored(found('a leak'))],
              more: 0,
            },
          },
          options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
          remindAt,
        }),
      ],
      routed,
    );
  });
});

describe('a parallel group after a round back for findings, past it and after a recipe choice', () => {
  const twice: Context = {
    ...context,
    recipes: fakeRecipes({
      flight: fakeRecipe({
        steps: ['implement', 'tasting', 'polish'],
        groups: { tasting: ['correctness', 'security'] },
        routes: { correctness: { findings: 'implement' }, security: { findings: 'implement' } },
        maxRounds: 2,
      }),
    }),
  };
  /** Round 1 approved by correctness and sent back by security's findings, implement again. */
  const sentBack: Event[] = [
    ...inGroup,
    eventBuilders['step.finished']({
      at,
      batchId: 'b1',
      stepId: 'correctness',
      attempt: 1,
      outcome: succeeded,
    }),
    eventBuilders['step.finished']({
      at,
      batchId: 'b1',
      stepId: 'security',
      attempt: 1,
      outcome: blockedOutcome,
    }),
    eventBuilders['step.scheduled']({
      batchId: 'b1',
      stepId: 'implement',
      attempt: 2,
      deadlineAt: earlier,
      route: { from: 'security', why: 'findings' },
    }),
    eventBuilders['step.started']({ at, batchId: 'b1', stepId: 'implement', attempt: 2 }),
  ];

  it("goes on past the group once the child that ran again approved, the other keeping round 1's approval: regression test", () => {
    const again: Event[] = [
      ...sentBack,
      eventBuilders['step.finished']({
        at,
        batchId: 'b1',
        stepId: 'implement',
        attempt: 2,
        outcome: { kind: 'succeeded', output: null },
      }),
      eventBuilders['step.scheduled']({
        batchId: 'b1',
        stepId: 'security',
        attempt: 2,
        deadlineAt: earlier,
      }),
      eventBuilders['step.started']({ at, batchId: 'b1', stepId: 'security', attempt: 2 }),
    ];
    const command = {
      kind: 'finish',
      batchId: 'b1',
      stepId: 'security',
      attempt: 2,
      ending: succeeded,
    } as const;
    accepts(
      again,
      command,
      [
        eventBuilders['step.finished']({
          at,
          batchId: 'b1',
          stepId: 'security',
          attempt: 2,
          outcome: succeeded,
        }),
        eventBuilders['step.scheduled']({
          batchId: 'b1',
          stepId: 'polish',
          attempt: 1,
          deadlineAt: inAnHour,
        }),
      ],
      twice,
    );
  });

  it("runs the whole group again after a person's recipe choice: regression test", () => {
    const failed = { kind: 'failed', retryable: false, reason: 'the build broke' } as const;
    const reason: StuckReason = {
      kind: 'blocked',
      stepId: 'implement',
      blockerKind: 'environment',
      summary: 'the build broke',
    };
    const chosen: Event[] = [
      ...sentBack,
      eventBuilders['step.finished']({
        at,
        batchId: 'b1',
        stepId: 'implement',
        attempt: 2,
        outcome: failed,
      }),
      eventBuilders['batch.stuck']({
        at,
        batchId: 'b1',
        reason,
        options: ['retry', 'recipe', 'cancel'],
        remindAt,
      }),
      recipeChosenBy.human({ batchId: 'b1', recipe: 'flight', reason: 'once more', ...by }),
      eventBuilders['batch.resumed']({ batchId: 'b1', ...by, action: 'recipe' }),
      eventBuilders['step.scheduled']({
        batchId: 'b1',
        stepId: 'implement',
        attempt: 3,
        deadlineAt: earlier,
      }),
      eventBuilders['step.started']({ at, batchId: 'b1', stepId: 'implement', attempt: 3 }),
    ];
    const command = {
      kind: 'finish',
      batchId: 'b1',
      stepId: 'implement',
      attempt: 3,
      ending: { kind: 'succeeded', output: null },
    } as const;
    accepts(
      chosen,
      command,
      [
        eventBuilders['step.finished']({
          at,
          batchId: 'b1',
          stepId: 'implement',
          attempt: 3,
          outcome: { kind: 'succeeded', output: null },
        }),
        eventBuilders['step.scheduled']({
          batchId: 'b1',
          stepId: 'correctness',
          attempt: 2,
          deadlineAt: inAnHour,
        }),
        eventBuilders['step.scheduled']({
          batchId: 'b1',
          stepId: 'security',
          attempt: 2,
          deadlineAt: inAnHour,
        }),
      ],
      twice,
    );
  });

  it("runs the whole group again after a person's rewind to a step before it (ADR 0357)", () => {
    const failed = { kind: 'failed', retryable: false, reason: 'the build broke' } as const;
    const reason: StuckReason = {
      kind: 'blocked',
      stepId: 'implement',
      blockerKind: 'environment',
      summary: 'the build broke',
    };
    const shas = { 'acme/api': 'a'.repeat(40) };
    const rewound: Event[] = [
      ...sentBack,
      eventBuilders['step.finished']({
        at,
        batchId: 'b1',
        stepId: 'implement',
        attempt: 2,
        outcome: failed,
      }),
      eventBuilders['batch.stuck']({
        at,
        batchId: 'b1',
        reason,
        options: ['retry', 'rewind', 'cancel'],
        remindAt,
      }),
      eventBuilders['batch.rewound']({ batchId: 'b1', toStepId: 'implement', ...by, shas }),
      eventBuilders['step.scheduled']({
        batchId: 'b1',
        stepId: 'implement',
        attempt: 3,
        deadlineAt: earlier,
      }),
      eventBuilders['step.started']({ at, batchId: 'b1', stepId: 'implement', attempt: 3 }),
    ];
    const command = {
      kind: 'finish',
      batchId: 'b1',
      stepId: 'implement',
      attempt: 3,
      ending: { kind: 'succeeded', output: null },
    } as const;
    accepts(
      rewound,
      command,
      [
        eventBuilders['step.finished']({
          at,
          batchId: 'b1',
          stepId: 'implement',
          attempt: 3,
          outcome: { kind: 'succeeded', output: null },
        }),
        eventBuilders['step.scheduled']({
          batchId: 'b1',
          stepId: 'correctness',
          attempt: 2,
          deadlineAt: inAnHour,
        }),
        eventBuilders['step.scheduled']({
          batchId: 'b1',
          stepId: 'security',
          attempt: 2,
          deadlineAt: inAnHour,
        }),
      ],
      twice,
    );
  });

  it("leaves out a child after a round back from the run a rewind to a child began, its first attempt the run's: regression test", () => {
    const failed = { kind: 'failed', retryable: false, reason: 'the build broke' } as const;
    const reason: StuckReason = {
      kind: 'blocked',
      stepId: 'implement',
      blockerKind: 'environment',
      summary: 'the build broke',
    };
    const shas = { 'acme/api': 'a'.repeat(40) };
    // The rewind runs the group whole, and security's attempt is the first of the new run.
    const rewound: Event[] = [
      ...sentBack,
      eventBuilders['step.finished']({
        at,
        batchId: 'b1',
        stepId: 'implement',
        attempt: 2,
        outcome: failed,
      }),
      eventBuilders['batch.stuck']({
        at,
        batchId: 'b1',
        reason,
        options: ['retry', 'rewind', 'cancel'],
        remindAt,
      }),
      eventBuilders['batch.rewound']({ batchId: 'b1', toStepId: 'correctness', ...by, shas }),
      eventBuilders['step.scheduled']({
        batchId: 'b1',
        stepId: 'correctness',
        attempt: 2,
        deadlineAt: earlier,
      }),
      eventBuilders['step.scheduled']({
        batchId: 'b1',
        stepId: 'security',
        attempt: 2,
        deadlineAt: earlier,
      }),
      eventBuilders['step.started']({ at, batchId: 'b1', stepId: 'security', attempt: 2 }),
      eventBuilders['step.started']({ at, batchId: 'b1', stepId: 'correctness', attempt: 2 }),
      eventBuilders['step.finished']({
        at,
        batchId: 'b1',
        stepId: 'correctness',
        attempt: 2,
        outcome: succeeded,
      }),
      eventBuilders['step.finished']({
        at,
        batchId: 'b1',
        stepId: 'security',
        attempt: 2,
        outcome: blockedOutcome,
      }),
      eventBuilders['step.scheduled']({
        batchId: 'b1',
        stepId: 'implement',
        attempt: 3,
        deadlineAt: earlier,
        route: { from: 'security', why: 'findings' },
      }),
      eventBuilders['step.started']({ at, batchId: 'b1', stepId: 'implement', attempt: 3 }),
    ];
    const command = {
      kind: 'finish',
      batchId: 'b1',
      stepId: 'implement',
      attempt: 3,
      ending: { kind: 'succeeded', output: null },
    } as const;
    accepts(
      rewound,
      command,
      [
        eventBuilders['step.finished']({
          at,
          batchId: 'b1',
          stepId: 'implement',
          attempt: 3,
          outcome: { kind: 'succeeded', output: null },
        }),
        eventBuilders['step.scheduled']({
          batchId: 'b1',
          stepId: 'security',
          attempt: 3,
          deadlineAt: inAnHour,
        }),
      ],
      twice,
    );
  });
});

describe('a parallel group after a round back for findings (ADR 0357)', () => {
  // Both children route back to implement, two rounds in all.
  const within = (everyRound: readonly string[] = []): Context => ({
    ...context,
    recipes: fakeRecipes({
      flight: fakeRecipe({
        steps: ['implement', 'tasting', 'polish'],
        groups: { tasting: ['correctness', 'security'] },
        routes: { correctness: { findings: 'implement' }, security: { findings: 'implement' } },
        everyRound,
        maxRounds: 2,
      }),
    }),
  });
  const implemented = (attempt: number) =>
    ({
      kind: 'finish',
      batchId: 'b1',
      stepId: 'implement',
      attempt,
      ending: { kind: 'succeeded', output: null },
    }) as const;
  /** Round 1 approved by correctness and sent back by security's findings, implement again. */
  const sentBack: Event[] = [
    ...inGroup,
    eventBuilders['step.finished']({
      at,
      batchId: 'b1',
      stepId: 'correctness',
      attempt: 1,
      outcome: succeeded,
    }),
    eventBuilders['step.finished']({
      at,
      batchId: 'b1',
      stepId: 'security',
      attempt: 1,
      outcome: blockedOutcome,
    }),
    eventBuilders['step.scheduled']({
      batchId: 'b1',
      stepId: 'implement',
      attempt: 2,
      deadlineAt: earlier,
      route: { from: 'security', why: 'findings' },
    }),
    eventBuilders['step.started']({ at, batchId: 'b1', stepId: 'implement', attempt: 2 }),
  ];

  it('runs again only the child that had findings', () => {
    accepts(
      sentBack,
      implemented(2),
      [
        eventBuilders['step.finished']({
          at,
          batchId: 'b1',
          stepId: 'implement',
          attempt: 2,
          outcome: { kind: 'succeeded', output: null },
        }),
        eventBuilders['step.scheduled']({
          batchId: 'b1',
          stepId: 'security',
          attempt: 2,
          deadlineAt: inAnHour,
        }),
      ],
      within(),
    );
  });

  it('runs a child with everyRound again though it found nothing, and leaves out the others that found nothing', () => {
    const three: Context = {
      ...context,
      recipes: fakeRecipes({
        flight: fakeRecipe({
          steps: ['implement', 'tasting', 'polish'],
          groups: { tasting: ['correctness', 'acceptance', 'security'] },
          routes: {
            correctness: { findings: 'implement' },
            acceptance: { findings: 'implement' },
            security: { findings: 'implement' },
          },
          everyRound: ['correctness'],
          maxRounds: 2,
        }),
      }),
    };
    const back: Event[] = [
      ...inGroup.slice(0, 5),
      eventBuilders['step.scheduled']({
        batchId: 'b1',
        stepId: 'correctness',
        attempt: 1,
        deadlineAt: earlier,
      }),
      eventBuilders['step.scheduled']({
        batchId: 'b1',
        stepId: 'acceptance',
        attempt: 1,
        deadlineAt: earlier,
      }),
      eventBuilders['step.scheduled']({
        batchId: 'b1',
        stepId: 'security',
        attempt: 1,
        deadlineAt: earlier,
      }),
      eventBuilders['step.started']({ at, batchId: 'b1', stepId: 'correctness', attempt: 1 }),
      eventBuilders['step.started']({ at, batchId: 'b1', stepId: 'acceptance', attempt: 1 }),
      eventBuilders['step.started']({ at, batchId: 'b1', stepId: 'security', attempt: 1 }),
      eventBuilders['step.finished']({
        at,
        batchId: 'b1',
        stepId: 'correctness',
        attempt: 1,
        outcome: succeeded,
      }),
      eventBuilders['step.finished']({
        at,
        batchId: 'b1',
        stepId: 'acceptance',
        attempt: 1,
        outcome: succeeded,
      }),
      eventBuilders['step.finished']({
        at,
        batchId: 'b1',
        stepId: 'security',
        attempt: 1,
        outcome: blockedOutcome,
      }),
      eventBuilders['step.scheduled']({
        batchId: 'b1',
        stepId: 'implement',
        attempt: 2,
        deadlineAt: earlier,
        route: { from: 'security', why: 'findings' },
      }),
      eventBuilders['step.started']({ at, batchId: 'b1', stepId: 'implement', attempt: 2 }),
    ];
    accepts(
      back,
      implemented(2),
      [
        eventBuilders['step.finished']({
          at,
          batchId: 'b1',
          stepId: 'implement',
          attempt: 2,
          outcome: { kind: 'succeeded', output: null },
        }),
        eventBuilders['step.scheduled']({
          batchId: 'b1',
          stepId: 'correctness',
          attempt: 2,
          deadlineAt: inAnHour,
        }),
        eventBuilders['step.scheduled']({
          batchId: 'b1',
          stepId: 'security',
          attempt: 2,
          deadlineAt: inAnHour,
        }),
      ],
      three,
    );
  });

  it('leaves out a child that approved in an earlier round, in every round after', () => {
    const third: Event[] = [
      ...sentBack,
      eventBuilders['step.finished']({
        at,
        batchId: 'b1',
        stepId: 'implement',
        attempt: 2,
        outcome: { kind: 'succeeded', output: null },
      }),
      eventBuilders['step.scheduled']({
        batchId: 'b1',
        stepId: 'security',
        attempt: 2,
        deadlineAt: earlier,
      }),
      eventBuilders['step.started']({ at, batchId: 'b1', stepId: 'security', attempt: 2 }),
      eventBuilders['step.finished']({
        at,
        batchId: 'b1',
        stepId: 'security',
        attempt: 2,
        outcome: blockedOutcome,
      }),
      eventBuilders['step.scheduled']({
        batchId: 'b1',
        stepId: 'implement',
        attempt: 3,
        deadlineAt: earlier,
        route: { from: 'security', why: 'findings' },
      }),
      eventBuilders['step.started']({ at, batchId: 'b1', stepId: 'implement', attempt: 3 }),
    ];
    accepts(
      third,
      implemented(3),
      [
        eventBuilders['step.finished']({
          at,
          batchId: 'b1',
          stepId: 'implement',
          attempt: 3,
          outcome: { kind: 'succeeded', output: null },
        }),
        eventBuilders['step.scheduled']({
          batchId: 'b1',
          stepId: 'security',
          attempt: 3,
          deadlineAt: inAnHour,
        }),
      ],
      within(),
    );
  });
});
