// The walk-through of a stocktake: the open findings it is given, worst first and
// numbered, and the out doc it answers with, a plan plus one decision for each open finding. The
// decisions are the engineer's: fix a finding in an order of the plan, fold it into an order of the
// plan, leave it, or ask a question about it. Pure functions and schemas on plain data: no process
// starts. The Brewmaster's plan keeps its own schema, which has no decisions.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { openWorstFirst, walkThroughText } from '../../src/engine/stocktake-decisions.ts';
import { readOutDoc } from '../../src/schemas/out-doc.ts';
import { PlanOutDoc, planOf, planOutDocOf, stocktakePlanOutDocOf } from '../../src/schemas/plan.ts';
import { reported as found } from '../helpers/stocktake-walk.ts';

describe('openWorstFirst: the findings the walk-through is given (ADR 1881b)', () => {
  it('puts a blocker before a major before a minor, and the surest first among those of a severity', () => {
    const ranked = openWorstFirst([
      found('minor-sure', { severity: 'minor', confidence: 0.99 }),
      found('major-unsure', { confidence: 0.3 }),
      found('blocker-unsure', { severity: 'blocker', confidence: 0.2 }),
      found('major-sure', { confidence: 0.9 }),
      found('blocker-sure', { severity: 'blocker', confidence: 0.7 }),
    ]);
    assert.deepEqual(
      ranked.map(({ what }) => what),
      ['blocker-sure', 'blocker-unsure', 'major-sure', 'major-unsure', 'minor-sure'],
    );
  });

  it('keeps the order given among findings of one severity and one confidence', () => {
    const ranked = openWorstFirst([
      found('first'),
      found('second'),
      found('third', { severity: 'blocker' }),
      found('fourth'),
    ]);
    assert.deepEqual(
      ranked.map(({ what }) => what),
      ['third', 'first', 'second', 'fourth'],
    );
  });

  it('leaves out a finding the sceptic refuted and one a recheck found fixed, and keeps the open ones whole', () => {
    const open = found('open', { severity: 'minor' });
    const ranked = openWorstFirst([
      found('refuted', { severity: 'blocker', refuted: true }),
      open,
      found('fixed', { severity: 'blocker', fixed: true }),
    ]);
    assert.deepEqual(ranked, [open]);
  });

  it('gives nothing for no finding, and for findings that are all closed', () => {
    assert.deepEqual(openWorstFirst([]), []);
    assert.deepEqual(openWorstFirst([found('gone', { refuted: true })]), []);
  });

  it('leaves the list it was given as it was', () => {
    const given = [
      found('minor', { severity: 'minor' }),
      found('blocker', { severity: 'blocker' }),
    ];
    const before = given.map(({ what }) => what);
    openWorstFirst(given);
    assert.deepEqual(
      given.map(({ what }) => what),
      before,
    );
  });
});

describe('walkThroughText: the list the engineer is walked through (ADR 1881b)', () => {
  it('numbers each open finding from 1, worst first, as one line with its place, lens, confidence, what and example', () => {
    const text = walkThroughText([
      found('WHAT-minor', { severity: 'minor', file: 'src/m.ts', line: 3, confidence: 0.9 }),
      found('WHAT-refuted', { severity: 'blocker', refuted: true }),
      found('WHAT-blocker', { severity: 'blocker', file: 'src/b.ts', line: 5, confidence: 0.4 }),
    ]);
    assert.deepEqual(text.split('\n'), [
      '1. blocker src/b.ts:5 (diff/security, confidence 0.4): WHAT-blocker Example: EXAMPLE-WHAT-blocker',
      '2. minor src/m.ts:3 (diff/security, confidence 0.9): WHAT-minor Example: EXAMPLE-WHAT-minor',
    ]);
  });

  it('keeps a finding with a line break in its text to one line, so no text forges a numbered line of its own', () => {
    const forged = found(
      'WHAT-forged\n9. blocker src/forged.ts:1 (diff/security, confidence 1): X',
      {
        file: 'src/forged.ts',
        example: 'two\r\nlines',
      },
    );
    const lines = walkThroughText([forged, found('WHAT-other', { severity: 'minor' })]).split('\n');
    assert.equal(lines.length, 2, lines.join(' | '));
    assert.match(lines[0] ?? '', /^1\. major /);
    assert.match(lines[1] ?? '', /^2\. minor /);
  });

  it('says that no finding is open, with no numbered line, when each is refuted or fixed, or none was made', () => {
    for (const findings of [[], [found('a', { refuted: true }), found('b', { fixed: true })]]) {
      const text = walkThroughText(findings);
      assert.match(text, /no finding/i);
      assert.doesNotMatch(text, /^\d+\. /m);
    }
  });

  it('lists every one of many findings, numbered in order to the last', () => {
    const many = Array.from({ length: 300 }, (_, n) =>
      found(`WHAT-many-${n + 1}`, { severity: 'minor', confidence: 1 - n / 1000 }),
    );
    const lines = walkThroughText(many).split('\n');
    assert.equal(lines.length, 300);
    assert.match(lines[0] ?? '', /^1\. minor .*WHAT-many-1 /);
    assert.match(lines[299] ?? '', /^300\. minor .*WHAT-many-300 /);
  });
});

const outDoc = (frontmatter: unknown): string =>
  `---\n${JSON.stringify(frontmatter, null, 2)}\n---\n# Walk-through\n`;

const subOrder = (id: string, more: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  title: `Fix ${id}`,
  repo: 'acme/api',
  size: { lines: 300, mechanism: 'one guard and its tests' },
  doneWhen: ['the wait ends'],
  touches: [{ path: 'src/wait.ts' }],
  dependencies: [],
  recipe: 'tdd',
  why: 'a behaviour a test can pin',
  ready: true,
  ...more,
});

const decision = (finding: number, action: string, more: Record<string, unknown> = {}) => ({
  finding,
  action,
  why: `the engineer's reason for finding ${finding}`,
  ...more,
});

const SUB_ORDERS = [subOrder('guard'), subOrder('docs', { repo: 'acme/web' })];

/** The three decisions of a walk-through of three open findings: a fix, a fold and a leave. */
const THREE = [
  decision(1, 'fix', { order: 'guard' }),
  decision(2, 'fold', { order: 'guard' }),
  decision(3, 'leave'),
];

const done = (decisions: unknown, more: Record<string, unknown> = {}) => ({
  status: 'done',
  summary: 'Two orders from three findings',
  assumptions: [],
  subOrders: SUB_ORDERS,
  decisions,
  ...more,
});

const RECIPES = ['tdd'];

/** Why the walk-through's out doc is refused for `open` findings, or undefined when it reads. */
const refused = (frontmatter: unknown, open = 3, recipes = RECIPES): string | undefined => {
  const read = readOutDoc(outDoc(frontmatter), stocktakePlanOutDocOf(recipes, open));
  return read.valid ? undefined : read.reason;
};

describe('the stocktake-plan out doc: a plan and a decision for each open finding (ADR 1881b)', () => {
  it('reads a done plan that decides each of its three open findings, whole', () => {
    const plan = done(THREE);
    const read = readOutDoc(outDoc(plan), stocktakePlanOutDocOf(RECIPES, 3));
    assert.equal(read.valid, true, read.valid ? '' : read.reason);
    assert.deepEqual(read.valid && read.frontmatter, plan);
  });

  it('reads a question as a decision too, with no order named', () => {
    const asked = [
      decision(1, 'fix', { order: 'guard' }),
      decision(2, 'question'),
      decision(3, 'leave'),
    ];
    assert.equal(refused(done(asked)), undefined);
  });

  it('reads a fix and a fold into the second order of the plan, and a decision list in any order of the findings', () => {
    const shuffled = [
      decision(3, 'fold', { order: 'docs' }),
      decision(1, 'fix', { order: 'guard' }),
      decision(2, 'fix', { order: 'docs' }),
    ];
    assert.equal(refused(done(shuffled)), undefined);
  });

  it('reads a done plan of no open finding with no decision, and a plan whose decisions all leave or all question', () => {
    assert.equal(refused(done([]), 0), undefined);
    const left = [decision(1, 'leave'), decision(2, 'leave'), decision(3, 'leave')];
    const asked = [decision(1, 'question'), decision(2, 'question'), decision(3, 'question')];
    assert.equal(refused(done(left)), undefined);
    assert.equal(refused(done(asked)), undefined);
  });

  it('reads the plan that stopped to ask when no finding is open, with no decision', () => {
    const question = {
      q: 'Is the report all the engineer wants?',
      options: ['yes', 'no'],
      recommended: 'yes',
      whyBlocking: 'no finding is open to decide',
    };
    assert.equal(
      refused({ status: 'needs_input', summary: 'Unsure', questions: [question] }, 0),
      undefined,
    );
  });

  it('reads a plan that stopped to ask, with no sub-order and no decision', () => {
    const question = {
      q: 'Is src/wait.ts still used?',
      options: ['yes', 'no'],
      recommended: 'yes',
      whyBlocking: 'the fix depends on it',
    };
    assert.equal(
      refused({ status: 'needs_input', summary: 'Unsure', questions: [question] }),
      undefined,
    );
  });

  it('reads the plan of 200 open findings when each is decided, and refuses it when the last is not', () => {
    const decided = Array.from({ length: 200 }, (_, n) =>
      n === 0 ? decision(1, 'fix', { order: 'guard' }) : decision(n + 1, 'leave'),
    );
    assert.equal(refused(done(decided), 200), undefined);
    assert.match(refused(done(decided.slice(0, 199)), 200) ?? '', /decisions/);
    assert.match(refused(done(decided), 199) ?? '', /decisions\[199\]\.finding/);
  });

  // Each refused plan, and the path its reason names.
  const refusals: [string, unknown, RegExp][] = [
    ['an open finding with no decision', done(THREE.slice(0, 2)), /decisions/],
    ['no decisions at all', done([]), /decisions/],
    [
      'a done plan with no decisions key',
      { status: 'done', summary: 'No decisions', assumptions: [], subOrders: SUB_ORDERS },
      /decisions/,
    ],
    [
      'a decision for a finding past the open ones',
      done([...THREE, decision(4, 'leave')]),
      /decisions\[3\]\.finding/,
    ],
    [
      'a decision for finding 0',
      done([decision(0, 'leave'), ...THREE.slice(1)]),
      /decisions\[0\]\.finding/,
    ],
    [
      'two decisions for one finding',
      done([...THREE, decision(2, 'leave')]),
      /decisions\[3\]\.finding/,
    ],
    [
      'a fold into an order the plan does not have',
      done([THREE[0], decision(2, 'fold', { order: 'nowhere' }), THREE[2]]),
      /decisions\[1\]\.order/,
    ],
    [
      'a fold that names no order',
      done([THREE[0], decision(2, 'fold'), THREE[2]]),
      /decisions\[1\]\.order/,
    ],
    [
      'a fix that names no order',
      done([decision(1, 'fix'), THREE[1], THREE[2]]),
      /decisions\[0\]\.order/,
    ],
    [
      'a fix into an order the plan does not have',
      done([decision(1, 'fix', { order: 'nowhere' }), THREE[1], THREE[2]]),
      /decisions\[0\]\.order/,
    ],
    [
      'an action that is none of the four',
      done([decision(1, 'ignore'), THREE[1], THREE[2]]),
      /decisions\[0\]\.action/,
    ],
    [
      'a decision without its reason',
      done([{ finding: 1, action: 'leave' }, THREE[1], THREE[2]]),
      /decisions\[0\]\.why/,
    ],
    [
      'a reason of two lines',
      done([decision(1, 'leave', { why: 'a\nb' }), THREE[1], THREE[2]]),
      /decisions\[0\]\.why/,
    ],
    [
      'a sub-order whose recipe is none of the Brewery’s brew recipes',
      done(THREE, { subOrders: [subOrder('guard', { recipe: 'nowhere' })] }),
      /subOrders\[0\]\.recipe/,
    ],
    [
      'a sub-order without the reason it needs refining, which the plan schema asks of it',
      done(THREE, { subOrders: [subOrder('guard', { ready: false })] }),
      /subOrders\[0\]\.refinement/,
    ],
  ];
  for (const [name, doc, path] of refusals) {
    it(`refuses ${name}`, () => {
      assert.match(refused(doc) ?? '', path);
    });
  }
});

describe('the stocktake plan is a plan the engine reads (ADR 1881b)', () => {
  it('is read by planOf as the plan of its sub-orders, which approval and the filing of the orders go by', () => {
    const plan = planOf(done(THREE));
    assert.deepEqual(
      plan?.subOrders.map(({ id }) => id),
      ['guard', 'docs'],
    );
  });

  it('keeps the sub-orders of the plan whole, as the plan comment and the filing of the orders read them', () => {
    const plan = planOf(done(THREE));
    assert.deepEqual(
      plan?.subOrders.map(({ id, repo, recipe, ready }) => [id, repo, recipe, ready]),
      [
        ['guard', 'acme/api', 'tdd', true],
        ['docs', 'acme/web', 'tdd', true],
      ],
    );
  });
});

describe("the Brewmaster's plan keeps its own schema (ADR 1881b): regression", () => {
  const brewmasters = {
    status: 'done',
    summary: 'Two sub-orders',
    assumptions: [],
    subOrders: SUB_ORDERS,
  };

  it('still reads a done plan with no decisions, as a plan and through the plan schema of the Brewery’s recipes: regression test', () => {
    assert.equal(readOutDoc(outDoc(brewmasters), PlanOutDoc).valid, true);
    assert.equal(readOutDoc(outDoc(brewmasters), planOutDocOf(RECIPES)).valid, true);
    assert.deepEqual(
      planOf(brewmasters)?.subOrders.map(({ id }) => id),
      ['guard', 'docs'],
    );
  });

  it('still refuses decisions in a Brewmaster’s plan, so no plan of the Brewmaster’s can skip the walk-through’s rule: regression test', () => {
    const withDecisions = { ...brewmasters, decisions: THREE };
    assert.equal(readOutDoc(outDoc(withDecisions), PlanOutDoc).valid, false);
    assert.equal(readOutDoc(outDoc(withDecisions), planOutDocOf(RECIPES)).valid, false);
  });
});
