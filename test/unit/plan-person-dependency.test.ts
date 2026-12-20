// A brewed sub-order never waits for a person's entry: nothing marks that entry done, so
// the brewed one would wait for it forever, holding its order's open slot. The plan schema refuses it
// at the dependency. Pure.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readOutDoc } from '../../src/schemas/out-doc.ts';
import { PlanOutDoc, planOutDocOf } from '../../src/schemas/plan.ts';

const subOrder = (id: string, more: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  title: `Build ${id}`,
  repo: 'acme/api',
  size: { lines: 300, mechanism: 'one endpoint and its handler' },
  doneWhen: ['GET /health answers 200'],
  touches: [{ path: `src/${id}.ts` }],
  dependencies: [],
  recipe: 'tdd',
  why: 'a behaviour a test can pin',
  ready: true,
  ...more,
});

/** Why the plan is invalid, or undefined when it reads. */
const refused = (subOrders: unknown[]): string | undefined => {
  const frontmatter = { status: 'done', summary: 'A plan', assumptions: [], subOrders };
  const read = readOutDoc(`---\n${JSON.stringify(frontmatter)}\n---\n# Plan\n`, PlanOutDoc);
  return read.valid ? undefined : read.reason;
};

const page = (id: string, more: Record<string, unknown> = {}) =>
  subOrder(id, { touches: [{ path: '.claude/rules/demo.md' }], ...more });
const waitsFor = (on: string) => ({ dependencies: [{ on, kind: 'code' }] });

describe('a dependency on a person’s entry (ADR 1266)', () => {
  it('is refused for a brewed sub-order, at the dependency', () => {
    const reason = refused([page('page'), subOrder('api', waitsFor('page'))]);
    assert.match(reason ?? '', /subOrders\[1\]\.dependencies\[0\]\.on/);
    assert.match(reason ?? '', /for a person/);
  });

  it('is refused by a release dependency too', () => {
    const dependencies = [{ on: 'page', kind: 'release' }];
    const reason = refused([page('page'), subOrder('api', { dependencies })]);
    assert.match(reason ?? '', /subOrders\[1\]\.dependencies\[0\]\.on/);
  });

  it('is accepted for another person’s entry: nothing brews either', () => {
    assert.equal(refused([page('page'), page('agents', waitsFor('page'))]), undefined);
  });

  it('is accepted when the same dependency is on a brewed sub-order: regression test', () => {
    assert.equal(refused([subOrder('lib'), subOrder('api', waitsFor('lib'))]), undefined);
  });

  it('is accepted for a person’s entry that waits for a brewed one: regression test', () => {
    assert.equal(refused([subOrder('api'), page('page', waitsFor('api'))]), undefined);
  });
});

describe('a branch dependency (issue #1940)', () => {
  const onBranch = (on: string) => ({ dependencies: [{ on, kind: 'branch' }] });

  it('a brewed sub-order with a branch dependency is refused by the plan schema', () => {
    const reason = refused([subOrder('lib'), subOrder('api', onBranch('lib'))]);
    assert.match(reason ?? '', /subOrders\[1\]\.dependencies\[0\]/);
    assert.match(reason ?? '', /only a person.s entry/i);
  });

  it('refuses only the brewed sub-order: the person’s entry beside it keeps its branch dependency', () => {
    const reason = refused([
      subOrder('lib'),
      page('page', onBranch('lib')),
      subOrder('api', onBranch('lib')),
    ]);
    assert.match(reason ?? '', /subOrders\[2\]\.dependencies\[0\]/);
    assert.doesNotMatch(reason ?? '', /subOrders\[1\]/);
  });

  it('is accepted for a person’s entry that waits for a brewed sub-order’s branch', () => {
    assert.equal(refused([subOrder('api'), page('page', onBranch('api'))]), undefined);
  });

  it('is accepted for a person’s entry listed before the brewed sub-order it waits for', () => {
    assert.equal(refused([page('page', onBranch('api')), subOrder('api')]), undefined);
  });
});

describe('a plan of person’s entries only (ADR 1266)', () => {
  /** Why the brewer's plan is invalid, as the plan step reads it, or undefined when it reads. */
  const refusedAtTheStep = (subOrders: unknown[], status = 'done'): string | undefined => {
    const questions = [
      { q: 'Which?', options: ['a', 'b'], recommended: 'a', whyBlocking: 'It decides the cut' },
    ];
    const frontmatter = {
      status,
      summary: 'A plan',
      assumptions: [],
      subOrders,
      ...(status === 'needs_input' ? { questions } : {}),
    };
    const read = readOutDoc(
      `---\n${JSON.stringify(frontmatter)}\n---\n# Plan\n`,
      planOutDocOf(['tdd']),
    );
    return read.valid ? undefined : read.reason;
  };

  it('is refused at the sub-orders: no brewed entry, so the order would never end', () => {
    const reason = refusedAtTheStep([page('page'), page('agents')]);
    assert.match(reason ?? '', /at subOrders$/);
    assert.match(reason ?? '', /A done plan has a brewed sub-order/);
  });

  it('is refused for a single entry too', () => {
    assert.match(refusedAtTheStep([page('page')]) ?? '', /A done plan has a brewed sub-order/);
  });

  it('is accepted with one brewed sub-order beside: regression test', () => {
    assert.equal(refusedAtTheStep([page('page'), subOrder('api')]), undefined);
  });

  it('is accepted for a path that only starts like .claude/: regression test', () => {
    const near = subOrder('plugin', { touches: [{ path: '.claude-plugin/plugin.json' }] });
    assert.equal(refusedAtTheStep([near]), undefined);
  });

  it('is accepted when the plan waits for an answer, with no entry brewed yet', () => {
    assert.equal(refusedAtTheStep([page('page')], 'needs_input'), undefined);
  });
});
