import { readFileSync } from 'node:fs';
import { z } from '../schemas/zod.ts';

/**
 * The version of the Foedrum that runs: its own package.json, two folders up from src/cli/ and
 * from the emitted dist/cli/ alike, never the Brewery's in the working directory.
 */
export const foedrumVersion = (): string =>
  z
    .object({ version: z.string() })
    .parse(JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')))
    .version;
