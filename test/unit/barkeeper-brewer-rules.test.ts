// The rules the Barkeeper's brewer file holds for how it works with the engineer. Pure: it reads
// the file, no process starts.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const file = join(import.meta.dirname, '..', '..', 'defaults', 'brewers', 'barkeeper.md');
/** One rule of the prompt each: a list item. */
const rules = readFileSync(file, 'utf8')
  .split(/\n(?=- |\n|#)/)
  .filter((block) => block.startsWith('- '));

const oneRuleHolds = (...words: RegExp[]): void => {
  assert.ok(
    rules.some((rule) => words.every((word) => word.test(rule))),
    `no rule with ${words.join(' and ')}`,
  );
};

describe("the Barkeeper's rules for working with the engineer", () => {
  it('opens with one sentence on what waits, then short lines without hashes, paths or counts', () => {
    oneRuleHolds(/one sentence/, /\bwaits\b/, /short lines/, /hash/, /\bpath/, /\bcount/);
  });

  it('gives every decision with its question, pick, effect, evidence and risk', () => {
    oneRuleHolds(/every decision/i, /question/, /\bpick\b/, /effect/, /evidence/, /\brisk\b/);
  });

  it("sends a repair back to that batch's own brewers with a note", () => {
    oneRuleHolds(/repair/, /that batch's own brewers/, /\bnote\b/);
  });

  it('keeps numbers, dates, names and certainty in a simpler rewrite', () => {
    oneRuleHolds(/simpler/, /number/, /\bdate/, /\bname/, /certain/);
  });

  it('names held tickets when asked what waits, and says whether each can be answered now', () => {
    oneRuleHolds(/held ticket/i, /\bwaits\b/, /\beach\b/, /answered now/);
  });

  it('writes every issue and pull request number as a link', () => {
    oneRuleHolds(/\bevery\b/i, /\bissue\b/, /pull request/, /\bnumber\b/, /\blink\b/);
  });

  it('answers from foedrum show whether a named pull request can be merged', () => {
    oneRuleHolds(/`foedrum show\b/, /pull request/, /\bmerge(d|able)\b/);
  });

  it('runs foedrum show before it says that nothing waits, at the opening too', () => {
    oneRuleHolds(/`foedrum show`/, /\bbefore\b/i, /nothing waits/i, /\bopen(ing)?\b/i, /\blink\b/);
  });

  it("says every other setting is the engineer's, to explain with the exact line to change", () => {
    oneRuleHolds(/every other setting/i, /engineer/, /explain/i, /exact line/i);
  });

  it("says starting and stopping serve is the engineer's", () => {
    oneRuleHolds(/\bstart/i, /\bstop/i, /\bserve\b/, /engineer/);
  });
});
