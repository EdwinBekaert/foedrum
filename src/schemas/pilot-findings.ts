// The out doc of a brewer whose schema is `pilotFindings`: what a pilot's trial found, one finding
// for each point of its scope that it reports on (docs/design/recipes/out-doc.md).

import { outDocFrontmatter } from './out-doc.ts';
import { MOST_POINTS } from './pilot-scope.ts';
import { NonEmpty } from './step-outcome.ts';
import { z } from './zod.ts';

/** The name of the pilot findings' out doc schema (`output.schema`). */
export const PILOT_FINDINGS = 'pilotFindings';

/** The longest text of one finding. */
export const MAX_FINDING = 2000;

const Finding = z.strictObject({
  point: z.int().positive().max(MOST_POINTS),
  text: NonEmpty.max(MAX_FINDING),
});
export type PilotFinding = z.infer<typeof Finding>;

export const PilotFindingsOutDoc = outDocFrontmatter({
  findings: z.array(Finding).max(MOST_POINTS).exactOptional(),
}).superRefine((doc, ctx) => {
  const { findings = [] } = doc;
  if (new Set(findings.map(({ point }) => point)).size !== findings.length) {
    ctx.addIssue({ code: 'custom', message: 'A point has one finding', path: ['findings'] });
  }
  if (doc.status === 'done' && findings.length === 0) {
    ctx.addIssue({ code: 'custom', message: 'A done trial has a finding', path: ['findings'] });
  }
});

/** `PilotFindingsOutDoc` held to `points`, those of the scope a person approved. */
export const pilotFindingsOutDocOf = (points: readonly number[]) =>
  PilotFindingsOutDoc.superRefine((doc, ctx) => {
    for (const { point } of doc.findings ?? []) {
      if (points.includes(point)) continue;
      const message = `Point ${point} is not in the approved scope`;
      ctx.addIssue({ code: 'custom', message, path: ['findings'] });
    }
  });

/** The findings of an attempt's `output` when a pilot's trial wrote it and was done; else undefined. */
export const findingsOf = (output: unknown): readonly PilotFinding[] | undefined => {
  const read = PilotFindingsOutDoc.safeParse(output);
  return read.success && read.data.status === 'done' ? read.data.findings : undefined;
};
