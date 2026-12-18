// Which changed text needs the code of the same change: a brewer file that declares an input the
// base's brewer schema refuses can merge only with the change that makes the schema accept it.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { FileAt } from '../../src/engine/look-before-merging.ts';
import { textNeedingCode } from '../../src/engine/text-needs-code.ts';

const SINCE = 'a'.repeat(40);
const COMMIT = 'b'.repeat(40);
const SCHEMA = 'schemas/brewer.json';

const schemaWith = (pattern: string): string =>
  JSON.stringify({
    oneOf: [{ properties: { inputs: { items: { properties: { from: { pattern } } } } } }],
  });
/** What the base's schema accepts: `order`, `plan` and a step. */
const BASE = schemaWith('^(?:order|plan|step:(.+))$');

const brewer = (...from: string[]): string =>
  `---\n${JSON.stringify({ inputs: from.map((each, at) => ({ name: `input${at}`, from: each })) })}\n---\n# Brewer\n`;

/** The files at the tip, and the schema at the base; every read is recorded. */
const repository = (tip: Record<string, FileAt>, base: FileAt | 'missing' = { text: BASE }) => {
  const reads: string[] = [];
  const fileAt = async (at: string, path: string): Promise<FileAt> => {
    reads.push(`${at === SINCE ? 'base' : 'tip'}:${path}`);
    if (at !== SINCE) return tip[path];
    return path === SCHEMA && base !== 'missing' ? base : undefined;
  };
  return { fileAt, reads };
};

const A = 'defaults/brewers/a.md';
const B = 'defaults/brewers/b.md';

describe('textNeedingCode', () => {
  it('names a brewer file whose input the base refuses, and not one whose inputs it accepts', async () => {
    const { fileAt } = repository({
      [A]: { text: brewer('order', 'step:plan') },
      [B]: { text: brewer('order', 'earlier-findings') },
    });
    assert.deepEqual(await textNeedingCode([A, B], SINCE, COMMIT, fileAt), [B]);
  });

  it('keeps the order of the files, whichever ones need the code', async () => {
    const { fileAt } = repository({
      [A]: { text: brewer('changed-files') },
      [B]: { text: brewer('order') },
      'defaults/brewers/c.md': { text: brewer('earlier-findings') },
    });
    const files = [A, B, 'defaults/brewers/c.md'];
    assert.deepEqual(await textNeedingCode(files, SINCE, COMMIT, fileAt), [
      A,
      'defaults/brewers/c.md',
    ]);
  });

  it('reads the pattern whole: a name that only starts like an accepted one is refused', async () => {
    const { fileAt } = repository({ [A]: { text: brewer('plan-entry') } });
    assert.deepEqual(await textNeedingCode([A], SINCE, COMMIT, fileAt), [A]);
  });

  it('reads nothing when no changed file is a brewer file', async () => {
    const { fileAt, reads } = repository({});
    const files = ['defaults/lenses/diff/correctness.md', 'defaults/brewers/deep/x.md', 'src/a.ts'];
    assert.deepEqual(await textNeedingCode(files, SINCE, COMMIT, fileAt), []);
    assert.deepEqual(reads, []);
  });

  it('names nothing for a brewer file with no inputs, a deleted one or one it cannot read', async () => {
    const { fileAt } = repository({
      [A]: { text: `---\n{ "name": "a" }\n---\n` },
      [B]: { unread: 'too large' },
    });
    const files = [A, B, 'defaults/brewers/gone.md'];
    assert.deepEqual(await textNeedingCode(files, SINCE, COMMIT, fileAt), []);
  });

  it('names nothing for a brewer file whose frontmatter it cannot parse', async () => {
    const { fileAt } = repository({ [A]: { text: 'no frontmatter at all' } });
    assert.deepEqual(await textNeedingCode([A], SINCE, COMMIT, fileAt), []);
  });

  for (const [name, base] of [
    ['has no brewer schema', 'missing'],
    ['has a brewer schema it cannot read', { unread: 'too large' }],
    ['has a brewer schema that is no JSON', { text: 'not json' }],
    ['has a brewer schema with no pattern for the sources', { text: '{"oneOf":[{}]}' }],
  ] as const) {
    it(`names nothing when the base ${name}: it says nothing of a file it cannot compare with`, async () => {
      const { fileAt } = repository({ [A]: { text: brewer('earlier-findings') } }, base);
      assert.deepEqual(await textNeedingCode([A], SINCE, COMMIT, fileAt), []);
    });
  }
});
