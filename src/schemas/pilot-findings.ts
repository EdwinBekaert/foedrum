// The out doc of a brewer whose schema is `pilotFindings`: what a pilot's trial found, one finding
// for each point of its scope that it reports on (docs/design/recipes/out-doc.md).

import { z } from './zod.ts';

/** The name of the pilot findings' out doc schema (`output.schema`). */
export const PILOT_FINDINGS = 'pilotFindings';

/** The longest text of one finding. */
export const MAX_FINDING = 2000;

export const PilotFindingsOutDoc = z.custom<never>(() => {
  throw new Error('not implemented');
});
