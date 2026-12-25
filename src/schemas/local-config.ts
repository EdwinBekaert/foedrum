// .foedrum/local.jsonc: what one machine says about a Brewery, git-ignored next to its event store.

import { isAbsolute } from 'node:path';
import { LocalTime } from './commands.ts';
import { Repo } from './events.ts';
import { Command } from './primitives.ts';
import { z } from './zod.ts';

/**
 * A path on this machine, absolute, so it does not depend on the folder serve runs in: on Windows
 * with a drive or a UNC share, since `\\work` lies on the drive serve runs on.
 */
const AbsolutePath = z
  .string()
  .refine(
    (path) =>
      isAbsolute(path) &&
      (process.platform !== 'win32' || /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/])/.test(path)),
    'Must be an absolute path, on Windows with its drive',
  );

export const LocalConfig = z.strictObject({
  workRoot: AbsolutePath.optional().describe(
    "The work root; default <home>/.foedrum/<owner>.<name> of the Brewery's name",
  ),
  clones: z
    .record(Repo, AbsolutePath)
    .default({})
    .describe("The user's clone of each target repository, by owner/name"),
  keepAwake: z
    .boolean()
    .optional()
    .describe(
      "Whether brew and serve keep this machine awake while an attempt runs; before foedrum.jsonc's, default true",
    ),
  // Here alone: a command that runs on this machine never comes from a committed file.
  notify: Command.optional().describe(
    'The command serve runs when something waits on you, with a short message on its standard input',
  ),
  quietHours: z
    .strictObject({ from: LocalTime, to: LocalTime })
    .optional()
    .describe('Local times between which serve sends no notify message'),
});
export type LocalConfig = z.infer<typeof LocalConfig>;
