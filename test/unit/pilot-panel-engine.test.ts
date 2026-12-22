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
import type { Event } from '../../src/schemas/events.ts';
import { MOST_SUB_ORDERS } from '../../src/schemas/events.ts';
import { pilotPanelOutDocOf } from '../../src/schemas/pilot-panel.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { findingsDoc } from '../helpers/pilot-findings.ts';
import { filed, panelDoc, ran, scaledUp } from '../helpers/pilot-panel.ts';
import { scopeDoc } from '../helpers/pilot-scope.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const ordered = eventBuilders['batch.ordered']({ order: { issue: 13 } });
const scaled = ran('panel', 1, panelDoc({ scaleUp: [scaledUp(1)] }));

describe("loading a recipe with a panel's step (#1982)", () => {
  const route = { goto: 'trial', maxRounds: 2 };
  const session = { interactive: true, prompt: 'Go through them.' };

  /** What the load says of a recipe whose second step is `step`, with `after` behind it. */
  const problemsOf = (
    step: Record<string, unknown>,
    after: readonly unknown[] = [],
  ): readonly string[] => {
    const loaded = loadRecipes({
      recipes: [
        {
          path: 'recipes/spike.jsonc',
          text: recipeText('spike', [
            brewerStep('trial', 'malt'),
            { id: 'panel', ...step },
            ...after,
          ]),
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
