// What the engine's own runs in a step record (ADR 0069, ADR 0313, ADR 0436): a gravity reading of a
// command that exited and a Brett attempt's mutant record, with defaults the schemas accept.

import type { GravityReading, MutantRecord } from '../../src/schemas/events.ts';

type Exited = Extract<GravityReading, { result: 'exited' }>;

/** A command that exited 0 at once, with no check name: a test names the check or the setup. */
export const exitedReading = (more: Partial<Exited> = {}): Exited => ({
  result: 'exited',
  command: 'npm test',
  durationMs: 0,
  exitCode: 0,
  tail: '',
  ...more,
});

/** A mutant that survived and took no time. */
export const mutantRecord = (more: Partial<MutantRecord> = {}): MutantRecord => ({
  file: 'src/add.mjs',
  line: 1,
  description: 'add subtracts',
  verdict: { kind: 'survived' },
  durationMs: 0,
  ...more,
});
