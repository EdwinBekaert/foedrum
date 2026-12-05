// A brewed sub-order never waits for a person's entry (ADR 1266): nothing marks that entry done, so
// the brewed one would wait for it forever, holding its order's open slot. The plan schema refuses it
// at the dependency. Pure.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readOutDoc } from '../../src/schemas/out-doc.ts';
import { PlanOutDoc } from '../../src/schemas/plan.ts';

const subOrder = (id: string, more: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  title: `Build ${id}`,
  repo: 'acme/api',
  size: { lines: 300, mechanism: 'one endpoint and its handler' },
  doneWhen: 'GET /health answers 200',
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
