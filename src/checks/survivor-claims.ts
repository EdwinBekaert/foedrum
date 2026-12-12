// A brewer's answer to a survivor finding that names the test file which catches the mutant: the
// engine runs that mutant again against the named file alone, and the finding is answered only
// when it is killed. The rules are docs/design/recipes/tasting.md's.

import type { BrewerRunner } from '../engine/brewer-runner.ts';
import type { MutantRunOptions } from './mutant-run.ts';

/** What `claimed` needs: the handles `mutated` runs a mutant with, and no Brett to wrap. */
export type SurvivorClaimOptions = Omit<MutantRunOptions, 'mutates'>;

export function claimed(_options: SurvivorClaimOptions): BrewerRunner {
  throw new Error('not implemented');
}
