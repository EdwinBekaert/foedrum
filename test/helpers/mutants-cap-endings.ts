// How the steps of a batch end, as the tests of the mutants cap play them: Brett's end with
// survivors, and a Taster's that asks for a change.

import type { Ending } from '../../src/engine/decide.ts';
import type { MutantRecord } from '../../src/schemas/events.ts';

/** A taste that asks for a change: blocked by one finding in a file no brewer is barred from. */
export const asksForChange: Ending = {
  kind: 'blocked',
  blockerKind: 'findings',
  summary: 'one change is asked for',
  findings: [
    {
      file: 'src/name.ts',
      line: 1,
      severity: 'major',
      why: 'rename the helper',
      introduced: true,
      confidence: 1,
    },
  ],
};

/** Brett's end when `survivors` lived: blocked by findings, one for each, at `file` when given. */
export const lived = (survivors: readonly MutantRecord[], file?: string): Ending => ({
  kind: 'blocked',
  blockerKind: 'findings',
  summary: `the tests let ${survivors.length} mutants survive`,
  findings: survivors.map((survivor) => ({
    file: file ?? survivor.file,
    line: survivor.line,
    severity: 'major',
    why: `the tests let a mutant survive: ${survivor.description}`,
    introduced: true,
    confidence: 1,
  })),
});
