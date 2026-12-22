// What the tests of the round the mutants step sends back share: a survivor and a blocked end.

import type { Ending } from '../../src/engine/decide.ts';
import { mutantRecord } from './readings.ts';

export const clampSurvivor = mutantRecord({
  file: 'src/clamp.ts',
  line: 7,
  original: 'if (n > 10) return 10;',
  replacement: 'if (n >= 10) return 10;',
  description: 'clamp at ten',
});

/** An end blocked by one major finding at `file` and `line`, those in `ofGauger` the Gauger's. */
export const blockedOn = (
  file: string,
  line: number,
  why: string,
  ofGauger?: readonly number[],
): Ending => ({
  kind: 'blocked',
  blockerKind: 'findings',
  summary: why,
  findings: [{ file, line, severity: 'major', why, introduced: true, confidence: 0.9 }],
  ...(ofGauger === undefined ? {} : { ofGauger }),
});
