// A rule of a learning list says whether it is structural or semantic, as its file does (ADR 1190a):
// a rule that does not is refused at its `ruleKind`, and the same rule that does is read. Parsed out
// docs; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { learningListOutDocOf } from '../../src/schemas/learning-list.ts';
import { cite, proposalOf } from '../helpers/learning-store.ts';

describe('learningListOutDocOf: the kind of a rule', () => {
  const schema = learningListOutDocOf(['stout'], []);
  const listing = (proposal: unknown) => ({
    status: 'needs_input',
    summary: 'Proposals to accept',
    proposals: [proposal],
  });
  const { ruleKind: _, ...unkinded } = proposalOf('wide', 'A poll names its deadline', [
    cite('1-1'),
  ]);

  it('reads a rule that says its kind', () => {
    const read = schema.safeParse(listing({ ...unkinded, ruleKind: 'structural' }));
    assert.ok(read.success, JSON.stringify(read.error?.issues));
  });

  it('refuses a rule that does not, at its ruleKind', () => {
    const read = schema.safeParse(listing(unkinded));
    assert.deepEqual(
      read.error?.issues.map(({ path }) => path),
      [['proposals', 0, 'ruleKind']],
    );
  });
});
