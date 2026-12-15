// The merge brief's line for a claim the Lab tech gave no note and no file (ADR 1879).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type ProofWhere, proofLines } from '../../src/engine/proof.ts';
import type { LabTechReport } from '../../src/schemas/out-doc.ts';

const where: ProofWhere = {
  proofUrl: 'https://github.com/acme/brewery/blob/foedrum/proof',
  batchId: 'web-7',
  stepId: 'verify',
};

describe('the merge brief’s line for a claim with nothing to show (ADR 1879)', () => {
  it('lists a not seen claim with no note and no file as the claim alone, with no empty parentheses', () => {
    const report: LabTechReport = {
      mode: 'text',
      claims: [{ claim: 'The flag prints json', verdict: 'not-seen' }],
    };
    const line = proofLines(report, where, (text) => text).find((each) =>
      each.startsWith('- not seen: '),
    );
    assert.equal(line, '- not seen: The flag prints json');
  });
});
