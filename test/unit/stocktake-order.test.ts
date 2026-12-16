// What a `recipe:stocktake` issue's body orders (#1888): its first line names one of the Brewery's
// repositories as `owner/name`, and an optional `lenses:` line names the lenses to run, the six
// `diff/` lenses of the recipe with none. A repository the Brewery does not list stops the batch
// with one line. Pure: the body is text anyone who may open an issue wrote.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readStocktakeOrder } from '../../src/engine/stocktake.ts';

const listed = ['acme/api', 'acme/web'];

/** The six lenses of the recipe, in its order. */
const ALL = [
  'diff/correctness',
  'diff/security',
  'diff/design-conformance',
  'diff/test-design',
  'diff/necessity',
  'diff/cross-platform',
];

/** Control characters and the Unicode line separators, which a reader of lines splits on. */
const unsafe = new RegExp(`[\\u0000-\\u001f${String.fromCodePoint(0x2028, 0x2029)}]`);

const refusal = (body: string): string => {
  const read = readStocktakeOrder(body, listed);
  assert.equal(read.kind, 'refused', JSON.stringify(read));
  return read.kind === 'refused' ? read.reason : '';
};

describe('readStocktakeOrder: the repository (#1888)', () => {
  it('names the repository of the first line and runs every lens when no lenses line is given', () => {
    assert.deepEqual(readStocktakeOrder('acme/api\n\nTake stock before the release.\n', listed), {
      kind: 'order',
      repo: 'acme/api',
      lenses: ALL,
    });
  });

  it('takes a body that is the repository alone', () => {
    assert.deepEqual(readStocktakeOrder('acme/web', listed), {
      kind: 'order',
      repo: 'acme/web',
      lenses: ALL,
    });
  });

  it('gives the repository as the Brewery spells it, whatever the case or the spaces of the line', () => {
    assert.deepEqual(readStocktakeOrder('  ACME/Api  \n', listed), {
      kind: 'order',
      repo: 'acme/api',
      lenses: ALL,
    });
  });

  it('reads a body written with CRLF line ends and a byte order mark', () => {
    const body = `${String.fromCodePoint(0xfeff)}acme/web\r\n\r\nlenses: security\r\n`;
    assert.deepEqual(readStocktakeOrder(body, listed), {
      kind: 'order',
      repo: 'acme/web',
      lenses: ['diff/security'],
    });
  });

  it('stops a repository the Brewery does not list with one line that names it', () => {
    const reason = refusal('acme/other\n');
    assert.match(reason, /acme\/other/);
    assert.doesNotMatch(reason, unsafe);
  });

  it('lists no repository by a prefix or a suffix of its name', () => {
    assert.match(refusal('acme/ap'), /acme\/ap/);
    assert.match(refusal('acme/apis'), /acme\/apis/);
    assert.match(refusal('xacme/api'), /xacme\/api/);
  });

  it('stops a body whose first line is no owner/name, with one line', () => {
    for (const body of [
      '',
      '\n\nacme/api\n',
      'Please take stock of the API',
      'https://github.com/acme/api',
      'acme/api and acme/web',
      'acme/api/extra',
    ]) {
      const reason = refusal(body);
      assert.match(reason, /\S/, JSON.stringify(body));
      assert.doesNotMatch(reason, unsafe, JSON.stringify(body));
    }
  });

  it('reads only the first line for the repository, never the second', () => {
    assert.match(refusal('Stock of the API\nacme/api\n'), /\S/);
  });

  it('never carries a line break, a control character or a long text of the first line into its one line', () => {
    const hostile = `acme/${'x'.repeat(5000)} injected line\u0007 and more`;
    const reason = refusal(hostile);
    assert.doesNotMatch(reason, unsafe);
    assert.ok(reason.length <= 300, `${reason.length} characters`);
  });
});

describe('readStocktakeOrder: the lenses (#1888)', () => {
  const lensesOf = (body: string): readonly string[] => {
    const read = readStocktakeOrder(body, listed);
    assert.equal(read.kind, 'order', JSON.stringify(read));
    return read.kind === 'order' ? read.lenses : [];
  };

  it('runs the one lens a lenses line names, so a check of the documents is a stocktake of design conformance', () => {
    assert.deepEqual(lensesOf('acme/api\nlenses: design-conformance\n'), [
      'diff/design-conformance',
    ]);
  });

  it('runs the several lenses a line names, in the recipe order, each once', () => {
    assert.deepEqual(lensesOf('acme/api\nlenses: necessity, security,correctness, security\n'), [
      'diff/correctness',
      'diff/security',
      'diff/necessity',
    ]);
  });

  it('finds the lenses line below other lines of the body', () => {
    const body =
      'acme/api\n\nDoes the code still say what docs/design says?\n\nlenses: design-conformance\n';
    assert.deepEqual(lensesOf(body), ['diff/design-conformance']);
  });

  it('reads the word lenses in any case', () => {
    assert.deepEqual(lensesOf('acme/api\nLenses: Test-Design\n'), ['diff/test-design']);
  });

  it('stops a lens the recipe has no step for, with one line that names it', () => {
    for (const name of ['speling', 'acceptance', 'plan/coverage']) {
      const reason = refusal(`acme/api\nlenses: security, ${name}\n`);
      assert.ok(reason.includes(name), reason);
      assert.doesNotMatch(reason, unsafe);
    }
  });
});
