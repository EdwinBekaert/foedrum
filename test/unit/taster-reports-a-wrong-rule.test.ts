// A house-yeast rule was learned from earlier reviews and can be wrong or out of date, so the
// default Taster reports the rule itself as a finding, with its id, instead of holding a change
// to it. Read from the shipped Taster's file.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { shippedBrewer } from '../helpers/shipped-brewer.ts';

describe("the default Taster's house rules (#1162, ADR 0437)", () => {
  const instructions = (): string => shippedBrewer('taster').instructions;

  it('says a rule was learned from earlier reviews and can be wrong or out of date', () => {
    assert.match(instructions(), /learned from earlier reviews/);
    assert.match(instructions(), /can be wrong or out of date/);
  });

  it('asks for the rule itself as a finding, with its id, when following it would make the change worse', () => {
    assert.match(instructions(), /would make (?:this|the) change worse/);
    assert.match(instructions(), /report the rule itself as a finding[^\n]*\bid\b/i);
    assert.match(
      instructions(),
      /(?:instead of|rather than) holding the change to (?:it|the rule)/,
    );
  });

  it('asks for the rule itself as a finding when the change deliberately alters what the rule describes', () => {
    assert.match(instructions(), /deliberately (?:alters|changes) what (?:a|the) rule describes/);
  });

  /** The line of the prompt that speaks of a rule's exception, or none. */
  const exceptionLine = (): string =>
    instructions()
      .split('\n')
      .find((line) => line.includes('`Do not apply when`')) ?? '';

  it("asks to read a rule's `Do not apply when` before holding a change to the rule (#1725)", () => {
    const sentence =
      exceptionLine()
        .split(/(?<=\.)\s+/)
        .find((each) => each.includes('`Do not apply when`')) ?? '';
    assert.match(sentence, /\bbefore\b/i);
    assert.match(sentence, /\bhold/i);
  });

  it('asks not to hold a change that is the case of the exception, and to name the exception in the review (#1725)', () => {
    assert.match(exceptionLine(), /(?:do not|don't|never) hold/i);
    assert.match(exceptionLine(), /\bname[sd]?\b[^.]*\bexception\b[^.]*\b(?:review|summary)\b/i);
  });

  it('raises the version of the default Taster, whose prompt changed', () => {
    const found = shippedBrewer('taster');
    assert.equal(found.brewer.name, 'taster');
    assert.ok(found.brewer.version > 13, String(found.brewer.version));
  });

  it("still asks for the id of a rule a finding breaks after the finding's first sentence (regression test, #1162)", () => {
    assert.match(instructions(), /name the rule's id after the first sentence/);
    assert.match(instructions(), /with no file, line, rule id or ADR number in it/);
  });
});
