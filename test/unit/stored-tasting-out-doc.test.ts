// A Taster's out doc stored before the confidence field existed still reads (#817, ADR 0817); the
// out doc a Taster writes now must give one.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { StoredTastingOutDoc, TastingOutDoc, tastingOf } from '../../src/schemas/out-doc.ts';
import { stored } from '../helpers/stored-finding.ts';

const finding = {
  file: 'src/a.ts',
  line: 3,
  severity: 'major',
  why: 'Wrong',
  introduced: true,
  confidence: 0.9,
};
const changes = { status: 'done', summary: 'Tasted', verdict: 'changes' } as const;

describe('a Taster out doc stored without confidences', () => {
  const old = { ...changes, findings: [stored(finding)] };

  it('is read by the engine as before, its verdict and findings kept', () => {
    assert.deepEqual(tastingOf(old), { verdict: 'changes', findings: [stored(finding)] });
  });

  it('is refused as written: a Taster gives each finding a confidence', () => {
    const read = TastingOutDoc.safeParse(old);
    assert.equal(read.success, false);
    assert.deepEqual(
      read.error?.issues.map(({ path }) => path),
      [['findings', 0, 'confidence']],
    );
    assert.equal(TastingOutDoc.safeParse({ ...changes, findings: [finding] }).success, true);
  });

  it('still holds a stored confidence to the scale', () => {
    const read = StoredTastingOutDoc.safeParse({
      ...changes,
      findings: [{ ...finding, confidence: 1.5 }],
    });
    assert.deepEqual(
      read.error?.issues.map(({ path }) => path),
      [['findings', 0, 'confidence']],
    );
  });
});
