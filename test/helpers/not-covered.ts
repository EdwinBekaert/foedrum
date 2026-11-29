// The verdict of a mutant that no named test and no test file of the batch covers (ADR 0489), for
// the tests of the places that list a step's mutants.

import type { MutantVerdict } from '../../src/schemas/events.ts';

export const notCovered = { kind: 'notCovered' } as unknown as MutantVerdict;
