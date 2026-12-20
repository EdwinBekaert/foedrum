// The shapes the adr-list tests share: records as docs/adr/ holds them, a diff coloured as git
// writes it under the shell's fixed line colours, and the sections of the command's output.
// The diff lines the builders write follow the form git prints; `recordedDiff` is what git itself
// printed (test/fixtures/git/adr-list/, whose README says how it was recorded).

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { AdrFile } from '../../src/checks/adr-records.ts';

const recording = z.object({
  git: z.string(),
  default: z.string(),
  wsErrorHighlightNone: z.string(),
});

/**
 * git's own coloured diff of a file where the line naming the first record is moved and the line
 * naming the second record is written: with the sign and text of an added line coloured apart (`default`), or as
 * one piece (`wsErrorHighlightNone`).
 */
export const recordedDiff = (form: 'default' | 'wsErrorHighlightNone'): string =>
  recording.parse(
    JSON.parse(
      readFileSync(
        join(import.meta.dirname, '..', 'fixtures', 'git', 'adr-list', 'diff.json'),
        'utf8',
      ),
    ),
  )[form];

export const recordName = (id: string): string => `${id}-record.md`;

export const recordPath = (id: string): string => `docs/adr/${recordName(id)}`;

interface RecordParts {
  title?: string;
  status?: string;
  /** The text under `## Context`, where a record names the files it is about. */
  body?: string;
  /** The text under `## Decision`; `null` for a record without that section. */
  decision?: string | null;
}

export const record = (
  id: string,
  { title = `The ${id} rule`, status = 'Accepted', body = '', decision }: RecordParts = {},
): AdrFile => ({
  name: recordName(id),
  text: [
    `# ${id}. ${title}`,
    '',
    `Date: 2026-01-01 · Status: ${status}`,
    '',
    '## Context',
    '',
    body,
    '',
    ...(decision === null ? [] : ['## Decision', '', decision ?? `Decision of ${id}.`, '']),
  ].join('\n'),
});

const ESC = '\u001b';

const paint = (colour: string, sign: string, text: string): string =>
  `${ESC}[${colour}m${sign}${ESC}[m${ESC}[${colour}m${text}${ESC}[m`;

// color.diff.new=green, color.diff.newMoved=bold cyan, color.diff.newMovedAlternative=bold yellow.
export const written = (text: string): string => paint('32', '+', text);
export const moved = (text: string): string => paint('1;36', '+', text);
export const movedAlternative = (text: string): string => paint('1;33', '+', text);
export const removed = (text: string): string => `${ESC}[31m-${text}${ESC}[m`;
export const context = (text: string): string => ` ${text}${ESC}[m`;

export const colouredDiff = (...lines: string[]): string =>
  [
    `${ESC}[1mdiff --git a/src/a.ts b/src/a.ts${ESC}[m`,
    `${ESC}[1m--- a/src/a.ts${ESC}[m`,
    `${ESC}[1m+++ b/src/a.ts${ESC}[m`,
    `${ESC}[36m@@ -1,3 +1,3 @@${ESC}[m`,
    ...lines,
    '',
  ].join('\n');

/** The lines under `## <heading>`, up to the next `## ` heading, without the blank ones. */
export const section = (output: string, heading: string): string[] => {
  const lines = output.split('\n');
  const start = lines.indexOf(`## ${heading}`);
  if (start === -1) return [];
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith('## '));
  return (end === -1 ? rest : rest.slice(0, end)).filter((line) => line !== '');
};

/** The record paths under `## Must read`, in the order the output gives them. */
export const mustRead = (output: string): string[] =>
  section(output, 'Must read').flatMap(
    (line) => line.match(/docs\/adr\/[A-Za-z0-9._-]+\.md/g) ?? [],
  );

/** The lines of `## Index` that list a record: a `- ` line, other than one that says what was left out. */
export const indexLines = (output: string): string[] =>
  section(output, 'Index').filter((line) => line.startsWith('- ') && !/left out/i.test(line));

/** The id of each index line: the first one the line holds. */
export const indexed = (output: string): string[] =>
  indexLines(output).map((line) => /\d{4,}[a-z]?/.exec(line)?.[0] ?? line);
