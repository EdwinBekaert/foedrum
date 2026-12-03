// The mutants Brett left unjudged as the status comment and the merge brief name them (ADR 0531).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { unjudgedTexts } from '../../src/engine/survivors.ts';
import type { MutantRecord } from '../../src/schemas/events.ts';

describe('unjudgedTexts', () => {
  const record = (extra: Partial<MutantRecord>): MutantRecord => ({
    file: 'src/a.ts',
    line: 7,
    description: 'drop the check',
    verdict: { kind: 'notJudged', why: 'the baseline did not run' },
    durationMs: 0,
    ...extra,
  });

  it('says a mutant recorded with no edit by its description', () => {
    assert.deepEqual(
      unjudgedTexts([record({}), record({ verdict: { kind: 'survived' } })], (text) => text),
      ['not judged: src/a.ts:7 drop the check: the baseline did not run'],
    );
  });

  it('says the edit of a mutant that deletes a line, whose replacement is empty', () => {
    assert.deepEqual(
      unjudgedTexts([record({ original: 'check();' })], (text) => text),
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
