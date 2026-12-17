// The `earlier` list of a Stocktaker's and of the sceptic's out doc (ADR 1881a): what each says of
// the findings the last stocktake left open, by their number. Written only when earlier findings were
// given, so an out doc without it is still read as before.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { RefutationOutDoc, StocktakingOutDoc } from '../../src/schemas/out-doc.ts';

const done = { status: 'done', summary: 'Rechecked the wait', findings: [] };
const claim = {
  id: 1,
  state: 'fixed',
  file: 'src/wait.ts',
  line: 13,
  reason: 'now has a deadline',
};
const answer = { id: 1, fixed: true, reason: 'src/wait.ts:13 checks it' };

const issuesOf = (schema: typeof StocktakingOutDoc | typeof RefutationOutDoc, doc: unknown) => {
  const read = schema.safeParse(doc);
  assert.equal(read.success, false, 'the out doc should be refused');
  return read.error?.issues.map(({ path }) => path);
};

describe("a Stocktaker's out doc: what it found of each earlier finding (ADR 1881a)", () => {
  it('takes the claims as written, fixed and standing, and takes a doc with none', () => {
    const standing = { ...claim, id: 2, state: 'standing', file: 'src/moved.ts', line: 4 };
    const doc = { ...done, assumptions: [], earlier: [claim, standing] };
    assert.deepEqual(StocktakingOutDoc.parse(doc), doc);
    assert.equal('earlier' in StocktakingOutDoc.parse({ ...done, assumptions: [] }), false);
  });

  it('refuses a state other than fixed and standing, at its path', () => {
    const bad = { ...done, earlier: [claim, { ...claim, state: 'gone' }] };
    assert.deepEqual(issuesOf(StocktakingOutDoc, bad), [['earlier', 1, 'state']]);
  });

  for (const [field, value] of [
    ['id', 0],
    ['id', 1.5],
    ['line', 0],
    ['file', 'a\nb'],
    ['reason', ''],
  ] as const) {
    it(`refuses a claim whose ${field} is ${JSON.stringify(value)}, at its path`, () => {
      const bad = { ...done, earlier: [{ ...claim, [field]: value }] };
      assert.deepEqual(issuesOf(StocktakingOutDoc, bad), [['earlier', 0, field]]);
    });
  }

  it('refuses a key of a claim it does not know, at the claim', () => {
    assert.equal(StocktakingOutDoc.safeParse({ ...done, earlier: [claim] }).success, true);
    const bad = StocktakingOutDoc.safeParse({ ...done, earlier: [{ ...claim, fixed: true }] });
    assert.deepEqual(
      bad.error?.issues.map(({ code, path }) => ({ code, path })),
      [{ code: 'unrecognized_keys', path: ['earlier', 0] }],
    );
  });
});

describe("the sceptic's out doc: what it confirms of each earlier finding (ADR 1881a)", () => {
  it('takes the answers as written, and takes a doc with none', () => {
    const second = { id: 2, fixed: false, reason: 'it stands' };
    const doc = { ...done, assumptions: [], earlier: [answer, second] };
    assert.deepEqual(RefutationOutDoc.parse(doc), doc);
    assert.equal('earlier' in RefutationOutDoc.parse({ ...done, assumptions: [] }), false);
  });

  for (const [field, value] of [
    ['id', 0],
    ['fixed', 'yes'],
    ['reason', ''],
  ] as const) {
    it(`refuses an answer whose ${field} is ${JSON.stringify(value)}, at its path`, () => {
      const bad = { ...done, earlier: [{ ...answer, [field]: value }] };
      assert.deepEqual(issuesOf(RefutationOutDoc, bad), [['earlier', 0, field]]);
    });
  }

  it('refuses a key of an answer it does not know, at the answer', () => {
    assert.equal(RefutationOutDoc.safeParse({ ...done, earlier: [answer] }).success, true);
    const bad = RefutationOutDoc.safeParse({ ...done, earlier: [{ ...answer, state: 'fixed' }] });
    assert.deepEqual(
      bad.error?.issues.map(({ code, path }) => ({ code, path })),
      [{ code: 'unrecognized_keys', path: ['earlier', 0] }],
    );
  });
});
