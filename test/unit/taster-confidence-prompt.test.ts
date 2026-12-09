// What a Taster's prompt tells it about a finding's confidence (#817): the default Taster's, and the
// pinned copy of the Taster that reads, from which the measured setups start (ADR 0352). A finding
// without a confidence is refused, so a prompt that does not ask for one makes a Taster fail.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { TastingFinding } from '../../src/schemas/out-doc.ts';

const root = resolve(import.meta.dirname, '..', '..');

const PROMPTS = {
  'the default Taster': join('defaults', 'brewers', 'taster.md'),
  'the pinned Taster that reads': join('tasting-room', 'real', 'taster-reads.md'),
};

for (const [name, path] of Object.entries(PROMPTS)) {
  describe(`${name} and a finding's confidence (#817)`, () => {
    const text = readFileSync(join(root, path), 'utf8');
    const outDoc = text.slice(text.indexOf('## Out doc'));
    const findingsLine = outDoc.split('\n').find((line) => line.startsWith('- `"findings"`'));

    it('gives an example finding the schema reads, so it shows the confidence the schema requires', () => {
      assert.ok(findingsLine !== undefined, 'the out doc section has no findings line');
      const example = /`(\{ "file": [^`]*\})`/.exec(findingsLine)?.[1];
      assert.ok(example !== undefined, 'the findings line has no example finding');
      const read = TastingFinding.safeParse(JSON.parse(example));
      assert.equal(read.success, true, read.error?.message);
    });

    it('says what confidence is, and what the two ends of its scale mean', () => {
      assert.ok(outDoc.length > 0, 'the prompt has no out doc section');
      assert.match(outDoc, /confidence/);
      // The ends of the scale of 0 to 1, each named by its number.
      assert.match(outDoc, /\b0\b[^\n]*\b1\b|\b1\b[^\n]*\b0\b/);
      assert.match(outDoc, /sure|certain/i);
    });
  });
}
