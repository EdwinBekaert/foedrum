// The input `from: "sub-order-lines"`: the most changed lines a sub-order holds, as the Brewery's
// `planning.subOrderLines` sets it (#1802).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { inputsOf } from '../../src/brewers/attempt-inputs.ts';
import { fold } from '../../src/engine/fold.ts';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import { eventBuilders } from '../helpers/events.ts';
import { shippedBrewer } from '../helpers/shipped-brewer.ts';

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

/** inputsOf of `of`, with the Brewery's aim and most for a sub-order. */
const sized = (
  of: BrewerFrontmatter['inputs'],
  subOrderLines?: number,
  subOrderMostLines?: number,
) =>
  inputsOf(
    of,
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
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    subOrderMostLines,
  );

/** inputsOf of the one input, with `subOrderLines` the Brewery's aim. */
const read = (subOrderLines?: number) => sized(inputs, subOrderLines, 2500);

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

  it("a brewer input from sub-order-most-lines carries the Brewery's most", () => {
    const most: BrewerFrontmatter['inputs'] = [
      { name: 'mostLines', from: 'sub-order-most-lines', trusted: false },
    ];
    assert.deepEqual(sized(most, 1500, 2500), [
      {
        name: 'mostLines',
        source: { kind: 'sub-order-most-lines' },
        read: { kind: 'text', text: '2,500 changed lines' },
      },
    ]);
    assert.deepEqual(sized(most, 1500, 900)[0]?.read, { kind: 'text', text: '900 changed lines' });
    assert.deepEqual(sized(most, 1500), []);
  });

  it("the Innkeeper's inputs carry the sub-order aim and most", () => {
    const innkeeper = shippedBrewer('innkeeper');
    const size = innkeeper.brewer.inputs.filter(({ from }) => from.startsWith('sub-order-'));
    assert.deepEqual(
      sized(size, 1200, 2700).map(({ name, read }) => ({ name, read })),
      [
        { name: 'subOrderLines', read: { kind: 'text', text: '1,200 changed lines' } },
        { name: 'subOrderMostLines', read: { kind: 'text', text: '2,700 changed lines' } },
      ],
    );
    for (const name of size.map(({ name }) => name)) {
      assert.match(innkeeper.instructions, new RegExp(`\\{${name}\\}`), name);
    }
  });

  it('has the Innkeeper suggest a plan for size only past the most', () => {
    const { instructions } = shippedBrewer('innkeeper');
    assert.match(
      instructions,
      /\bSuggest a mash recipe for size only when the order is past the most\b/,
    );
    assert.match(instructions, /\bunder it, a clear order is built whole in one batch\b/);
  });

  it('has the Innkeeper keep doc lines, a reworded comment or moved tests in the build', () => {
    const { instructions } = shippedBrewer('innkeeper');
    assert.match(
      instructions,
      /\bDoc lines, a reworded comment or moved tests that go with the change are part of the build, not a second part\b/,
    );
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
