// The out doc of a brewer whose schema is `pilotScope` (#1981): the numbered points of a pilot's
// scope, each with its token hint, which a person approves before the next step runs.

import { z } from './zod.ts';

/** The name of the pilot scope's out doc schema (`output.schema`). */
export const PILOT_SCOPE = 'pilotScope';

/** The most points a scope lists, and the longest point and token hint. */
export const MOST_POINTS = 20;
export const MAX_POINT = 300;
export const MAX_TOKEN_HINT = 100;

export const PilotScopeOutDoc = z.custom<Record<string, unknown>>((): never => {
  throw new Error('not implemented');
});
