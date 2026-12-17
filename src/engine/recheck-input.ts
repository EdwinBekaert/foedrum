// The text of the two inputs a rechecking stocktake's brewers read (ADR 1881a): the findings the last
// stocktake left open, numbered, and the files that changed since its commit. Both are lists that
// grow with the repository, so each is cut at a size, whole lines only, and says how many it left out.

import type { ReportFinding } from './stocktake.ts';

/** The most bytes of one list: a cut list names the lines it left out. */
const MAX_LIST_BYTES = 256 * 1024;

/** `lines` joined, whole lines up to `MAX_LIST_BYTES`, then `leftOut(count)` for the lines past it. */
const listed = (lines: readonly string[], leftOut: (count: number) => string): string => {
  const kept: string[] = [];
  let bytes = 0;
  for (const line of lines) {
    bytes += Buffer.byteLength(line, 'utf8') + 1;
    if (bytes > MAX_LIST_BYTES) break;
    kept.push(line);
  }
  const more = lines.length - kept.length;
  return [...kept, ...(more > 0 ? [leftOut(more)] : [])].join('\n');
};

/** `text` on one line, so a line break in model text never starts a line of the list. */
const oneLine = (text: string): string => text.replace(/\s+/gu, ' ').trim();

/**
 * One line per open finding of the last stocktake, numbered from 1 in the order given: the number
 * is how the Stocktakers' and the sceptic's out docs name the finding.
 */
export const earlierFindingsText = (findings: readonly ReportFinding[]): string =>
  findings.length === 0
    ? 'No finding of the last stocktake is still open.'
    : listed(
        findings.map(
          ({ severity, file, line, lens, confidence, what, example }, at) =>
            `${at + 1}. ${severity} ${oneLine(file)}:${line} (${oneLine(lens)}, confidence ${confidence}): ${oneLine(what)} Example: ${oneLine(example)}`,
        ),
        (count) =>
          `${count} more open findings, the last ones, are not listed: they stay open, unrechecked.`,
      );

/** One line per file name; the names are a repository's, so a line break in one is no line of the list. */
export const changedFilesText = (names: readonly string[]): string =>
  names.length === 0
    ? 'No file changed.'
    : listed(
        names.map((name) => name.replace(/[\r\n]/gu, ' ')),
        (count) => `${count} more changed files are not listed.`,
      );
