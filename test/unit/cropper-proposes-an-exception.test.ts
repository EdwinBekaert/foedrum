// The cropper proposes a do-not-apply-when for a rule that is argued as not applying in more than one
// batch (#2061): the shipped Cropper's prompt says when to, the house-yeast design page says it, and
// a new ADR records it, amending 1725's. Read from the shipped files; no process starts.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS } from '../../src/engine/brewery-files.ts';
import { shippedBrewer } from '../helpers/shipped-brewer.ts';

const root = join(FOEDRUM_DEFAULTS, '..');
const read = (...path: string[]) => readFileSync(join(root, ...path), 'utf8');

describe("the default Cropper's do-not-apply-when proposal (#2061)", () => {
  const instructions = (): string => shippedBrewer('cropper').instructions;

  /** The lines of the prompt that speak of an `exception` proposal. */
  const exceptionLines = (): string[] =>
    instructions()
      .split('\n')
      .filter((line) => line.includes('`exception`'));

  it('describes the dismissed lines of its learnings, which name a rule a finding was dismissed for', () => {
    assert.match(instructions(), /`dismissed`|\bdismissed\b/i);
  });

  it('names the kind `exception` and what it proposes: a `do not apply when` for one rule', () => {
    assert.ok(exceptionLines().length > 0, instructions());
    assert.match(exceptionLines().join('\n'), /do not apply when/i);
  });

  it('lists the fields of an exception: its rule, its case and its sources', () => {
    const fields = exceptionLines().join('\n');
    assert.match(fields, /`rule`/);
    assert.match(fields, /`case`/);
    assert.match(fields, /`sources`/);
  });

  it('asks for one only when the same rule was argued as not applying in more than one batch', () => {
    assert.match(exceptionLines().join('\n'), /more than one batch/i);
  });

  it('says never to propose one for a single dismissal', () => {
    assert.match(exceptionLines().join('\n'), /(?:never|not)[^.]*(?:single|one) dismissal/i);
  });

  it('says never to propose one for a rule that already has a `Do not apply when`', () => {
    assert.match(exceptionLines().join('\n'), /already has/i);
  });

  it('raises the version of the default Cropper, whose prompt changed', () => {
    const found = shippedBrewer('cropper');
    assert.equal(found.brewer.name, 'cropper');
    assert.ok(found.brewer.version > 3, String(found.brewer.version));
  });

  it('names exceptions in the description of the default Cropper', () => {
    assert.match(shippedBrewer('cropper').brewer.description, /\bexceptions?\b/i);
  });

  it('says a house rule the default Cropper follows can still be one it proposes to merge or retire', () => {
    const permitted = instructions()
      .split(/\n|(?<=[.!?])\s+/)
      .filter((sentence) => /\bfollow/i.test(sentence))
      .filter((sentence) => /\bmerged?\b/i.test(sentence) && /\bretired?\b/i.test(sentence))
      .filter((sentence) => /\b(?:can|may) still\b/i.test(sentence))
      .filter((sentence) => !/\b(?:never|not)\b[^.]*\b(?:merged?|retired?)\b/i.test(sentence));
    assert.ok(permitted.length > 0, instructions());
  });

  it('raises the default Cropper past version 5 for its new description and prompt', () => {
    const { version } = shippedBrewer('cropper').brewer;
    assert.ok(version > 5, String(version));
  });
});

describe('the do-not-apply-when proposal in the docs (#2061)', () => {
  const adrs = readdirSync(join(root, 'docs', 'adr'));
  const name = adrs.find((file) => file.startsWith('2061-'));

  it('is in the house-yeast design page: the curation the cropper proposes, and the dismissed line', () => {
    const text = read('docs', 'design', 'house-yeast.md');
    const curated = text.split('\n').find((line) => line.startsWith('4. **Curated:**')) ?? '';
    assert.match(curated, /do not apply when|doNotApplyWhen|exception/i);
    const learnings =
      text.split('\n').find((line) => line.startsWith('The `learnings` input holds')) ?? '';
    assert.match(learnings, /dismissed/i);
  });

  it('has a new ADR 2061 that amends 1725 and says when the cropper proposes an exception', () => {
    assert.ok(name !== undefined, 'no docs/adr/2061-*.md');
    const text = read('docs', 'adr', name);
    assert.match(text, /^# 2061\. /m);
    const status = text.split('\n').find((line) => line.startsWith('Date: ')) ?? '';
    assert.match(status, /Amends[^·]*\[1725\]\(1725-[^)]+\.md\)/);
    const linked = [...status.matchAll(/\]\((\d{4}[a-z]?-[^)]+\.md)\)/g)].map(
      (match) => match[1] ?? '',
    );
    for (const file of linked) assert.ok(adrs.includes(file), file);
    assert.match(text, /more than one batch/i);
    assert.match(text, /dismissed/i);
  });
});
