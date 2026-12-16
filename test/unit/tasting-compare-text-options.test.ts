// The options with which --escaped runs the cases of a text a model reads with the text of a folder
// (ADR 1770): which cases, which folder of lens files, and which folder of records the run keeps.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { tastingModeOf } from '../../scripts/tasting-compare/options.ts';

const refusal = (values: Parameters<typeof tastingModeOf>[0]): string => {
  const mode = tastingModeOf(values);
  assert.ok(mode.kind === 'refused', JSON.stringify(mode));
  return mode.message;
};

describe('tastingModeOf: the escaped run of a text', () => {
  it('runs the named cases with the text of the folder, and keeps its records in the named folder', () => {
    const mode = tastingModeOf({
      escaped: true,
      cases: 'stale-list,answer-refusal',
      texts: '/tmp/texts',
      folder: 'new-1',
      runs: '3',
    });
    assert.deepEqual(mode, {
      kind: 'escaped',
      cases: ['stale-list', 'answer-refusal'],
      text: { texts: '/tmp/texts', folder: 'new-1' },
      runs: 3,
      dryRun: false,
    });
  });

  it('runs every case as shipped when none of the three is given, and the cases alone chooses cases', () => {
    assert.deepEqual(tastingModeOf({ escaped: true }), { kind: 'escaped', runs: 3, dryRun: false });
    assert.deepEqual(tastingModeOf({ escaped: true, cases: 'stale-list' }), {
      kind: 'escaped',
      cases: ['stale-list'],
      runs: 3,
      dryRun: false,
    });
  });

  it('refuses each of the three without --escaped, and takes the same with it', () => {
    assert.match(refusal({ cases: 'stale-list' }), /--cases .*--escaped/);
    assert.match(refusal({ texts: '/tmp/texts', folder: 'new-1' }), /--texts .*--escaped/);
    assert.match(refusal({ folder: 'new-1' }), /--folder .*--escaped/);
    assert.equal(
      tastingModeOf({ escaped: true, texts: '/tmp/texts', folder: 'new-1' }).kind,
      'escaped',
    );
  });

  it('refuses a folder of texts with no folder of records, and the other way round', () => {
    assert.match(refusal({ escaped: true, texts: '/tmp/texts' }), /--texts and --folder/);
    assert.match(refusal({ escaped: true, folder: 'new-1' }), /--texts and --folder/);
  });

  it('refuses a name that is no plain name, in the cases and in the folder', () => {
    assert.match(refusal({ escaped: true, cases: 'stale-list,../x' }), /--cases .*\.\.\/x/);
    assert.match(refusal({ escaped: true, cases: 'stale-list,,' }), /--cases/);
    assert.match(refusal({ escaped: true, texts: '/tmp/texts', folder: 'a/b' }), /--folder .*a\/b/);
  });
});
