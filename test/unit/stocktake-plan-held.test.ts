// A stocktake's walk-through plan: it may file no order, its decisions of a leave or a question name
// no order, its input is cut in bytes as well as in findings, and its orders read as not ready
// wherever the plan is read, as their issues are held. Pure functions on plain data and recorded
// events: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { subOrderRows } from '../../src/engine/order-end.ts';
import { asHeld, isHeld } from '../../src/engine/plan-applied.ts';
import { renderPlan } from '../../src/engine/plan-comment.ts';
import { MAX_LIST_BYTES } from '../../src/engine/recheck-input.ts';
import { walkedFindings, walkThroughText } from '../../src/engine/stocktake-decisions.ts';
import { readOutDoc } from '../../src/schemas/out-doc.ts';
import {
  type PlannedSubOrder,
  planOf,
  planOutDocOf,
  stocktakePlanOutDocOf,
} from '../../src/schemas/plan.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { finishedAttempt } from '../helpers/finished-attempt.ts';
import { plannedOrder, reported, WALK_BATCH, walkEvents } from '../helpers/stocktake-walk.ts';

const outDoc = (frontmatter: unknown): string =>
  `---\n${JSON.stringify(frontmatter)}\n---\n# Walk-through\n`;

const decision = (finding: number, action: string, more: Record<string, unknown> = {}) => ({
  finding,
  action,
  why: `reason ${finding}`,
  ...more,
});

const done = (more: Record<string, unknown>) => ({
  status: 'done',
  summary: 'Walked',
  assumptions: [],
  ...more,
});

/** Why the stocktake plan is refused for `open` findings, or undefined when it reads. */
const refused = (frontmatter: unknown, open: number): string | undefined => {
  const read = readOutDoc(outDoc(frontmatter), stocktakePlanOutDocOf(['nip'], open));
  return read.valid ? undefined : read.reason;
};

const LEFT = [decision(1, 'leave'), decision(2, 'question')];

describe('a stocktake plan that files no order (ADR 1881b)', () => {
  it('reads a done plan whose findings are all left or asked about, with an empty list of orders or none', () => {
    assert.equal(refused(done({ subOrders: [], decisions: LEFT }), 2), undefined);
    assert.equal(refused(done({ decisions: LEFT }), 2), undefined);
    assert.equal(refused(done({ subOrders: [], decisions: [] }), 0), undefined);
  });

  it('still refuses it when a finding has no decision, or a fix names an order the plan does not have', () => {
    assert.match(
      refused(done({ subOrders: [], decisions: LEFT.slice(0, 1) }), 2) ?? '',
      /decisions/,
    );
    const fixing = [decision(1, 'fix', { order: 'guard' }), LEFT[1]];
    assert.match(
      refused(done({ subOrders: [], decisions: fixing }), 2) ?? '',
      /decisions\[0\]\.order/,
    );
  });

  it('still refuses a done plan of entries for a person alone, which no brewer builds', () => {
    const persons = plannedOrder('rules', { touches: [{ path: '.claude/rules/a.md' }] });
    assert.match(refused(done({ subOrders: [persons], decisions: LEFT }), 2) ?? '', /subOrders/);
  });

  it('still refuses a Brewmaster’s done plan with no sub-order', () => {
    const read = readOutDoc(outDoc(done({ subOrders: [] })), planOutDocOf(['nip']));
    assert.equal(read.valid, false);
    assert.match(read.valid ? '' : read.reason, /subOrders/);
  });

  it('is read by planOf as no plan, so no approval waits for it, and a plan with an order is one', () => {
    assert.equal(planOf(done({ subOrders: [], decisions: LEFT })), undefined);
    assert.equal(planOf(done({ decisions: LEFT })), undefined);
    const order = plannedOrder('guard');
    const plan = planOf(
      done({ subOrders: [order], decisions: [decision(1, 'fix', { order: 'guard' })] }),
    );
    assert.deepEqual(
      plan?.subOrders.map(({ id }) => id),
      ['guard'],
    );
  });
});

describe('a leave and a question name no order (ADR 1881b)', () => {
  const orders = [plannedOrder('guard')];
  const fix = decision(1, 'fix', { order: 'guard' });

  it('refuses an order on a leave and on a question, at its decision, and reads them without one', () => {
    for (const action of ['leave', 'question']) {
      const named = done({
        subOrders: orders,
        decisions: [fix, decision(2, action, { order: 'guard' })],
      });
      assert.match(refused(named, 2) ?? '', /decisions\[1\]\.order/, action);
      const bare = done({ subOrders: orders, decisions: [fix, decision(2, action)] });
      assert.equal(refused(bare, 2), undefined, action);
    }
  });
});

describe('the findings the walk-through lists are cut in bytes too (ADR 1881b)', () => {
  const big = (what: string, severity: 'blocker' | 'major' | 'minor') =>
    reported(what, { severity, what: `${what}${'x'.repeat(100_000)}` });

  it('lists the findings that fit in the bytes, worst first, and says how many it left out', () => {
    const findings = [big('minor', 'minor'), big('blocker', 'blocker'), big('major', 'major')];
    assert.deepEqual(
      walkedFindings(findings).map(({ severity }) => severity),
      ['blocker', 'major'],
    );
    const lines = walkThroughText(findings).split('\n');
    assert.equal(lines.length, 3);
    assert.match(lines[0] ?? '', /^1\. blocker /);
    assert.match(lines[1] ?? '', /^2\. major /);
    assert.match(lines[2] ?? '', /^1 more open findings/);
  });

  it('says what is left open, never that none is, when the first finding alone is past the bytes', () => {
    const text = walkThroughText([reported('w', { what: 'x'.repeat(MAX_LIST_BYTES) })]);
    assert.match(text, /^1 more open findings/);
    assert.doesNotMatch(text, /No finding is open/);
  });

  it('keeps a finding whose line ends exactly at the bytes and leaves out one a byte past them', () => {
    const head = '1. major src/a.ts:7 (diff/security, confidence 0.8): ';
    const tail = ' Example: e';
    const fitting = MAX_LIST_BYTES - 1 - head.length - tail.length;
    const finding = (size: number) =>
      reported('w', { file: 'src/a.ts', example: 'e', what: 'x'.repeat(size) });
    assert.equal(walkedFindings([finding(fitting)]).length, 1);
    assert.equal(walkedFindings([finding(fitting + 1)]).length, 0);
  });
});

describe('the orders of a stocktake plan are not ready wherever the plan is read (ADR 1881b)', () => {
  const ref = { batchId: WALK_BATCH, stepId: 'walk-through', attempt: 1 };
  const entry = (more: Partial<PlannedSubOrder> = {}): PlannedSubOrder => {
    const plan = planOf(done({ subOrders: [plannedOrder('guard', more)], decisions: [] }));
    return plan?.subOrders[0] ?? assert.fail('no plan');
  };
  const stocktake = fold(walkEvents([reported('a')]));
  const brewing = fold([
    eventBuilders['batch.ordered']({
      batchId: WALK_BATCH,
      order: { issue: 12 },
      routeBy: '2026-10-15T13:00:00.000Z',
    }),
    recipeChosenBy.label({ batchId: WALK_BATCH, recipe: 'mash', reason: 'label' }),
  ]);

  it('is held for a stocktake’s attempt and for no other recipe’s', () => {
    assert.equal(isHeld(stocktake, ref), true);
    assert.equal(isHeld(brewing, ref), false);
  });

  it('stays held when the batch moved to another recipe after the stocktake attempt ran', () => {
    // A plan without decisions, so only the record of the attempt's recipe can hold it.
    const output = done({ subOrders: [plannedOrder('guard')] });
    const moved = fold([
      ...walkEvents([reported('a')]),
      eventBuilders['step.finished']({
        ...ref,
        outcome: { kind: 'succeeded', output: JSON.parse(JSON.stringify(output)) },
      }),
      recipeChosenBy.human({ batchId: WALK_BATCH, recipe: 'mash' }),
    ]);
    assert.equal(moved.batches.get(WALK_BATCH)?.recipe?.name, 'mash');
    assert.equal(isHeld(moved, ref), true);
  });

  /** A batch that recorded no stocktake, whose attempt `ref` succeeded with `output`. */
  const unrecorded = (output: Record<string, unknown>) =>
    fold([
      eventBuilders['batch.ordered']({ batchId: WALK_BATCH, order: { issue: 12 } }),
      recipeChosenBy.label({ batchId: WALK_BATCH, recipe: 'mash', reason: 'label' }),
      ...finishedAttempt(ref.batchId, ref.stepId, ref.attempt, {
        outcome: { kind: 'succeeded', output: JSON.parse(JSON.stringify(output)) },
      }),
    ]);

  it('is held for a walk-through’s decisions when its batch recorded no stocktake', () => {
    const walked = done({
      subOrders: [plannedOrder('guard')],
      decisions: [decision(1, 'fix', { order: 'guard' })],
    });
    assert.equal(isHeld(unrecorded(walked), ref), true);
  });

  it('is not held for a plan without decisions when its batch recorded no stocktake', () => {
    assert.equal(isHeld(unrecorded(done({ subOrders: [plannedOrder('guard')] })), ref), false);
  });

  it('marks a ready order not ready, with a reason of its own kept and else the reason a person refines it', () => {
    const plain = asHeld(stocktake, ref, { subOrders: [entry()] }).subOrders[0];
    assert.equal(plain?.ready, false);
    assert.match(
      plain?.refinement ?? '',
      /refine it, add its recipe label and take needs-refinement off/,
    );
    const given = asHeld(stocktake, ref, {
      subOrders: [entry({ refinement: 'the flags are open' })],
    });
    assert.equal(given.subOrders[0]?.refinement, 'the flags are open');
  });

  it('leaves the plan of any other recipe as it was', () => {
    const plan = { subOrders: [entry()] };
    assert.deepEqual(asHeld(brewing, ref, plan), plan);
  });

  it('shows a held order as not ready in the plan comment, which a ready plan does not', () => {
    const plan = { subOrders: [entry()] };
    const shown = renderPlan(WALK_BATCH, 'walk-through', asHeld(stocktake, ref, plan));
    assert.match(shown, /\| no \|/);
    assert.match(shown, /- Not ready: it came from a stocktake's walk-through/);
    assert.doesNotMatch(renderPlan(WALK_BATCH, 'walk-through', plan), /Not ready/);
  });

  it('keeps the order open as needing refinement in its status, though the plan marked its entry ready', () => {
    const output = done({
      subOrders: [plannedOrder('guard')],
      decisions: [decision(1, 'fix', { order: 'guard' })],
    });
    const state = fold([
      ...walkEvents([reported('a')]),
      eventBuilders['step.finished']({
        ...ref,
        outcome: { kind: 'succeeded', output: JSON.parse(JSON.stringify(output)) },
      }),
      eventBuilders['order.decomposed']({
        batchId: WALK_BATCH,
        subOrders: [{ issue: 13, repo: 'acme/api', entry: 'guard' }],
        dependencies: [],
        plan: { stepId: 'walk-through', attempt: 1 },
      }),
    ]);
    assert.deepEqual(
      subOrderRows(state, 12).map(({ subOrder, left }) => [subOrder, left]),
      [[13, 'needs refinement']],
    );
  });
});
