// The mutants Brett left unjudged as the status comment and the merge brief name them (ADR 0531).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { survivorFinding, unjudgedTexts } from '../../src/engine/survivors.ts';
import type { MutantRecord } from '../../src/schemas/events.ts';
import { TastingFinding } from '../../src/schemas/out-doc.ts';

describe('survivorFinding (#817)', () => {
  const survivor: MutantRecord = {
    file: 'src/a.ts',
    line: 7,
    description: 'drop the check',
    original: 'check();',
    replacement: 'skip();',
    verdict: { kind: 'survived' },
    durationMs: 0,
  };

  // No model is behind it: the tests were run and the mutant lived, so the engine is as sure as it
  // can be.
  it('is a finding with the confidence 1, which the finding schema reads', () => {
    const finding = survivorFinding(survivor);
    assert.equal(finding.confidence, 1);
    assert.deepEqual(TastingFinding.parse(finding), finding);
  });
});

describe('unjudgedTexts', () => {
  const record = (extra: Partial<MutantRecord>): MutantRecord => ({
    file: 'src/a.ts',
    line: 7,
    description: 'drop the check',
    original: 'check();',
    replacement: 'skip();',
    verdict: { kind: 'notJudged', why: 'the baseline did not run' },
    durationMs: 0,
    ...extra,
  });

  it('names the unjudged mutants only, each with its edit and why', () => {
    assert.deepEqual(
      unjudgedTexts([record({}), record({ verdict: { kind: 'survived' } })], (text) => text),
      ['not judged: src/a.ts:7 check(); → skip();: the baseline did not run'],
    );
  });

  it('says the edit of a mutant that deletes a line, whose replacement is empty', () => {
    assert.deepEqual(
      unjudgedTexts([record({ replacement: '' })], (text) => text),
      ['not judged: src/a.ts:7 check(); → : the baseline did not run'],
    );
  });

  it('names nothing for no mutants', () => {
    assert.deepEqual(
      unjudgedTexts(undefined, (text) => text),
      [],
    );
  });
});
