// The panel of a pilot beside its walk (#1982): the recipes a load refuses, what a panel's answer is
// held to, how a filed order reads afterwards, and the answers that nothing goes on from, on plain
// events and fakes: no brewer runs and no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Context, decide } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import type { ChangedFile } from '../../src/engine/learning-changes.ts';
import { subOrderRows } from '../../src/engine/order-end.ts';
import { panelBoundsOf, pilotActions } from '../../src/engine/pilot-actions.ts';
import { planEntryText } from '../../src/engine/plan-comment.ts';
import { planIssueEffects } from '../../src/engine/plan-issues.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { siblingSection } from '../../src/engine/sibling-pull-requests.ts';
import type { SubIssues } from '../../src/engine/sub-issues.ts';
import type { Event, ScheduleRoute } from '../../src/schemas/events.ts';
import { MOST_SUB_ORDERS } from '../../src/schemas/events.ts';
import { pilotPanelOutDocOf } from '../../src/schemas/pilot-panel.ts';
import { z } from '../../src/schemas/zod.ts';
import { attemptEvents } from '../helpers/attempt-events.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { findingsDoc } from '../helpers/pilot-findings.ts';
import { filed, panelDoc, ran, scaledUp } from '../helpers/pilot-panel.ts';
import { scopeDoc } from '../helpers/pilot-scope.ts';
import { brewerStep, checkStep } from '../helpers/recipe-steps.ts';

const ordered = eventBuilders['batch.ordered']({ order: { issue: 13 } });
const scaled = ran('panel', 1, panelDoc({ scaleUp: [scaledUp(1)] }));
const session = { interactive: true, prompt: 'Go through them.' };

/** The load of recipe `spike`: a trial, then `step` as the panel, with `after` behind it. */
const loadedWith = (step: Record<string, unknown>, after: readonly unknown[] = []) =>
  loadRecipes({
    recipes: [
      {
        path: 'recipes/spike.jsonc',
        text: recipeText(
          'spike',
          [brewerStep('trial', 'malt'), { id: 'panel', ...step }, ...after],
          { testFirst: false },
        ),
      },
    ],
    brewers: [
      { path: 'brewers/malt.md', text: brewerText('malt') },
      {
        path: 'brewers/asker.md',
        text: brewerText('asker', { output: { doc: 'panel.md', schema: 'pilotPanel' } }),
      },
    ],
  });

describe("loading a recipe with a panel's step (#1982)", () => {
  const route = { goto: 'trial', maxRounds: 2 };

  /** What the load says of a recipe whose second step is `step`, with `after` behind it. */
  const problemsOf = (
    step: Record<string, unknown>,
    after: readonly unknown[] = [],
  ): readonly string[] => {
    const loaded = loadedWith(step, after);
    return loaded.valid ? [] : loaded.problems;
  };

  it('loads a panel step with a session and a route back', () => {
    assert.deepEqual(problemsOf({ brewer: 'asker', ...session, onSendBack: route }), []);
  });

  it('refuses an onSendBack that goes to a step after the panel', () => {
    const step = { brewer: 'asker', ...session, onSendBack: { goto: 'later', maxRounds: 2 } };
    const [problem, ...more] = problemsOf(step, [brewerStep('later', 'malt')]);
    assert.deepEqual(more, []);
    assert.match(
      problem ?? '',
      /recipes\/spike\.jsonc.*A route goes back to an earlier step.*steps\[1\]\.onSendBack\.goto/,
    );
  });

  it('refuses onSendBack on a step whose brewer does not answer as a panel', () => {
    const [problem, ...more] = problemsOf({ brewer: 'malt', onSendBack: route });
    assert.deepEqual(more, []);
    assert.match(problem ?? '', /recipes\/spike\.jsonc.*step "panel" has "onSendBack"/);
  });

  for (const [what, fields] of [
    ['without a session', { onSendBack: route }],
    ['without onSendBack', session],
    ['with onBlocked', { ...session, onSendBack: route, onBlocked: { findings: route } }],
  ] as const) {
    it(`refuses a panel step ${what}`, () => {
      const problems = problemsOf({ brewer: 'asker', ...fields });
      assert.ok(
        problems.some((each) =>
          /recipes\/spike\.jsonc.*step "panel" has the brewer "asker"/.test(each),
        ),
        problems.join('\n'),
      );
    });
  }
});

describe("the rounds of a panel's route (#1982)", () => {
  it("are counted per pass: a later step's failure gives the new pass rounds of its own", () => {
    const loaded = loadedWith(
      { brewer: 'asker', ...session, onSendBack: { goto: 'trial', maxRounds: 1 } },
      [checkStep('green', 'test', { onFail: { goto: 'trial', maxRounds: 1 } })],
    );
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    const recipe = loaded.recipes.find('spike') ?? assert.fail('no recipe spike');
    const back: ScheduleRoute = { from: 'panel', why: 'panel' };
    const failed: ScheduleRoute = { from: 'green', why: 'failed' };
    const firstPass = [
      eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 } }),
      recipeChosenBy.label({ batchId: '12-1', recipe: 'spike' }),
      ...attemptEvents('trial', 1),
      ...attemptEvents('panel', 1),
      ...attemptEvents('trial', 2, back),
      ...attemptEvents('panel', 2),
      ...attemptEvents('green', 1),
    ];
    const secondPass = [
      ...firstPass,
      ...attemptEvents('trial', 3, failed),
      ...attemptEvents('panel', 3),
    ];
    const roundsAfter = (events: readonly Event[]) => {
      const batch = fold([...events]).batches.get('12-1') ?? assert.fail('no batch 12-1');
      return {
        used: recipe.rounds(batch, 'panel', 'panel'),
        next: recipe.loopBack(batch, 'panel', 'panel'),
      };
    };
    assert.deepEqual(roundsAfter(firstPass), { used: 1, next: undefined });
    assert.deepEqual(roundsAfter(secondPass), { used: 0, next: 'trial' });
  });
});

describe("what a panel's answer may name (#1982)", () => {
  const scope = scopeDoc(['Measure route 1', 'about 5k'], ['Measure route 2', 'about 5k']);
  const approved = [
    ordered,
    ...ran('formulate', 1, scope),
    eventBuilders['batch.approved']({ stepId: 'formulate' }),
  ];

  it("is the approved scope's points, and the room its order has left", () => {
    const state = fold([...approved, ...scaled, filed(1, [14, 1])]);
    assert.deepEqual(panelBoundsOf(state, 'b1'), { points: [1, 2], room: MOST_SUB_ORDERS - 1 });
  });

  it('is no point for a batch with no approval', () => {
    const state = fold([ordered, ...ran('formulate', 1, scope)]);
    assert.deepEqual(panelBoundsOf(state, 'b1').points, []);
  });

  it('has no room in a batch of a sub-order, which is never split', () => {
    const own = eventBuilders['batch.ordered']({ batchId: '14-1', order: { issue: 14 } });
    const state = fold([ordered, ...scaled, filed(1, [14, 1]), own]);
    assert.equal(panelBoundsOf(state, '14-1').room, 0);
  });

  it('has no room in a batch without a Brewery issue', () => {
    const claimed = eventBuilders['batch.ordered']({ order: { issue: 3, repo: 'acme/web' } });
    assert.equal(panelBoundsOf(fold([claimed]), 'b1').room, 0);
  });
});

describe('a panel that scales up more points than its order has room for (#1982)', () => {
  const answer = panelDoc({ scaleUp: [scaledUp(1), scaledUp(2)] });
  const refusalsWith = (room: number) => {
    const read = pilotPanelOutDocOf(['nip'], [1, 2], room).safeParse(answer);
    return read.success ? [] : read.error.issues.map(({ path, message }) => ({ path, message }));
  };

  it('is refused at scaleUp, naming the room', () => {
    assert.deepEqual(refusalsWith(1), [
      {
        path: ['scaleUp'],
        message:
          'Scale up at most 1 of the points here: an order holds only so many sub-orders, and a sub-order is never split',
      },
    ]);
  });

  it('is accepted when they just fit', () => {
    assert.deepEqual(refusalsWith(2), []);
  });
});

describe('an order a panel filed (#1982)', () => {
  const state = fold([ordered, ...scaled, filed(1, [14, 1])]);

  it('needs refinement though its entry is marked ready', () => {
    assert.deepEqual(
      subOrderRows(state, 13).map(({ subOrder, left }) => [subOrder, left]),
      [[14, 'needs refinement']],
    );
  });

  it("gives its brewers the entry the panel's answer holds", () => {
    const origin = { batchId: 'b1', stepId: 'panel', attempt: 1, entry: 'point-1' };
    assert.match(planEntryText(state, origin), /one guard/);
  });

  /** The batch of the sub-order opened as `issue` from the panel's entry `point-<point>`. */
  const orderedFrom = (issue: number, point: number) =>
    eventBuilders['batch.ordered']({
      batchId: `${issue}-1`,
      order: { issue },
      parentBatchId: 'b1',
      plan: { batchId: 'b1', stepId: 'panel', attempt: 1, entry: `point-${point}` },
    });

  it("turns test-first off for its batch with the reason the panel's answer gave", () => {
    const reason = 'it only rewords the help text';
    const off = scaledUp(1, 'point-1', { testFirst: false, testFirstOff: reason });
    const events = [
      ordered,
      ...ran('panel', 1, panelDoc({ scaleUp: [off] })),
      filed(1, [14, 1]),
      orderedFrom(14, 1),
    ];
    assert.equal(fold(events).batches.get('14-1')?.testFirstOff, reason);
  });

  it("is named on a sibling's pull request by the title the panel's answer gave it", () => {
    const two = panelDoc({ scaleUp: [scaledUp(1), scaledUp(2)] });
    const events = [
      ordered,
      ...ran('panel', 1, two),
      filed(1, [14, 1], [15, 2]),
      orderedFrom(14, 1),
    ];
    const section = siblingSection(fold(events), '14-1', () => 'public', 'acme/brewery');
    assert.match(section ?? '', /^\d\. acme\/brewery#15: Fix point-2: not opened yet/m);
  });
});

describe('the orders of a panel still to file (#1982)', () => {
  const nothing = async (): Promise<never> => {
    throw new Error('nothing is opened here');
  };
  const subIssues: SubIssues = {
    findIssue: nothing,
    openIssue: nothing,
    subIssues: nothing,
    addSubIssue: nothing,
    blockedBy: nothing,
    addBlockedBy: nothing,
  };
  const due = (events: readonly Event[], batchId = 'b1'): number =>
    planIssueEffects({ subIssues }).due(fold([...events]), batchId).length;

  it('are due while the batch brews, and not once it is cancelled', () => {
    assert.equal(due([ordered, ...scaled]), 1);
    assert.equal(due([ordered, ...scaled, eventBuilders['batch.cancelled']({})]), 0);
  });

  it('are none for a batch the log does not hold', () => {
    assert.equal(due([ordered, ...scaled], 'b2'), 0);
  });

  it('are due though another batch filed from the same step and attempt', () => {
    const another = [
      eventBuilders['batch.ordered']({ batchId: 'b2', order: { issue: 20 } }),
      { ...filed(1, [31, 1]), batchId: 'b2' },
    ];
    assert.equal(due([ordered, ...scaled, ...another]), 1);
  });

  it('are none, with no breakdown to record, for a panel that scales nothing up', () => {
    const state = fold([ordered, ...ran('panel', 1, panelDoc({ moreTrials: [2] }))]);
    const effects = planIssueEffects({ subIssues });
    assert.deepEqual(effects.due(state, 'b1'), []);
    assert.deepEqual(effects.recorded?.(state, 'b1'), []);
  });

  /** An earlier breakdown of order 13 into the sub-orders `issues`, each touching its own file. */
  const brokenInto = (...issues: number[]) =>
    eventBuilders['order.decomposed']({
      subOrders: issues.map((issue) => ({
        issue,
        repo: 'acme/web',
        touches: [`src/${issue}.ts`],
      })),
    });

  /**
   * The state once every effect that files the panel's order after `events` is applied, as issue 21,
   * and the breakdown they call for is recorded.
   */
  const stateOnceFiled = async (events: readonly Event[]) => {
    const effects = planIssueEffects({
      subIssues: {
        ...subIssues,
        openIssue: async () => ({ number: 21, id: 9021 }),
        subIssues: async () => [],
        addSubIssue: async () => {},
      },
    });
    const log = [...events];
    for (let round = 0; round < 5; round++) {
      const state = fold(log);
      const next = effects
        .due(state, 'b1')
        .find((key) => !state.effects.has(effectKey.encode(key)));
      if (next === undefined) return fold([...log, ...(effects.recorded?.(state, 'b1') ?? [])]);
      const key = effectKey.encode(next);
      const result = await effects.target.apply(key, new AbortController().signal);
      log.push(eventBuilders['effect.applied']({ key, result: z.json().parse(result) }));
    }
    return assert.fail('an effect of the filing stays due');
  };

  it('are filed without reviving a sub-order an earlier breakdown cancelled', async () => {
    const events = [ordered, brokenInto(14, 15), brokenInto(15), ...scaled];
    const state = await stateOnceFiled(events);
    assert.deepEqual(state.orders.get(13)?.subOrders, [15, 21]);
    assert.equal(state.subOrders.get(14)?.cancelled, true);
  });

  it('are filed with the paths an earlier sub-order touches kept', async () => {
    const state = await stateOnceFiled([ordered, brokenInto(15), ...scaled]);
    assert.deepEqual(state.orders.get(13)?.subOrders, [15, 21]);
    assert.deepEqual(state.subOrders.get(15)?.touches, ['src/15.ts']);
  });

  it("are filed under their order without another order's sub-orders", async () => {
    const another = [
      eventBuilders['batch.ordered']({ batchId: 'b2', order: { issue: 20 } }),
      { ...brokenInto(31), batchId: 'b2' },
    ];
    const state = await stateOnceFiled([ordered, ...another, ...scaled]);
    assert.deepEqual(state.orders.get(13)?.subOrders, [21]);
    assert.deepEqual(state.orders.get(20)?.subOrders, [31]);
  });
});

describe('a panel whose step left the recipe before its orders were filed (#1982)', () => {
  it('leaves the batch Stuck, saying the recipe has no such step', () => {
    const loaded = loadRecipes({
      recipes: [
        {
          path: 'recipes/pilot-batch.jsonc',
          text: recipeText('pilot-batch', [brewerStep(undefined, 'malt')]),
        },
      ],
      brewers: [{ path: 'brewers/malt.md', text: brewerText('malt') }],
    });
    assert.ok(loaded.valid);
    const context: Context = {
      now: new Date('2026-10-17T12:00:00.000Z'),
      reminderMs: 48 * 3_600_000,
      routingMs: 3_600_000,
      recipes: loaded.recipes,
    };
    const events = [ordered, recipeChosenBy.label({ recipe: 'pilot-batch' }), ...scaled];
    const decision = decide(fold(events), { kind: 'record', event: filed(1, [14, 1]) }, context);
    assert.ok(decision.kind === 'accepted', JSON.stringify(decision));
    const stuck = decision.events.find(({ type }) => type === 'batch.stuck');
    assert.ok(stuck?.type === 'batch.stuck' && stuck.reason.kind === 'blocked');
    assert.equal(stuck.reason.stepId, 'panel');
    assert.equal(
      stuck.reason.summary,
      'recipe pilot-batch has no step panel any more: its file changed under the batch',
    );
  });
});

describe('the log of a pilot run again (#1982)', () => {
  const finding = (point: number, text: string) => findingsDoc([{ point, text }]);

  it('leaves out the findings of the run before and an order a later breakdown cancelled', async () => {
    const events = [
      eventBuilders['batch.ordered']({ order: { issue: 5 } }),
      ...ran('trial', 1, finding(1, 'BEFORE the choice of recipe')),
      recipeChosenBy.human({ recipe: 'pilot-batch' }),
      ...ran('trial', 2, finding(2, 'AFTER the choice of recipe')),
      ...scaled,
      filed(1, [41, 1]),
      ...ran('panel', 2, panelDoc({ scaleUp: [scaledUp(2)] })),
      filed(2, [43, 2]),
    ];
    const written: ChangedFile[] = [];
    const actions = pilotActions({
      clone: {
        base: 'main',
        push: fakeBranchPush({}),
        worktree: {
          open: async () => '/pilot',
          write: async (_path, files) => {
            written.push(...files);
          },
          read: async () => undefined,
          commit: async () => '6'.repeat(40),
        },
      },
      marks: { findComment: async () => undefined, comment: async () => 1 },
      brewery: 'acme/brewery',
      isTrial: (_state, _ref, stepId) => stepId === 'trial',
    });
    const [key] = actions.due(fold(events), { batchId: 'b1', stepId: 'log', attempt: 1 });
    assert.ok(key !== undefined, 'no effect is due');
    await actions.target.apply(effectKey.encode(key), new AbortController().signal);
    const text = written[0]?.text ?? assert.fail('no file was written');
    assert.ok(text.includes('AFTER') && !text.includes('BEFORE'), text);
    assert.deepEqual(text.match(/\[#\d+\]/g), ['[#43]']);
  });
});

describe('the log of a pilot a person rewound (#1982)', () => {
  /** A trial the panel sent back, as attempt `attempt`, up to its start. */
  const sentBack = (attempt: number): Event[] => [
    eventBuilders['step.scheduled']({
      stepId: 'trial',
      attempt,
      route: { from: 'panel', why: 'panel' },
    }),
    eventBuilders['step.started']({ stepId: 'trial', attempt }),
  ];
  const found = (attempt: number, points: Parameters<typeof findingsDoc>[0]): Event =>
    eventBuilders['step.finished']({
      stepId: 'trial',
      attempt,
      outcome: { kind: 'succeeded', output: z.json().parse(findingsDoc(points)) },
    });
  const twoTrials: readonly Event[] = [
    eventBuilders['batch.ordered']({ order: { issue: 5 } }),
    ...ran(
      'trial',
      1,
      findingsDoc([
        { point: 1, text: 'FIRST-one' },
        { point: 2, text: 'FIRST-two' },
      ]),
    ),
    ...ran('panel', 1, panelDoc({ moreTrials: [2] })),
    ...sentBack(2),
    found(2, [{ point: 2, text: 'SECOND-two' }]),
    ...ran('panel', 2, panelDoc({})),
  ];
  const rewoundTo = (toStepId: string): Event => eventBuilders['batch.rewound']({ toStepId });

  /** Which findings the file the log writes after `events` holds, by point. */
  const loggedAfter = async (events: readonly Event[]) => {
    const written: ChangedFile[] = [];
    const actions = pilotActions({
      clone: {
        base: 'main',
        push: fakeBranchPush({}),
        worktree: {
          open: async () => '/pilot',
          write: async (_path, files) => {
            written.push(...files);
          },
          read: async () => undefined,
          commit: async () => '6'.repeat(40),
        },
      },
      marks: { findComment: async () => undefined, comment: async () => 1 },
      brewery: 'acme/brewery',
      isTrial: (_state, _ref, stepId) => stepId === 'trial',
    });
    const [key] = actions.due(fold([...events]), { batchId: 'b1', stepId: 'log', attempt: 1 });
    assert.ok(key !== undefined, 'no effect is due');
    await actions.target.apply(effectKey.encode(key), new AbortController().signal);
    return written[0]?.text.match(/(FIRST|SECOND|THIRD)-\w+/g);
  };

  it('keeps the findings of every trial after a rewind to the panel', async () => {
    const events = [...twoTrials, rewoundTo('panel'), ...ran('panel', 3, panelDoc({}))];
    assert.deepEqual(await loggedAfter(events), ['FIRST-one', 'SECOND-two']);
  });

  it('keeps the findings of every trial after a rewind to the log', async () => {
    assert.deepEqual(await loggedAfter([...twoTrials, rewoundTo('log')]), [
      'FIRST-one',
      'SECOND-two',
    ]);
  });

  it('leaves out what was found before a trial run anew by a rewind to it', async () => {
    const again = ran('trial', 3, findingsDoc([{ point: 1, text: 'THIRD-one' }]));
    const events = [...twoTrials, rewoundTo('trial'), ...again];
    assert.deepEqual(await loggedAfter(events), ['THIRD-one']);
  });

  it('keeps the earlier findings when the panel after a rewind to it sends a point back', async () => {
    const events = [
      ...twoTrials,
      rewoundTo('panel'),
      ...ran('panel', 3, panelDoc({ moreTrials: [2] })),
      ...sentBack(3),
      found(3, [{ point: 2, text: 'THIRD-two' }]),
    ];
    assert.deepEqual(await loggedAfter(events), ['FIRST-one', 'THIRD-two']);
  });

  it('leaves them out still after a later rewind to the panel', async () => {
    const again = ran('trial', 3, findingsDoc([{ point: 1, text: 'THIRD-one' }]));
    const events = [...twoTrials, rewoundTo('trial'), ...again, rewoundTo('panel')];
    assert.deepEqual(await loggedAfter(events), ['THIRD-one']);
  });
});
