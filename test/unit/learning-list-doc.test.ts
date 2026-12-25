// What a learning list reads as when its check keeps no proposal, and when it has no check: what
// the done out doc keeps of the listing. Parsed out docs; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { leftOutLine } from '../../src/engine/learning-list.ts';
import { learningListOutDocOf } from '../../src/engine/learning-list-doc.ts';
import { proposalOf } from '../helpers/learning-store.ts';

const proposals = [
  proposalOf('wide', 'wide text', [{ batch: 'b1', step: 'taste', attempt: 1 }], {}),
];
const listing = {
  status: 'needs_input',
  summary: 'Proposals to accept',
  assumptions: ['one batch'],
  proposals,
};
const refused = [{ id: 'wide', why: '1 of 2 batches that count cite it' }];
const keepsNone = () => learningListOutDocOf(['stout'], () => ({ kept: [], refused }));

describe('learningListOutDocOf: a list whose check keeps no proposal', () => {
  const done = {
    status: 'done',
    summary: leftOutLine(refused, 1),
    assumptions: ['one batch'],
  };

  it('reads as done, saying what was left out', () => {
    assert.deepEqual(keepsNone().parse(listing), done);
  });

  it('keeps the dispositions of the listing', () => {
    const dispositions = [{ disposition: 'dismissed', why: 'the line is not there' }];
    assert.deepEqual(keepsNone().parse({ ...listing, dispositions }), { ...done, dispositions });
  });
});

describe('learningListOutDocOf: a list with no check, and a doc that lists nothing', () => {
  it('asks about every proposal without a check', () => {
    const read = learningListOutDocOf(['stout']).parse(listing);
    assert.equal(read.status, 'needs_input');
    assert.equal(read.status === 'needs_input' && read.questions.length, 1);
  });

  it('gives a blocked out doc as it is', () => {
    const blocked = {
      status: 'blocked',
      summary: 'No attempt to read',
      assumptions: [],
      blockerKind: 'environment',
    };
    const read = keepsNone().safeParse(blocked);
    assert.equal(read.data?.status, 'blocked', JSON.stringify(read.error?.issues));
  });
});
