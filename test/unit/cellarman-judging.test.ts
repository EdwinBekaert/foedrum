// The default Cellarman's prompt for a review's remarks and a failing check (#1177, ADR 0432): its
// version, which is bumped when its prompt changes, and what it offers for a failing check.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';

const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
const cellarman = loaded.valid ? loaded.brewers.find('nip', 'implement') : undefined;

describe('the default Cellarman, for a review and a failing check (#1177, ADR 0432)', () => {
  it('is at a version past 25, the one before its prompt judged remarks and checks', () => {
    assert.ok(cellarman !== undefined, 'nip has no implement step');
    assert.ok(cellarman.brewer.version > 25, String(cellarman.brewer.version));
  });

  it('offers a failing check fixed, not-this-changes or a question, and no dismissal that would send it back again', () => {
    assert.ok(cellarman !== undefined, 'nip has no implement step');
    const section = cellarman.instructions
      .split('\n## ')
      .find((part) => part.startsWith('A review'));
    assert.ok(section !== undefined, 'the prompt has no section on a review and a failing check');
    const [, checks = ''] = section.split('failed its checks');
    assert.match(checks, /`"fixed"`/);
    assert.match(checks, /`"not-this-changes"`/);
    assert.match(checks, /needs_input/);
    assert.doesNotMatch(checks, /`"dismissed"`|`"pre-existing"`/);
  });

  const reviewParagraph = (): string => {
    assert.ok(cellarman !== undefined, 'nip has no implement step');
    const section = cellarman.instructions
      .split('\n## ')
      .find((part) => part.startsWith('A review'));
    assert.ok(section !== undefined, 'the prompt has no section on a review and a failing check');
    const paragraph = section.split('\n\n').find((part) => part.includes('needs no commit'));
    assert.ok(
      paragraph !== undefined,
      'the section has no paragraph on a review’s no-commit round',
    );
    return paragraph;
  };

  it('is at a version past 27, the one before its prompt limited the no-commit round of a review to a review whose every remark was given (#1323)', () => {
    assert.ok(cellarman !== undefined, 'nip has no implement step');
    assert.ok(cellarman.brewer.version > 27, String(cellarman.brewer.version));
  });

  it('says a round that dismisses every remark of a review needs no commit only when every remark was given (#1323)', () => {
    assert.match(reviewParagraph(), /only when every remark was given/);
  });

  it('names the reviews that give no remark: one with more than 30 comments, and one no longer kept (#1323)', () => {
    const paragraph = reviewParagraph();
    assert.match(paragraph, /30 comments/);
    assert.match(paragraph, /no longer kept/);
  });
});
