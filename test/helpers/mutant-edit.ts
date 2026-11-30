// A mutant as Brett proposes it, for the tests of the places that read or run Brett's mutants.

import type { MutantEdit } from '../../src/schemas/out-doc.ts';

/** A mutant with the test files Brett expects to catch it (ADR 0489). */
export type Mutant = MutantEdit & { tests: string[] };

/** A mutant the out doc schema accepts, with the fields a test cares about written over it. */
export const mutantEdit = (fields: Partial<Mutant> = {}): Mutant => ({
  file: 'src/add.mjs',
  line: 1,
  original: 'export const add = (a, b) => a + b;',
  replacement: 'export const add = (a, b) => a - b;',
  description: 'add subtracts',
  tests: ['test/unit/add.test.ts'],
  ...fields,
});
