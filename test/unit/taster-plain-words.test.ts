// A Taster's finding starts with one plain sentence a person reads, and only then its file, line
// and rule (ADR 0386). Read from the shipped Taster's file.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { shippedBrewer } from '../helpers/shipped-brewer.ts';

describe("the default Taster's findings (ADR 0386)", () => {
  it('the taster prompt asks for a plain sentence before the file and rule', () => {
    const { brewer, instructions } = shippedBrewer('taster');
    assert.equal(brewer.output.schema, 'tasting');
    assert.match(
      instructions,
      /its first sentence \(on a plan, after the sub-order's id\) says what is wrong, why it matters and what to do, with no file, line, rule id or ADR number in it/,
    );
    assert.match(instructions, /name the rule's id after the first sentence/);
    assert.doesNotMatch(
      instructions,
      /start the `why` of a finding that breaks one with the rule's id/,
    );
  });
});
