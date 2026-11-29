// The verdict of a mutant that no named test and no test file of the batch covers (ADR 0489), for
// the tests of the places that list a step's mutants.

import type { MutantVerdict } from '../../src/schemas/events.ts';

// The cast goes once MutantVerdict holds the kind; until then it is the one way to name it. The
// "helper's not covered verdict" test in events.test.ts parses this value, so a wrong kind fails it.
export const notCovered = { kind: 'notCovered' } as unknown as MutantVerdict;
