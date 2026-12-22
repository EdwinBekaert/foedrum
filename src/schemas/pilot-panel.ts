// The out doc of a brewer whose schema is `pilotPanel`: what a person decided of a pilot's findings
// in the Panelist's session, each point in one outcome at most (docs/design/recipes/out-doc.md).

import { z } from './zod.ts';

export const PilotPanelOutDoc: z.ZodType = z.unknown().transform((): never => {
  throw new Error('not implemented');
});
