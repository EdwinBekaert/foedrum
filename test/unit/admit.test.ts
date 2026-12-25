import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { admit } from '../../src/engine/admit.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { emptyState, fold, type Lane } from '../../src/engine/fold.ts';
import type { Event, StuckReason } from '../../src/schemas/events.ts';
import {
  commandRefusedEvent,
  eventBuilders,
  recipeChosenBy,
  rightGrantedEvent,
  rightRevokedEvent,
} from '../helpers/events.ts';
import { answeredStop, posted, stopped, tasting } from '../helpers/guest-rounds.ts';
import {
  checksFinished,
  firstHead,
  fixPullRequest,
  fixRound,
  OPEN,
  openedOnTap,
  secondHead,
} from '../helpers/open-pull-request.ts';

const deadlineAt = '2026-10-15T10:00:00.000Z';
const remindAt = '2026-10-17T10:00:00.000Z';
const pullRequest = 'https://github.com/acme/api/pull/7';
const question = {
  q: 'Keep the v1 endpoint?',
  options: ['keep', 'remove'],
  recommended: 'keep',
  whyBlocking: 'Removing it breaks the mobile app',
};
const ordered: Event = eventBuilders['batch.ordered']({
  batchId: 'b1',
  order: { issue: 100 },
  routeBy: '2026-12-31T00:00:00.000Z',
});
const chosen: Event = recipeChosenBy.label({
  batchId: 'b1',
  recipe: 'pint',
  reason: 'feature label',
});
const attempt = { batchId: 'b1', stepId: 'plan', attempt: 1 };
const scheduled: Event = eventBuilders['step.scheduled']({ ...attempt, deadlineAt });
const started: Event = eventBuilders['step.started']({
  at: '2026-10-15T12:00:00.000Z',
  ...attempt,
});
const succeeded: Event = eventBuilders['step.finished']({
  at: '2026-10-15T12:00:00.000Z',
  ...attempt,
  outcome: { kind: 'succeeded', output: null },
});
const stuck: Event = eventBuilders['batch.stuck']({
  at: '2026-10-15T12:00:00.000Z',
  batchId: 'b1',
  reason: { kind: 'needs_input', stepId: 'plan', questions: [question] },
  options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
  remindAt,
});
const waiting: Event = eventBuilders['batch.waiting']({
  batchId: 'b1',
  on: { kind: 'merge', pullRequest },
  remindAt,
});
const onTap: Event = eventBuilders['batch.on_tap']({
  batchId: 'b1',
  pullRequests: [pullRequest],
});
const cancelled: Event = eventBuilders['batch.cancelled']({
  at: '2026-10-15T12:00:00.000Z',
  batchId: 'b1',
  by: 'octocat',
  via: 'plugin',
});
const resumed: Event = eventBuilders['batch.resumed']({
  batchId: 'b1',
  by: 'octocat',
  via: 'plugin',
  action: 'retry',
});
const rewound: Event = eventBuilders['batch.rewound']({
  batchId: 'b1',
  toStepId: 'plan',
  by: 'octocat',
  via: 'plugin',
  shas: { 'acme/api': 'a'.repeat(40) },
});
const answered: Event = eventBuilders['input.received']({
  batchId: 'b1',
  stepId: 'plan',
  by: 'octocat',
  via: 'comment',
  answers: [{ q: question.q, answer: 'keep' }],
});

/** A log that leaves batch b1 in each lane. */
const lanes: Record<Lane['kind'], Event[]> = {
  ordered: [ordered],
  brewing: [ordered, chosen, scheduled, started],
  conditioning: [ordered, waiting],
  stuck: [ordered, chosen, scheduled, started, stuck],
  on_tap: [ordered, chosen, scheduled, started, succeeded, onTap],
  cancelled: [ordered, chosen, scheduled, started, cancelled],
};

const refused = (events: Event[], last: Event, reason: RegExp): void => {
  const decision = admit(fold(events), [last]);
  assert.equal(decision.kind, 'refused');
  assert.match(decision.kind === 'refused' ? decision.reason : '', reason);
};

describe('admit', () => {
  it('accepts events that are valid in order, and returns them', () => {
    const events = [ordered, chosen, scheduled, started, succeeded, onTap];
    assert.deepStrictEqual(admit(emptyState, events), { kind: 'accepted', events });
  });

  it('accepts nothing at all', () => {
    assert.deepStrictEqual(admit(emptyState, []), { kind: 'accepted', events: [] });
  });

  it('refuses all events when one is refused, naming its index and type', () => {
    assert.deepStrictEqual(admit(emptyState, [ordered, chosen, scheduled, scheduled]), {
      kind: 'refused',
      reason: 'event 3 (step.scheduled): attempt plan#1 of batch b1 was already scheduled',
    });
  });

  it('refuses an event its schema rejects', () => {
    const decision = admit(emptyState, [{ ...ordered, batchId: 'B1' }]);
    assert.equal(decision.kind, 'refused');
    assert.match(
      decision.kind === 'refused' ? decision.reason : '',
      /^event 0 \(batch.ordered\): .*batchId/s,
    );
  });
});

describe('admit refuses what the fold throws on', () => {
  const prKey = effectKey.encode({ batchId: 'b1', stepId: 'plan', attempt: 1, effect: 'pr' });
  const decomposed = (batchId: string, issue: number, repo = 'acme/api'): Event =>
    eventBuilders['order.decomposed']({
      batchId,
      subOrders: [{ issue, repo }],
      dependencies: [],
    });
  const bottle: Event = eventBuilders['bottle.opened']({
    bottleId: 'k1',
    repo: 'acme/api',
    subOrders: [101],
    pullRequest,
  });
  // Sub-order 101 of acme/api with a batch on tap, so only the fold refuses a second bottle k1.
  const bottled: Event[] = [
    ordered,
    decomposed('b1', 101),
    eventBuilders['batch.ordered']({
      batchId: 'b2',
      order: { issue: 101 },
      routeBy: '2026-12-31T00:00:00.000Z',
      parentBatchId: 'b1',
    }),
    { ...chosen, batchId: 'b2' },
    { ...scheduled, batchId: 'b2' },
    { ...started, batchId: 'b2' },
    { ...succeeded, batchId: 'b2' },
    { ...onTap, batchId: 'b2' },
    bottle,
  ];
  const cases: [string, Event[], Event, RegExp][] = [
    ['an event for a batch that was never ordered', [], scheduled, /batch b1 was never ordered/],
    ['a batch ordered twice', [ordered], ordered, /batch b1 was already ordered/],
    [
      'a parent batch that was never ordered',
      [],
      { ...ordered, parentBatchId: 'b0' },
      /batch b0 was never ordered/,
    ],
    [
      'an attempt started before it was scheduled',
      [ordered, chosen, scheduled],
      { ...started, attempt: 2 },
      /plan#2 .*never scheduled/,
    ],
    [
      'an attempt finished before it was started',
      [ordered, chosen, scheduled],
      succeeded,
      /plan#1 .*never started/,
    ],
    [
      'an attempt scheduled twice',
      [ordered, chosen, scheduled],
      scheduled,
      /plan#1 .*already scheduled/,
    ],
    [
      'an attempt started twice',
      [ordered, chosen, scheduled, started],
      started,
      /plan#1 .*already started/,
    ],
    [
      'an attempt finished twice',
      [ordered, chosen, scheduled, started, succeeded],
      succeeded,
      /plan#1 .*already finished/,
    ],
    [
      'input for a step that never ran',
      [
        ordered,
        chosen,
        scheduled,
        started,
        { ...stuck, reason: { kind: 'needs_input', stepId: 'tests', questions: [question] } },
      ],
      { ...answered, stepId: 'tests' },
      /step tests of batch b1 was never scheduled/,
    ],
    [
      'a sub-order that already belongs to another order',
      [
        ordered,
        eventBuilders['batch.ordered']({
          batchId: 'b2',
          order: { issue: 200 },
          routeBy: '2026-12-31T00:00:00.000Z',
        }),
        decomposed('b1', 101),
      ],
      decomposed('b2', 101),
      /sub-order 101 already belongs to order 100/,
    ],
    ['a bottle opened twice', bottled, bottle, /bottle k1 was already opened/],
    [
      'an effect applied twice',
      [ordered, scheduled, eventBuilders['effect.applied']({ key: prKey, result: { number: 7 } })],
      eventBuilders['effect.applied']({ key: prKey, result: { number: 8 } }),
      /effect \["b1","plan",1,"pr"\] was already applied/,
    ],
    [
      'an effect of an attempt that was never scheduled',
      [ordered],
      eventBuilders['effect.applied']({ key: prKey, result: { number: 7 } }),
      /attempt plan#1 of batch b1 was never scheduled/,
    ],
    [
      'a breakdown of a sub-order',
      [
        ordered,
        decomposed('b1', 101),
        eventBuilders['batch.ordered']({
          batchId: 'b2',
          order: { issue: 101 },
          routeBy: '2026-12-31T00:00:00.000Z',
          parentBatchId: 'b1',
        }),
      ],
      decomposed('b2', 300),
      /batch b2 brews sub-order 101; only an order can be decomposed/,
    ],
    [
      'an order listed as a sub-order of another order',
      [
        ordered,
        eventBuilders['batch.ordered']({
          batchId: 'b2',
          order: { issue: 200 },
          routeBy: '2026-12-31T00:00:00.000Z',
        }),
      ],
      decomposed('b1', 200),
      /issue 200 is an order, so it cannot be a sub-order/,
    ],
    [
      'an order listed as its own sub-order',
      [ordered],
      decomposed('b1', 100),
      /issue 100 is an order/,
    ],
  ];

  for (const [name, events, last, reason] of cases) {
    it(`refuses ${name}`, () => refused(events, last, reason));
  }
});

describe('admit lane rules (ADR 0025)', () => {
  // Which lanes each event that moves a batch may come from.
  const rules: [Event, Lane['kind'][]][] = [
    [chosen, ['ordered', 'conditioning', 'stuck']],
    [{ ...scheduled, stepId: 'review' }, ['ordered', 'brewing', 'conditioning']],
    [
      eventBuilders['step.skipped']({ batchId: 'b1', stepId: 'review', when: 'recipe.testFirst' }),
      ['ordered', 'brewing', 'conditioning'],
    ],
    [stuck, ['brewing', 'stuck']],
    [resumed, ['stuck']],
    [waiting, ['ordered', 'conditioning']],
    [rewound, ['stuck']],
    [onTap, ['brewing']],
    [cancelled, ['ordered', 'brewing', 'conditioning', 'stuck']],
    [answered, ['stuck']],
    [decomposed101(), ['ordered', 'brewing', 'conditioning', 'stuck']],
  ];
  for (const [event, allowed] of rules) {
    for (const [lane, events] of Object.entries(lanes)) {
      if (allowed.includes(lane as Lane['kind'])) {
        it(`accepts ${event.type} when the batch is ${lane}`, () => {
          assert.equal(admit(fold(events), [event]).kind, 'accepted');
        });
      } else {
        it(`refuses ${event.type} when the batch is ${lane}`, () => {
          refused(events, event, new RegExp(`batch b1 is ${lane}`));
        });
      }
    }
  }

  // An attempt can be scheduled or started in any lane; it starts and finishes only while brewing.
  for (const [event, events] of [
    [started, lanes.brewing.slice(0, 3)],
    [succeeded, lanes.brewing],
  ] as const) {
    it(`accepts ${event.type} when the batch is brewing`, () => {
      assert.equal(admit(fold([...events]), [event]).kind, 'accepted');
    });
    for (const [lane, prefix] of Object.entries(lanes).filter(([lane]) => lane !== 'brewing')) {
      it(`refuses ${event.type} when the batch is ${lane}`, () => {
        refused(prefix, event, new RegExp(`batch b1 is ${lane}; ${event.type} needs it brewing`));
      });
    }
  }

  it('names the lanes an event is allowed from', () => {
    refused(
      lanes.ordered,
      rewound,
      /^event 0 \(batch.rewound\): batch b1 is ordered; batch.rewound needs it stuck$/,
    );
    refused(lanes.on_tap, chosen, /needs it ordered, conditioning or stuck$/);
  });

  it('refuses a resume or rewind the Stuck batch does not offer', () => {
    const offering = (options: string[]) => [...lanes.brewing, { ...stuck, options } as Event];
    refused(offering(['answer', 'cancel']), resumed, /batch b1 does not offer retry/);
    refused(offering(['retry', 'cancel']), rewound, /batch b1 does not offer rewind/);
  });

  it('accepts answers only for the step whose questions made the batch Stuck', () => {
    const blocked: Event = {
      ...stuck,
      reason: { kind: 'blocked', stepId: 'plan', blockerKind: 'environment', summary: 'CI down' },
    };
    refused(
      [...lanes.brewing, blocked],
      answered,
      /batch b1 is not waiting for answers to step plan/,
    );
    const other: Event[] = [
      ...lanes.brewing,
      { ...scheduled, stepId: 'tests' },
      { ...started, stepId: 'tests' },
      stuck,
    ];
    refused(other, { ...answered, stepId: 'tests' }, /not waiting for answers to step tests/);
  });

  it("starts and finishes only a step's latest attempt", () => {
    const retried: Event[] = [...lanes.brewing, stuck, resumed, { ...scheduled, attempt: 2 }];
    refused(retried, succeeded, /attempt plan#1 of batch b1 is not the latest attempt of its step/);
    const twoScheduled: Event[] = [...lanes.brewing.slice(0, 3), { ...scheduled, attempt: 2 }];
    refused(
      twoScheduled,
      started,
      /attempt plan#1 of batch b1 is not the latest attempt of its step/,
    );
  });

  it('refuses a late start or finish of an attempt abandoned when the batch got Stuck (ADR 0025)', () => {
    const moved: Event[] = [
      ...lanes.brewing,
      { ...scheduled, stepId: 'tests' },
      stuck,
      resumed,
      { ...scheduled, stepId: 'review' },
    ];
    refused(moved, succeeded, /attempt plan#1 of batch b1 was abandoned when the batch got stuck/);
    refused(
      moved,
      { ...started, stepId: 'tests' },
      /attempt tests#1 of batch b1 was abandoned when the batch got stuck/,
    );
  });

  it('refuses the stopped end of an attempt once the batch is Stuck again for another reason (ADR 0302)', () => {
    const stopped = eventBuilders['batch.stuck']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: 'b1',
      reason: { kind: 'stopped', stepId: 'plan', by: 'octocat', via: 'plugin' },
      options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
      remindAt,
    });
    const end = eventBuilders['step.finished']({
      at: '2026-10-15T12:00:00.000Z',
      ...attempt,
      outcome: { kind: 'cancelled' },
      stopped: true,
    });
    // The stop's own end is admitted; once the stuck batch is stuck on a question, it is not.
    assert.equal(admit(fold([...lanes.brewing, stopped]), [end]).kind, 'accepted');
    refused([...lanes.brewing, stopped, stuck], end, /was not abandoned by a stop/);
  });

  it('refuses a rewind without commits (ADR 0025)', () => {
    refused(lanes.stuck, { ...rewound, shas: {} }, /rewind needs the commit of each repository/);
  });

  it('admits a rewind that carries its note (ADR 0470)', () => {
    const noted = { ...rewound, note: 'Plan again, and keep the v1 endpoint' };
    assert.deepStrictEqual(admit(fold(lanes.stuck), [noted]), {
      kind: 'accepted',
      events: [noted],
    });
  });

  it('admits a rewind to a step the batch never scheduled: the decider, not the fold, judges the work before it', () => {
    const toUnreached = { ...rewound, toStepId: 'tests' };
    assert.deepStrictEqual(admit(fold(lanes.stuck), [toUnreached]), {
      kind: 'accepted',
      events: [toUnreached],
    });
  });

  it('accepts a release, and an effect of an attempt, whatever the lanes', () => {
    const release = eventBuilders['release.observed']({
      repo: 'acme/lib-core',
      package: 'lib-core',
      version: '2.4.0',
    });
    const effect = eventBuilders['effect.applied']({
      key: effectKey.encode({ batchId: 'b1', stepId: 'plan', attempt: 1, effect: 'comment' }),
      result: null,
    });
    for (const [lane, events] of Object.entries(lanes)) {
      // An effect is keyed by an attempt: a batch that never scheduled one has none (I4).
      const appended: Event[] = events.includes(scheduled) ? [release, effect] : [release];
      assert.equal(admit(fold(events), appended).kind, 'accepted', lane);
    }
  });

  it('refuses a release of a repository and version already folded, in any case (ADR 0223)', () => {
    const release: Event = eventBuilders['release.observed']({
      repo: 'acme/lib-core',
      package: 'lib-core',
      version: 'v2.4.0',
    });
    refused([release], { ...release, repo: 'Acme/Lib-Core' }, /v2\.4\.0 of Acme\/Lib-Core/);
    assert.equal(admit(fold([release]), [{ ...release, version: 'v2.5.0' }]).kind, 'accepted');
    assert.equal(admit(fold([release]), [{ ...release, repo: 'acme/web' }]).kind, 'accepted');
  });

  it("refuses a repository's system map at the base commit its latest one was read at, in any case (ADR 0317)", () => {
    const entry = { publishes: [], dependsOn: [], modules: [], unreadable: [] };
    const at = (commit: string, repo = 'acme/lib-core') =>
      eventBuilders['system.mapped']({ repo, commit, entry });
    const first = at('a'.repeat(40));
    refused([first], at('a'.repeat(40), 'Acme/Lib-Core'), /map of Acme\/Lib-Core at a{40}/);
    assert.equal(admit(fold([first]), [at('b'.repeat(40))]).kind, 'accepted');
    assert.equal(admit(fold([first]), [at('a'.repeat(40), 'acme/web')]).kind, 'accepted');
    // The latest commit counts: a base moved back to an earlier commit is read again.
    const moved = at('b'.repeat(40));
    assert.equal(admit(fold([first, moved]), [first]).kind, 'accepted');
  });
});

describe('admit records the end of a pull request the batch opened or waits for (#103)', () => {
  const ended = (url = pullRequest) =>
    eventBuilders['pull_request.ended']({ batchId: 'b1', pullRequest: url, state: 'merged' });

  it('accepts the end of a pull request of a batch on tap, or of the merge it waits for', () => {
    assert.equal(admit(fold(lanes.on_tap), [ended()]).kind, 'accepted');
    assert.equal(admit(fold(lanes.conditioning), [ended()]).kind, 'accepted');
  });

  it('refuses the end of a pull request the batch did not open and does not wait for', () => {
    const other = 'https://github.com/acme/api/pull/8';
    for (const lane of ['on_tap', 'conditioning'] as const) {
      refused(
        lanes[lane],
        ended(other),
        /batch b1 neither opened nor waits for https:\/\/github.com\/acme\/api\/pull\/8/,
      );
    }
    for (const lane of ['ordered', 'brewing', 'stuck', 'cancelled'] as const) {
      refused(lanes[lane], ended(), /batch b1 neither opened nor waits for/);
    }
  });
});

describe('admit records of a claimed pull request only the checks on its head (#2113)', () => {
  const url = 'https://github.com/acme/web/pull/12';
  /** The guest tasting of acme/web#12, on tap with no pull request of its own. */
  const tasted = posted({ batchId: 'web-12', head: 'a'.repeat(40), issue: 12 });
  const of = { batchId: 'web-12', pullRequest: url };

  it('refuses every other record of the pull request a batch on tap claimed', () => {
    for (const event of [
      eventBuilders['pull_request.base_checked'](of),
      eventBuilders['pull_request.base_check_slot'](of),
      eventBuilders['pull_request.pair_checked']({
        ...of,
        other: 'https://github.com/acme/web/pull/2',
      }),
      eventBuilders['pull_request.reviews_read'](of),
      eventBuilders['pull_request.checks_rerun'](of),
    ]) {
      refused(tasted, event, /batch web-12 has no open pull request .*\/pull\/12/);
    }
  });

  it('refuses the checks of another pull request than the one the batch claimed', () => {
    const other = { batchId: 'web-12', pullRequest: 'https://github.com/acme/web/pull/99' };
    for (const event of [
      eventBuilders['pull_request.checks_pending'](other),
      eventBuilders['pull_request.checks_finished'](other),
    ]) {
      refused(tasted, event, /batch web-12 has no open pull request .*\/pull\/99/);
    }
  });

  it('refuses the checks of a claimed pull request whose batch is not on tap', () => {
    const round = { batchId: 'web-12', head: 'a'.repeat(40), issue: 12 };
    for (const events of [tasting(round), stopped(round), answeredStop(round)]) {
      for (const event of [
        eventBuilders['pull_request.checks_pending'](of),
        eventBuilders['pull_request.checks_finished'](of),
      ]) {
        refused(events, event, /batch web-12 has no open pull request .*\/pull\/12/);
      }
    }
  });

  it('refuses the checks of a claimed pull request that ended', () => {
    const ended = [...tasted, eventBuilders['pull_request.ended'](of)];
    for (const event of [
      eventBuilders['pull_request.checks_pending'](of),
      eventBuilders['pull_request.checks_finished'](of),
    ]) {
      refused(ended, event, /\/pull\/12 of batch web-12 has ended/);
    }
  });
});

describe('admit keeps a target-repository batch in its repository (ADR 0043)', () => {
  const target = (event: Event): Event => ({ ...event, batchId: 'app-101' }) as Event;
  const stuckTarget: Event[] = [
    ordered,
    decomposed101(),
    eventBuilders['batch.ordered']({
      batchId: 'app-101',
      order: { issue: 101, repo: 'acme/web' },
      routeBy: '2026-12-31T00:00:00.000Z',
    }),
    ...[chosen, scheduled, started, stuck].map(target),
  ];
  const rewind = (shas: Record<string, string>): Event => target({ ...rewound, shas });
  const sha = 'a'.repeat(40);

  it('rewinds it only to commits of its own repository, whatever sub-order shares its number', () => {
    assert.equal(admit(fold(stuckTarget), [rewind({ 'acme/web': sha })]).kind, 'accepted');
    refused(stuckTarget, rewind({ 'acme/api': sha }), /issue 101 of acme\/web writes only there/);
  });
});

function decomposed101(): Event {
  return eventBuilders['order.decomposed']({
    batchId: 'b1',
    subOrders: [{ issue: 101, repo: 'acme/api' }],
    dependencies: [],
  });
}

describe('admit routing deadlines (ADR 0032)', () => {
  const routing = eventBuilders['batch.stuck']({
    at: '2026-10-15T12:00:00.000Z',
    batchId: 'b1',
    reason: { kind: 'routing', deadlineAt: '2026-12-31T00:00:00.000Z' },
    options: ['retry', 'recipe', 'cancel'],
    remindAt,
  });
  const stuckOnRouting = [ordered, routing];
  const reordered: Event = { ...resumed, routeBy: '2027-01-01T01:00:00.000Z' };

  it('gets an Ordered batch, and only an Ordered one, Stuck on routing, never at a step', () => {
    assert.equal(admit(fold(lanes.ordered), [routing]).kind, 'accepted');
    refused(lanes.ordered, stuck, /batch b1 is ordered; batch.stuck needs it brewing or stuck/);
    refused(lanes.brewing, routing, /batch b1 is brewing; batch.stuck needs it ordered or stuck/);
    refused(lanes.conditioning, routing, /batch b1 is conditioning/);
  });

  it('reminds a batch Stuck on routing, and keeps a batch Stuck at a step there', () => {
    assert.equal(admit(fold(stuckOnRouting), [routing]).kind, 'accepted');
    refused(lanes.stuck, routing, /batch b1 is stuck at a step \(needs_input\), not on routing/);
    refused(stuckOnRouting, stuck, /batch b1 is stuck on routing, not at a step/);
  });

  it('gives a retry of a batch Stuck on routing a routing deadline, and no other resume', () => {
    assert.equal(admit(fold(stuckOnRouting), [reordered]).kind, 'accepted');
    refused(
      stuckOnRouting,
      resumed,
      /batch b1 goes back to ordered; its retry needs a routing deadline/,
    );
    refused(
      stuckOnRouting,
      { ...reordered, action: 'recipe' },
      /batch b1 goes on brewing; its recipe takes no routing deadline/,
    );
    refused(
      lanes.stuck,
      reordered,
      /batch b1 goes on brewing; its retry takes no routing deadline/,
    );
  });
});

describe('admit keeps a sub-order in its repository', () => {
  const breakdown = (repo: string) =>
    eventBuilders['order.decomposed']({
      batchId: 'b1',
      subOrders: [{ issue: 101, repo }],
      dependencies: [],
    });
  const subOrderBatch = eventBuilders['batch.ordered']({
    batchId: 'b2',
    order: { issue: 101 },
    routeBy: '2026-12-31T00:00:00.000Z',
    parentBatchId: 'b1',
  });

  it('refuses a breakdown that moves a sub-order with batches to another repository', () => {
    refused(
      [ordered, breakdown('acme/api'), subOrderBatch],
      breakdown('acme/web'),
      /sub-order 101 has batches in acme\/api, so it cannot move to acme\/web/,
    );
  });

  it('accepts a breakdown that keeps the repository of a sub-order with batches', () => {
    const events = [ordered, breakdown('acme/api'), subOrderBatch];
    assert.equal(admit(fold(events), [breakdown('acme/api')]).kind, 'accepted');
  });

  it('rewinds the batch of a sub-order only to commits of its repository (ADR 0025)', () => {
    const stuckSubOrder: Event[] = [
      ordered,
      breakdown('acme/api'),
      subOrderBatch,
      ...[chosen, scheduled, started, stuck].map((event) => ({ ...event, batchId: 'b2' }) as Event),
    ];
    const rewind = (shas: Record<string, string>): Event => ({ ...rewound, batchId: 'b2', shas });
    const sha = 'a'.repeat(40);
    assert.equal(admit(fold(stuckSubOrder), [rewind({ 'acme/api': sha })]).kind, 'accepted');
    refused(stuckSubOrder, rewind({ 'acme/web': sha }), /sub-order 101 writes only in acme\/api/);
    refused(
      stuckSubOrder,
      rewind({ 'acme/api': sha, 'acme/web': sha }),
      /sub-order 101 writes only in acme\/api/,
    );
  });

  it('accepts a breakdown that moves a sub-order without batches', () => {
    const events = [ordered, breakdown('acme/api')];
    assert.equal(admit(fold(events), [breakdown('acme/web')]).kind, 'accepted');
  });
});

describe('admit bottles only finished sub-orders of its repository (ADR 0013)', () => {
  const subOrders = eventBuilders['order.decomposed']({
    batchId: 'b1',
    subOrders: [
      { issue: 101, repo: 'acme/api' },
      { issue: 102, repo: 'acme/api' },
      { issue: 103, repo: 'acme/web' },
    ],
    dependencies: [],
  });
  // A batch for each sub-order; only 101's and 103's are on tap.
  const brew = (batchId: string, issue: number, tap: boolean): Event[] => [
    eventBuilders['batch.ordered']({
      batchId,
      order: { issue },
      routeBy: '2026-12-31T00:00:00.000Z',
      parentBatchId: 'b1',
    }),
    { ...chosen, batchId },
    { ...scheduled, batchId },
    { ...started, batchId },
    ...(tap
      ? [
          { ...succeeded, batchId },
          { ...onTap, batchId },
        ]
      : []),
  ];
  const events: Event[] = [
    ordered,
    subOrders,
    ...brew('b101', 101, true),
    ...brew('b102', 102, false),
    ...brew('b103', 103, true),
  ];
  const bottle = (repo: string, issues: number[]) =>
    eventBuilders['bottle.opened']({ bottleId: 'k1', repo, subOrders: issues, pullRequest });

  it('accepts a bottle of sub-orders of its repository with a batch on tap', () => {
    assert.equal(admit(fold(events), [bottle('acme/api', [101])]).kind, 'accepted');
  });

  it('refuses a sub-order that does not exist', () => {
    refused(events, bottle('acme/api', [101, 999]), /sub-order 999 does not exist/);
  });

  it('refuses an order listed as a sub-order', () => {
    refused(events, bottle('acme/api', [100]), /sub-order 100 does not exist/);
  });

  it('refuses a sub-order of another repository', () => {
    refused(
      events,
      bottle('acme/api', [101, 103]),
      /sub-order 103 targets acme\/web, not acme\/api/,
    );
  });

  it('refuses a sub-order without a batch on tap', () => {
    refused(events, bottle('acme/api', [101, 102]), /sub-order 102 has no batch on tap/);
  });
});

const scheduledPlan = (number: number) =>
  eventBuilders['step.scheduled']({ batchId: 'b1', stepId: 'plan', attempt: number, deadlineAt });

describe('admit sends a batch on tap back only along its pull request route (ADR 0219)', () => {
  const onTap = [...openedOnTap(), checksFinished('b1', firstHead)];
  const [sentBack = scheduledPlan(2)] = fixRound('b1', firstHead, secondHead);
  const accepted = (events: Event[], event: Event) =>
    admit(fold(events), [event]).kind === 'accepted';

  it('admits a schedule along the route of its open pull request', () => {
    assert.equal(accepted(onTap, sentBack), true);
  });

  it('refuses a schedule without that route, or of another pull request, or one that ended', () => {
    const other = 'https://github.com/acme/api/pull/13';
    const route = { from: OPEN, why: 'pull_request', pullRequest: other, head: firstHead } as const;
    const ended = eventBuilders['pull_request.ended']({
      batchId: 'b1',
      pullRequest: fixPullRequest,
      state: 'merged',
    });
    assert.equal(accepted(onTap, scheduledPlan(2)), false);
    assert.equal(accepted(onTap, { ...scheduledPlan(2), route }), false);
    assert.equal(accepted([...onTap, ended], sentBack), false);
  });

  it('admits Stuck from on tap only on its pull request', () => {
    const stuckOn = (reason: StuckReason) =>
      eventBuilders['batch.stuck']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: 'b1',
        reason,
        options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
        remindAt,
      });
    const failedPullRequest: StuckReason = {
      kind: 'pull_request_failed',
      stepId: OPEN,
      pullRequest: fixPullRequest,
      head: firstHead,
      rounds: 2,
      failed: [{ name: 'ci / test', conclusion: 'failure' }],
      more: 0,
    };
    assert.equal(accepted(onTap, stuckOn(failedPullRequest)), true);
    assert.equal(
      accepted(onTap, stuckOn({ kind: 'deadline_passed', stepId: 'plan', deadlineAt })),
      false,
    );
  });

  it('records the end of the pull request a batch brews a fix of', () => {
    const ended = eventBuilders['pull_request.ended']({
      batchId: 'b1',
      pullRequest: fixPullRequest,
      state: 'closed',
    });
    assert.equal(accepted([...onTap, sentBack], ended), true);
  });

  it('records the end of that pull request while the batch is Stuck in the fix too', () => {
    const ended = eventBuilders['pull_request.ended']({
      batchId: 'b1',
      pullRequest: fixPullRequest,
      state: 'merged',
    });
    const stuckInFix = eventBuilders['batch.stuck']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: 'b1',
      reason: { kind: 'deadline_passed', stepId: 'plan', deadlineAt },
      options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
      remindAt,
    });
    assert.equal(accepted([...onTap, sentBack, stuckInFix], ended), true);
  });
});

describe('admit the Barkeeper’s rights and refusals', () => {
  const grant = rightGrantedEvent({ kind: 'plan' });
  const revoke = rightRevokedEvent({ kind: 'plan' });
  const admitted = (events: Event[]): void => {
    const decision = admit(emptyState, events);
    assert.equal(decision.kind, 'accepted', decision.kind === 'refused' ? decision.reason : '');
  };

  it('admits a grant of a right and then its revoke', () => {
    admitted([grant, revoke]);
  });

  it('admits a grant again once the right is revoked', () => {
    admitted([grant, revoke, grant]);
  });

  it('refuses a grant of a right already held', () => {
    admitted([grant, rightGrantedEvent({ kind: 'gate' })]);
    refused([grant], rightGrantedEvent({ kind: 'plan', by: 'grace' }), /\bplan\b/);
  });

  it('refuses a revoke of a right not held', () => {
    admitted([grant, revoke]);
    refused([grant], rightRevokedEvent({ kind: 'gate' }), /\bgate\b/);
  });

  it('admits a refusal of a command of a batch', () => {
    admitted([ordered, commandRefusedEvent({ batchId: 'b1' })]);
  });

  it('refuses a refusal of a command of a batch the log does not hold', () => {
    refused([ordered], commandRefusedEvent({ batchId: 'b2' }), /batch b2 was never ordered/);
  });

  it('admits a refusal of a command of no batch', () => {
    // Left out, not set to undefined, which the schema's optional fields refuse.
    const { batchId, ...ofNoBatch } = commandRefusedEvent({
      kind: 'pause',
      command: 'continue',
    }) as Event & { batchId?: string };
    assert.equal(batchId, 'b1');
    admitted([eventBuilders['order.paused']({ by: 'ada', via: 'terminal' }), ofNoBatch as Event]);
  });
});
