// The attempt ends and unmet acceptance items that become follow-on issues, for tests that drive a
// batch's steps by hand.

import type { Ending } from '../../src/engine/decide.ts';
import type { Disposition, TastingFinding } from '../../src/schemas/out-doc.ts';

/** What the brewer of `done` says it built. */
export const SUMMARY = 'Added the --json flag to status';

/** An acceptance item the change left built in part, and one it left out. */
export const inPart = {
  file: 'src/status.ts',
  line: 40,
  severity: 'minor',
  why: 'The item "share the ordering code with the pr handler" is built in part',
  introduced: true,
  confidence: 0.8,
  unmet: 'part',
} as TastingFinding;
export const absent = {
  file: 'src/flags.ts',
  line: 7,
  severity: 'major',
  why: 'The item "add a --yaml flag" is not built',
  introduced: true,
  confidence: 0.9,
  unmet: 'missing',
} as TastingFinding;

export const done = (dispositions: Disposition[] = [], summary = SUMMARY): Ending => ({
  kind: 'succeeded',
  output: { status: 'done', summary, assumptions: [], dispositions },
});

const placeOf = ({ file, line }: TastingFinding) => ({
  ...(file === undefined ? {} : { file }),
  ...(line === undefined ? {} : { line }),
});

/** A fix round's answer that it closed `finding`. */
export const fixed = (finding: TastingFinding): Disposition => ({
  ...placeOf(finding),
  disposition: 'fixed',
});

/** A fix round's answer that leaves `finding` as there before the change. */
export const leftAsPreExisting = (finding: TastingFinding): Disposition => ({
  ...placeOf(finding),
  disposition: 'pre-existing',
  why: 'It was never there',
});

/** A Taster's attempt that asks for changes over `findings`. */
export const blocked = (findings: TastingFinding[]): Ending => ({
  kind: 'blocked',
  blockerKind: 'findings',
  summary: 'Changes asked',
  findings,
});

// A stored approval holds no introduced blocker or major: the engine refuses that out doc.
const heldAsMinor = (finding: TastingFinding): TastingFinding =>
  finding.introduced ? { ...finding, severity: 'minor' } : finding;

/** A Taster's approval with `findings`, each one the change introduced kept as a minor. */
export const approved = (findings: TastingFinding[] = []): Ending => ({
  kind: 'succeeded',
  // Through JSON, as the event log keeps it: a finding's optional keys are left out.
  output: {
    status: 'done',
    summary: 'Tasted',
    assumptions: [],
    verdict: 'approve',
    findings: JSON.parse(JSON.stringify(findings.map(heldAsMinor))),
  },
});
