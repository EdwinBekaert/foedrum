// The input `from: "sub-order-lines"`: the most changed lines a sub-order holds, as the Brewery's
// `planning.subOrderLines` sets it (#1802).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { inputsOf } from '../../src/brewers/attempt-inputs.ts';
import { fold } from '../../src/engine/fold.ts';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import { eventBuilders } from '../helpers/events.ts';

const batch = () => {
  const found = fold([
    eventBuilders['batch.ordered']({
      batchId: '12-1',
      order: { issue: 12 },
      routeBy: '2026-10-17T13:00:00.000Z',
    }),
  ]).batches.get('12-1');
  assert.ok(found !== undefined);
  return found;
};

const inputs: BrewerFrontmatter['inputs'] = [
  { name: 'subOrderLines', from: 'sub-order-lines', trusted: false },
];

/** inputsOf of the one input, with `subOrderLines` as its last argument. */
const read = (subOrderLines?: number) =>
  inputsOf(
    inputs,
    batch(),
    () => undefined,
    '/work',
    new Map(),
    undefined,
    [],
    false,
    undefined,
    undefined,
    () => true,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    subOrderLines,
  );

describe('the sub-order-lines input (#1802)', () => {
  it('is the Brewery number with its thousands separated, from the Brewery source', () => {
    assert.deepEqual(read(1500), [
      {
        name: 'subOrderLines',
        source: { kind: 'sub-order-lines' },
        read: { kind: 'text', text: '1,500 changed lines' },
      },
    ]);
  });

  it('is the number as written below a thousand', () => {
    assert.deepEqual(read(800)[0]?.read, { kind: 'text', text: '800 changed lines' });
  });

  it('is left out when the caller has no number', () => {
    assert.deepEqual(read(), []);
  });

  it('is a brewer input the schema accepts, and a misspelling of it is refused', () => {
    const brewer = {
      name: 'brewmaster',
      description: 'Plans.',
      version: 1,
      output: { doc: 'plan.md', schema: 'plan' },
      produces: 'report',
      tools: { allow: ['Read'], deny: [] },
      access: 'read',
      tree: 'task',
      deadline: '30m',
      maxAttempts: 2,
    };
    assert.equal(BrewerFrontmatter.safeParse({ ...brewer, inputs }).success, true);
    const misspelt = BrewerFrontmatter.safeParse({
      ...brewer,
      inputs: [{ name: 'subOrderLines', from: 'sub-order-line' }],
    });
    assert.equal(misspelt.success, false);
    assert.deepEqual(
      misspelt.error?.issues.map(({ path }) => path),
      [['inputs', 0, 'from']],
    );
  });
});
