// Ids that become path segments on the state branch: batch and step ids
// (docs/design/engine/state-branch.md).

import { z } from './zod.ts';

// Lower case, so two ids never share a folder on a case-insensitive file system; a letter or
// digit at both ends, so no `.`, `..`, hidden or trailing-dot names (Windows drops a trailing
// dot); and no name Windows reserves for a device, with or without an extension. One regex, so
// the generated JSON Schema checks exactly what zod checks.
const segment =
  /^(?!(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$))[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/;

/** A batch or step id: one path segment on every operating system, at most 64 characters. */
export const PathSafeId = z
  .string()
  .regex(
    segment,
    'Must be 1 to 64 lower-case letters, digits, ".", "_" or "-", start and end with a letter or digit, and not be a Windows device name',
  );

/**
 * A session id an agent gave: it names the scout folder `foedrum-scout-<id>` and stands on the
 * command line that resumes the session, so it is one path segment of at most 64 characters with
 * no option, space or operator. Either case, since claude's UUIDs may be upper case; the folder
 * name carries a prefix, so a Windows device name is no risk here.
 */
export const SessionId = z
  .string()
  .regex(
    /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,62}[A-Za-z0-9])?$/,
    'Must be 1 to 64 letters, digits, ".", "_" or "-", start and end with a letter or digit',
  );

// Passed on the agent's command line, which on Windows runs through a shell: no spaces, quotes or
// operators, and no leading dash that could read as an option. Here and not in models.ts, which
// imports the schemas that import the command line module.
export const ModelId = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9._:-]{0,127}(?:\[1m\])?$/,
    'Must be a model id or family such as "claude-sonnet-5-5" or "sonnet"',
  );

/** `owner/name` of a GitHub repository; neither part may be `.`, `..` or start with `-`. */
export const Repo = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9-]*\/(?!\.\.?$)[\w.][\w.-]*$/, 'Must be owner/name');

/**
 * A lens by its folder and file name: `diff/<name>` reviews a diff and `plan/<name>` a plan, as
 * `lenses/<folder>/<name>.md` holds them.
 */
export const LensName = z
  .string()
  .regex(
    new RegExp(`^(?:diff|plan)/${segment.source.slice(1)}`),
    'Must be diff/<name> or plan/<name>, with a name of 1 to 64 lower-case letters, digits, ".", "_" or "-" that starts and ends with a letter or digit and is not a Windows device name',
  );

/**
 * The short name of a target repository in the Brewery's config, the start of the batch ids of its
 * claimed issues (`<alias>-<issue>`): a lower-case letter, then letters and digits, at
 * most 20 in all. It starts with a letter, so it never begins a Brewery issue's `<issue>-<n>`, and
 * has no hyphen, so the issue that follows it is never ambiguous.
 */
export const RepositoryAlias = z
  .string()
  .regex(
    /^[a-z][a-z0-9]{0,19}$/,
    'Must be 1 to 20 lower-case letters and digits, starting with a letter',
  );
