// The text of the two inputs a rechecking stocktake's brewers read: the findings the last
// stocktake left open, numbered, and the files that changed since its commit. Both are lists that
// grow with the repository, so each is cut at a size, whole lines only, and says how many it left out.

import { flatLine } from '../brewers/input-text.ts';
import type { ReportFinding } from './stocktake.ts';

/** The most bytes of one list: a cut list names the lines it left out. */
export const MAX_LIST_BYTES = 256 * 1024;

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

/** A finding as one numbered line: the model's text in it never starts a line of its own. */
export const findingLine = (finding: ReportFinding, number: number): string => {
  const { severity, file, line, lens, confidence, what, example, needsValidation } = finding;
  // As in the report, a finding nobody confirmed shows no severity, and the fact that would settle it.
  const [rank, needs] =
    needsValidation === undefined
      ? [severity, '']
      : ['needs validation', ` Needs: ${flatLine(needsValidation)}`];
  return `${number}. ${rank} ${flatLine(file)}:${line} (${flatLine(lens)}, confidence ${confidence}): ${flatLine(what)} Example: ${flatLine(example)}${needs}`;
};

/**
 * One line per open finding of the last stocktake, numbered from 1 in the order given: the number
 * is how the Stocktakers' and the sceptic's out docs name the finding. With `step`, only that
 * step's findings, each still under its number among all of them.
 */
export const earlierFindingsText = (findings: readonly ReportFinding[], step?: string): string => {
  const lines = findings.flatMap((finding, at) =>
    step === undefined || finding.step === step ? [findingLine(finding, at + 1)] : [],
  );
  const open = step === undefined ? 'still open' : 'open for this step';
  return lines.length === 0
    ? `No finding of the last stocktake is ${open}.`
    : listed(
        lines,
        (count) =>
          `${count} more open findings, the last ones, are not listed: they stay open, unrechecked.`,
      );
};

/**
 * One line per file name; the names are a repository's, so a line break in one is no line of the
 * list. `cut` says git's own answer was stopped, so more names exist than were read, and how many is
 * not known.
 */
export const changedFilesText = (names: readonly string[], cut = false): string => {
  const lines = [
    ...(names.length === 0
      ? []
      : [
          listed(
            names.map((name) => name.replace(/[\r\n]/gu, ' ')),
            (count) => `${count} more changed files are not listed.`,
          ),
        ]),
    ...(cut ? ['More changed files, past what git printed, are not listed.'] : []),
  ];
  return lines.length === 0 ? 'No file changed.' : lines.join('\n');
};
