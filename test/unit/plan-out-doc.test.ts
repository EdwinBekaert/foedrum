import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readOutDoc } from '../../src/schemas/out-doc.ts';
import {
  MAX_CHECK,
  MAX_PLAN_LINE,
  PlanOutDoc,
  planOf,
  planOutDocOf,
  stocktakePlanOutDocOf,
} from '../../src/schemas/plan.ts';
import { defaultInputs, outDocOfStep, readySetup } from '../helpers/turned-off.ts';

const outDoc = (frontmatter: unknown): string =>
  `---\n${JSON.stringify(frontmatter, null, 2)}\n---\n# Plan\n`;

const subOrder = (id: string, more: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  title: `Build ${id}`,
  repo: 'acme/api',
  size: { lines: 300, mechanism: 'one endpoint and its handler' },
  doneWhen: ['GET /health answers 200'],
  touches: [{ path: 'src/server.ts' }, { path: 'src/health.ts', new: true }],
  dependencies: [],
  recipe: 'tdd',
  why: 'a behaviour a test can pin',
  ready: true,
  ...more,
});

const done = (subOrders: unknown[], more: Record<string, unknown> = {}) => ({
  status: 'done',
  summary: 'Three sub-orders',
  assumptions: [],
  subOrders,
  ...more,
});

/** Why the out doc is invalid, or undefined when it reads. */
const refused = (
  frontmatter: unknown,
  schema: Parameters<typeof readOutDoc>[1] = PlanOutDoc,
): string | undefined => {
  const read = readOutDoc(outDoc(frontmatter), schema);
  return read.valid ? undefined : read.reason;
};

describe('the out doc of a plan and of a walk-through: a recipe the Brewery turned off', () => {
  const read = (recipe: string, step: string, frontmatter: unknown) => {
    const setup = readySetup(defaultInputs({ turnedOff: { recipes: ['dry-hop'] } }));
    return refused(frontmatter, outDocOfStep(setup, recipe, step, { open: 1 }));
  };
  const atRecipe = /\bdry-hop\b[\s\S]*→ at subOrders\[0\]\.recipe$/m;

  it('refuses a plan whose sub-order runs with a recipe turned off', () => {
    const planned = (recipe: string) => done([subOrder('api', { recipe })]);
    assert.equal(read('mash', 'plan', planned('pint')), undefined);
    assert.match(read('mash', 'plan', planned('dry-hop')) ?? '', atRecipe);
  });

  it("refuses a walk-through's plan whose order runs with a recipe turned off", () => {
    const walked = (recipe: string) =>
      done([subOrder('api', { recipe })], {
        decisions: [{ finding: 1, action: 'fix', order: 'api', why: 'worth it' }],
      });
    assert.equal(read('stocktake', 'walk-through', walked('pint')), undefined);
    assert.match(read('stocktake', 'walk-through', walked('dry-hop')) ?? '', atRecipe);
  });
});

describe('PlanOutDoc (ADR 0233)', () => {
  it('reads a done plan with every field, and its alternatives', () => {
    const plan = done([subOrder('api'), subOrder('ui', { repo: 'acme/web' })], {
      alternatives: {
        considered: [{ cut: 'one pull request', whyNot: 'over 2,000 lines' }],
        whyThis: 'each half merges on its own',
      },
    });
    const read = readOutDoc(outDoc(plan), PlanOutDoc);
    assert.equal(read.valid, true);
    assert.deepEqual(read.valid && read.frontmatter, plan);
  });

  it('reads a needs_input plan without sub-orders', () => {
    const question = {
      q: 'One repository or two?',
      options: ['one', 'two'],
      recommended: 'two',
      whyBlocking: 'The cut depends on it',
    };
    const asking = { status: 'needs_input', summary: 'Unsure', questions: [question] };
    assert.equal(refused(asking), undefined);
  });

  const without = (field: string) => {
    const { [field]: _, ...rest } = subOrder('api');
    return rest;
  };
  const many = Array.from({ length: 101 }, (_, i) => subOrder(`s${i}`));
  const chain = (first: unknown[]) => [
    subOrder('a', { dependencies: first }),
    subOrder('b', { dependencies: [{ on: 'a', kind: 'release' }] }),
    subOrder('c', { dependencies: [{ on: 'b', kind: 'code' }] }),
  ];
  // Each refused plan, and the path its reason names.
  const refusals: [string, unknown, RegExp][] = [
    ['a done plan without sub-orders', { status: 'done', summary: 'None' }, /subOrders/],
    ['a done plan with no sub-order', done([]), /subOrders/],
    ...['id', 'title', 'repo', 'size', 'doneWhen', 'touches', 'recipe', 'why', 'ready'].map(
      (field): [string, unknown, RegExp] => [
        `a sub-order without its ${field}`,
        done([without(field)]),
        new RegExp(`subOrders\\[0\\]\\.${field}`),
      ],
    ),
    [
      'a size without its lines',
      done([subOrder('api', { size: { mechanism: 'one endpoint' } })]),
      /subOrders\[0\]\.size\.lines/,
    ],
    [
      'a size without its mechanism',
      done([subOrder('api', { size: { lines: 10 } })]),
      /subOrders\[0\]\.size\.mechanism/,
    ],
    ...['/etc/passwd', '../up.ts', 'src/*.ts', 'src\\a.ts'].map(
      (path): [string, unknown, RegExp] => [
        `a touch of ${path}`,
        done([subOrder('api', { touches: [{ path }] })]),
        /subOrders\[0\]\.touches\[0\]\.path/,
      ],
    ),
    ['no touch', done([subOrder('api', { touches: [] })]), /subOrders\[0\]\.touches/],
    [
      'a text of two lines',
      done([subOrder('api', { doneWhen: ['a\nb'] })]),
      /subOrders\[0\]\.doneWhen/,
    ],
    ['an id that is no plain name', done([subOrder('API one')]), /subOrders\[0\]\.id/],
    [
      'testFirst false without a reason',
      done([subOrder('docs', { testFirst: false })]),
      /subOrders\[0\]\.testFirstOff/,
    ],
    [
      'ready false without the reason it needs refining',
      done([subOrder('api', { ready: false })]),
      /subOrders\[0\]\.refinement/,
    ],
    ['two sub-orders with one id', done([subOrder('api'), subOrder('api')]), /subOrders\[1\]\.id/],
    [
      'a dependency on an unknown id',
      done([subOrder('api'), subOrder('ui', { dependencies: [{ on: 'nowhere', kind: 'code' }] })]),
      /subOrders\[1\]\.dependencies\[0\]\.on/,
    ],
    [
      'a dependency on itself',
      done([subOrder('api', { dependencies: [{ on: 'api', kind: 'code' }] })]),
      /subOrders\[0\]\.dependencies\[0\]\.on/,
    ],
    [
      'a dependency named twice',
      done([
        subOrder('api'),
        subOrder('ui', {
          dependencies: [
            { on: 'api', kind: 'code' },
            { on: 'api', kind: 'release' },
          ],
        }),
      ]),
      /subOrders\[1\]\.dependencies\[1\]\.on/,
    ],
    ['dependencies that form a cycle', done(chain([{ on: 'c', kind: 'code' }])), /cycle/],
    [
      'a kind of dependency other than code or release',
      done([subOrder('api'), subOrder('ui', { dependencies: [{ on: 'api', kind: 'merge' }] })]),
      /subOrders\[1\]\.dependencies\[0\]\.kind/,
    ],
    ['more than 100 sub-orders', done(many), /subOrders/],
    // Each bound, just past it.
    ['an id of 41 characters', done([subOrder('a'.repeat(41))]), /subOrders\[0\]\.id/],
    ['an id that starts with "-"', done([subOrder('-api')]), /subOrders\[0\]\.id/],
    ['an id that ends with "-"', done([subOrder('api-')]), /subOrders\[0\]\.id/],
    [
      'a title of 121 characters',
      done([subOrder('api', { title: 't'.repeat(121) })]),
      /subOrders\[0\]\.title/,
    ],
    [
      'a line of 301 characters',
      done([subOrder('api', { why: 'w'.repeat(301) })]),
      /subOrders\[0\]\.why/,
    ],
    [
      'a path of 301 characters',
      done([subOrder('api', { touches: [{ path: 'p'.repeat(301) }] })]),
      /subOrders\[0\]\.touches\[0\]\.path/,
    ],
    [
      '21 touches',
      done([
        subOrder('api', { touches: Array.from({ length: 21 }, (_, i) => ({ path: `f${i}` })) }),
      ]),
      /subOrders\[0\]\.touches/,
    ],
    [
      'a size of 0 lines',
      done([subOrder('api', { size: { lines: 0, mechanism: 'none' } })]),
      /subOrders\[0\]\.size\.lines/,
    ],
    [
      'testFirst true',
      done([subOrder('api', { testFirst: true, testFirstOff: 'why' })]),
      /subOrders\[0\]\.testFirst/,
    ],
    [
      'no alternative considered',
      done([subOrder('api')], { alternatives: { considered: [], whyThis: 'one' } }),
      /alternatives\.considered/,
    ],
    [
      '11 alternatives',
      done([subOrder('api')], {
        alternatives: {
          considered: Array.from({ length: 11 }, (_, i) => ({ cut: `cut ${i}`, whyNot: 'no' })),
          whyThis: 'one',
        },
      }),
      /alternatives\.considered/,
    ],
    [
      'more than 1,000 dependencies',
      // Each sub-order waits for up to 11 before it: 1,034 in all, and no cycle.
      done(
        Array.from({ length: 100 }, (_, i) =>
          subOrder(`s${i}`, {
            dependencies: Array.from({ length: Math.min(i, 11) }, (_, j) => ({
              on: `s${i - j - 1}`,
              kind: 'code',
            })),
          }),
        ),
      ),
      /1000 dependencies/,
    ],
  ];
  for (const [what, frontmatter, path] of refusals) {
    it(`refuses ${what}, naming the field`, () => {
      assert.match(refused(frontmatter) ?? '', path);
    });
  }

  it('refuses a sub-order whose recipe is not of type brew, naming its recipe and the ones it may name (ADR 0285, ADR 0365)', () => {
    const plan = done([subOrder('api'), subOrder('ui', { recipe: 'deep-mash' })]);
    assert.match(
      refused(plan, planOutDocOf(['tdd', 'nip'])) ?? '',
      /recipes of type brew, tdd, nip: not deep-mash[\s\S]*subOrders\[1\]\.recipe/,
    );
  });

  it('refuses every sub-order when the Brewery has no recipe of type brew (ADR 0365)', () => {
    assert.match(
      refused(done([subOrder('api')]), planOutDocOf([])) ?? '',
      /no recipe of type brew: it has no tdd to run[\s\S]*subOrders\[0\]\.recipe/,
    );
  });

  it('takes a sub-order whose recipe is of type brew, and reads a stored plan of any recipe (ADR 0365)', () => {
    assert.equal(refused(done([subOrder('api')]), planOutDocOf(['tdd'])), undefined);
    assert.equal(refused(done([subOrder('api', { recipe: 'mash' })])), undefined);
  });

  it('takes testFirst false and ready false with their reasons, a chain, and 100 sub-orders', () => {
    const reasoned = subOrder('docs', {
      testFirst: false,
      testFirstOff: 'documentation only',
      ready: false,
      refinement: 'the API shape is open',
    });
    assert.equal(refused(done([reasoned])), undefined);
    assert.equal(refused(done(chain([]))), undefined);
    // Two sub-orders may wait for the same one.
    const fanOut = [
      subOrder('api'),
      subOrder('ui', { dependencies: [{ on: 'api', kind: 'code' }] }),
      subOrder('docs', { dependencies: [{ on: 'api', kind: 'code' }] }),
    ];
    assert.equal(refused(done(fanOut)), undefined);
    assert.equal(refused(done(many.slice(0, 100))), undefined);
  });

  it('takes each bound at its limit (regression test)', () => {
    const atLimits = subOrder('a'.repeat(40), {
      title: 't'.repeat(120),
      why: 'w'.repeat(300),
      size: { lines: 1, mechanism: 'one' },
      touches: [
        { path: 'p'.repeat(300) },
        ...Array.from({ length: 19 }, (_, i) => ({ path: `f${i}` })),
      ],
    });
    const alternatives = {
      considered: Array.from({ length: 10 }, (_, i) => ({ cut: `cut ${i}`, whyNot: 'no' })),
      whyThis: 'one',
    };
    assert.equal(refused(done([atLimits], { alternatives })), undefined);
  });
});

describe("a sub-order's doneWhen is a list of checks (#2031)", () => {
  /** What the reason says of the field at `path`: the message of each of its issues. */
  const saidOf = (reason: string | undefined, path: string): string => {
    const lines = (reason ?? '').split('\n');
    return lines.filter((_, i) => lines[i + 1]?.trim() === `→ at ${path}`).join('\n');
  };
  // As the Brewmaster's own out doc is read, so this is what it is sent back with.
  const sentBack = (more: Record<string, unknown>, mostChecks?: number): string | undefined =>
    refused(done([subOrder('api', more)]), planOutDocOf(['tdd'], mostChecks));
  const checks = (count: number): string[] =>
    Array.from({ length: count }, (_, i) => `check ${i + 1} passes`);
  const tooLong = `✖ Too long: a check is at most ${MAX_CHECK} characters. Write one check per entry, and keep each short`;
  const tooMany = (most: number): string =>
    `✖ Too many checks: a doneWhen lists at most ${most}. A sub-order that needs more is too big: split it`;

  it('takes a plan whose sub-order lists 3 checks', () => {
    const plan = done([subOrder('api', { doneWhen: checks(3) })]);
    const read = readOutDoc(outDoc(plan), planOutDocOf(['tdd']));
    assert.ok(read.valid, read.valid ? '' : read.reason);
    assert.deepEqual(read.frontmatter.subOrders?.[0]?.doneWhen, checks(3));
  });

  it('refuses a check of 201 characters with exactly the message that asks for one short check per entry', () => {
    const said = saidOf(
      sentBack({ doneWhen: ['a test passes', 'd'.repeat(MAX_CHECK + 1)] }),
      'subOrders[0].doneWhen[1]',
    );
    assert.equal(said, tooLong);
  });

  it('takes a check of 200 characters', () => {
    assert.equal(sentBack({ doneWhen: ['d'.repeat(MAX_CHECK)] }), undefined);
  });

  it('a plan without doneWhenChecks accepts more than 10 checks in a doneWhen', () => {
    assert.equal(sentBack({ doneWhen: checks(11) }), undefined);
    assert.equal(sentBack({ doneWhen: checks(40) }), undefined);
    const walkThrough = done([subOrder('api', { doneWhen: checks(25) })], {
      decisions: [{ finding: 1, action: 'fix', order: 'api', why: 'worth it' }],
    });
    assert.equal(refused(walkThrough, stocktakePlanOutDocOf(['tdd'], 1)), undefined);
  });

  it('refuses more than 50 checks even when its step sets no doneWhenChecks, so the sub-issue body fits', () => {
    assert.equal(sentBack({ doneWhen: checks(50) }), undefined);
    const said = saidOf(sentBack({ doneWhen: checks(51) }), 'subOrders[0].doneWhen');
    assert.equal(said, tooMany(50));
  });

  it("holds a step's own number past the ceiling to 50 checks", () => {
    assert.equal(sentBack({ doneWhen: checks(50) }, 80), undefined);
    const said = saidOf(sentBack({ doneWhen: checks(51) }, 80), 'subOrders[0].doneWhen');
    assert.equal(said, tooMany(50));
  });

  it("refuses more than 50 checks in a walk-through's plan whose step sets no doneWhenChecks", () => {
    const plan = (count: number) =>
      done([subOrder('api', { doneWhen: checks(count) })], {
        decisions: [{ finding: 1, action: 'fix', order: 'api', why: 'worth it' }],
      });
    assert.equal(refused(plan(50), stocktakePlanOutDocOf(['tdd'], 1)), undefined);
    assert.equal(
      saidOf(refused(plan(51), stocktakePlanOutDocOf(['tdd'], 1)), 'subOrders[0].doneWhen'),
      tooMany(50),
    );
  });

  it('takes 10 checks when its step sets no doneWhenChecks', () => {
    assert.equal(sentBack({ doneWhen: checks(10) }), undefined);
  });

  it("refuses one check more than the step's own number, naming that number", () => {
    assert.equal(sentBack({ doneWhen: checks(3) }, 3), undefined);
    const said = saidOf(sentBack({ doneWhen: checks(4) }, 3), 'subOrders[0].doneWhen');
    assert.equal(said, tooMany(3));
  });

  it("refuses one check more than the step's own number in a walk-through's plan", () => {
    const plan = done([subOrder('api', { doneWhen: checks(3) })], {
      decisions: [{ finding: 1, action: 'fix', order: 'api', why: 'worth it' }],
    });
    assert.equal(refused(plan, stocktakePlanOutDocOf(['tdd'], 1, 3)), undefined);
    const more = done([subOrder('api', { doneWhen: checks(4) })], {
      decisions: [{ finding: 1, action: 'fix', order: 'api', why: 'worth it' }],
    });
    assert.equal(
      saidOf(refused(more, stocktakePlanOutDocOf(['tdd'], 1, 3)), 'subOrders[0].doneWhen'),
      tooMany(3),
    );
  });

  it('refuses a doneWhen of no check', () => {
    assert.match(saidOf(sentBack({ doneWhen: [] }), 'subOrders[0].doneWhen'), /\S/);
  });

  it('refuses a doneWhen written as one line rather than a list', () => {
    assert.match(
      saidOf(sentBack({ doneWhen: 'a test passes' }), 'subOrders[0].doneWhen'),
      /expected array/,
    );
  });

  it('reads a stored plan whose doneWhen is one line of 300 characters as its only check', () => {
    const line = 'd'.repeat(MAX_PLAN_LINE);
    const plan = planOf(done([subOrder('api', { doneWhen: line })]));
    assert.deepEqual(plan?.subOrders[0]?.doneWhen, [line]);
  });

  it('reads a stored plan whose doneWhen is a list as it is', () => {
    const plan = planOf(done([subOrder('api', { doneWhen: checks(3) })]));
    assert.deepEqual(plan?.subOrders[0]?.doneWhen, checks(3));
  });

  const otherLines: [string, Record<string, unknown>, string][] = [
    ['why', { why: 'w'.repeat(301) }, 'subOrders[0].why'],
    [
      'mechanism',
      { size: { lines: 1, mechanism: 'm'.repeat(301) } },
      'subOrders[0].size.mechanism',
    ],
  ];
  for (const [field, more, path] of otherLines) {
    it(`refuses a ${field} of 301 characters with the length alone: regression test`, () => {
      assert.equal(
        saidOf(sentBack(more), path),
        `✖ Too big: expected string to have <=${MAX_PLAN_LINE} characters`,
      );
    });
  }

  it('refuses a short check of two lines for its lines alone', () => {
    const said = saidOf(sentBack({ doneWhen: ['a\nb'] }), 'subOrders[0].doneWhen[0]');
    assert.equal(said, '✖ Must be one line');
  });

  it('refuses a check broken by a carriage return alone', () => {
    const said = saidOf(sentBack({ doneWhen: ['a\rb'] }), 'subOrders[0].doneWhen[0]');
    assert.equal(said, '✖ Must be one line');
  });
});

describe("a sub-order's facts about the outside world", () => {
  const address = 'https://example.com/tmux/options';
  const fact = { fact: 'scroll-on-clear is on by default', sources: [address] };
  const reasonOf = (facts: unknown): string | undefined =>
    refused(done([subOrder('api', { facts })]));

  it('a sub-order may list facts, each with its addresses, and the plan keeps them', () => {
    const plan = done([subOrder('api', { facts: [fact] })]);
    assert.equal(refused(plan), undefined);
    assert.deepEqual(planOf(plan)?.subOrders, plan.subOrders);
  });

  it('a sub-order lists at most 10 facts', () => {
    assert.equal(reasonOf(Array(10).fill(fact)), undefined);
    assert.match(reasonOf(Array(11).fill(fact)) ?? '', /subOrders\[0\]\.facts/);
  });

  it('a fact is one line of at most 300 characters, and not empty', () => {
    assert.equal(reasonOf([{ ...fact, fact: 'f'.repeat(300) }]), undefined);
    for (const said of ['q'.repeat(301), 'one\ntwo', '']) {
      const reason = reasonOf([{ ...fact, fact: said }]) ?? '';
      assert.match(reason, /facts\[0\]\.fact/, JSON.stringify(said));
    }
  });

  it('a fact rests on at most 5 addresses, each one line of at most 300 characters', () => {
    const long = `https://example.com/${'q'.repeat(280)}`;
    assert.equal(reasonOf([{ ...fact, sources: Array(5).fill(long) }]), undefined);
    for (const sources of [Array(6).fill(address), [`${long}q`], [`${address}\nmore`]]) {
      const reason = reasonOf([{ ...fact, sources }]) ?? '';
      assert.match(reason, /facts\[0\]\.sources/, JSON.stringify(sources));
    }
  });
});

describe('a change under .claude/ in a plan (#1266)', () => {
  const claude = { path: '.claude/rules/demo.md' };

  it('refuses a sub-order that touches .claude/ and another path, so no brewed sub-order touches .claude/', () => {
    const mixed = subOrder('page', { touches: [claude, { path: 'src/server.ts' }] });
    assert.match(refused(done([subOrder('api'), mixed])) ?? '', /subOrders\[1\]\.touches/);
  });

  it('refuses a sub-order that touches a folder inside .claude/ beside another path', () => {
    const mixed = subOrder('page', {
      touches: [{ path: '.claude/agents' }, { path: 'README.md' }],
    });
    assert.match(refused(done([mixed])) ?? '', /subOrders\[0\]\.touches/);
  });

  it('takes a sub-order that touches only paths under .claude/ as the plan’s entry for a person: regression test', () => {
    const page = subOrder('page', { touches: [claude, { path: '.claude/agents/taste.md' }] });
    assert.equal(refused(done([subOrder('api'), page])), undefined);
  });

  it('takes a sub-order that touches a path that only starts like .claude/: regression test', () => {
    const lookalike = subOrder('plugin', {
      touches: [{ path: '.claude-plugin/plugin.json' }, { path: 'src/server.ts' }],
    });
    assert.equal(refused(done([lookalike])), undefined);
  });
});

describe('planOf (ADR 0233)', () => {
  it("gives a done plan's sub-orders and alternatives, and nothing for another out doc", () => {
    const alternatives = { considered: [{ cut: 'one', whyNot: 'too big' }], whyThis: 'halves' };
    const plan = done([subOrder('api')], { alternatives });
    assert.deepEqual(planOf(plan), { subOrders: [subOrder('api')], alternatives });
    assert.deepEqual(planOf(done([subOrder('api')])), { subOrders: [subOrder('api')] });
    assert.equal(planOf({ status: 'done', summary: 'Fixed', assumptions: [] }), undefined);
    assert.equal(planOf(undefined), undefined);
  });
});
