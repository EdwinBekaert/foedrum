// The pilot findings' out doc held to the points of the approved scope.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pilotFindingsOutDocOf } from '../../src/schemas/pilot-findings.ts';
import { findingsDoc } from '../helpers/pilot-findings.ts';

describe('pilotFindingsOutDocOf (#2194)', () => {
  const schema = pilotFindingsOutDocOf([1, 2]);

  it('takes a blocked trial that has no finding', () => {
    const { findings: _, ...doc } = findingsDoc([], {
      status: 'blocked',
      blockerKind: 'environment',
    });
    assert.equal(schema.safeParse(doc).success, true);
  });

  it('names every point outside the scope, at the findings', () => {
    const at = (point: number) => ({ point, text: 'An answer' });
    const read = schema.safeParse(findingsDoc([at(3), at(2), at(4)]));
    assert.deepEqual(
      read.error?.issues.map(({ path, message }) => [path, message]),
      [
        [['findings'], 'Point 3 is not in the approved scope'],
        [['findings'], 'Point 4 is not in the approved scope'],
      ],
    );
    assert.equal(schema.safeParse(findingsDoc([at(1), at(2)])).success, true);
  });
});
