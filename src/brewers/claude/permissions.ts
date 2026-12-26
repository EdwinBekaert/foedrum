// claude's own permission rules and the check of its settings file, in claude's words. The rules are
// docs/design/recipes/how-a-brewer-runs.md's.

import type { AttemptSettings as Settings } from '../../schemas/attempt-settings.ts';
import { z } from '../../schemas/zod.ts';

const notImplemented = (): never => {
  throw new Error('not implemented');
};

export type AttemptSettings = Settings;
export const AttemptSettings: z.ZodType<Settings> = z.custom<Settings>(notImplemented);

/** The deny rules every attempt has, given the rules it allows. */
export const alwaysDenied = (_allow: readonly string[]): string[] => notImplemented();
