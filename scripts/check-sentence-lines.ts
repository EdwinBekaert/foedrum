// Part of `npm run check`: fails when a line in docs/design/ holds more than one sentence, so that
// git merges the pages sentence by sentence (ADR 1403).

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface RunDeps {
  /** The paths of the files in docs/design/, each starting `docs/design/`. */
  list: () => string[];
  read: (path: string) => string;
  out: (text: string) => void;
}

const FOLDER = 'docs/design/';

// A sentence ends at `.`, `!` or `?` followed by spaces and a capital letter, except after `e.g`
// and `i.e`. A dot inside a version, a path or a name has no space after it, so it ends nothing.
const ENDING = /(?<!\b(?:e\.g|i\.e))[.!?]\s+(?=[A-Z])/g;

// The sentences of one line of prose.
export const sentences = (line: string): string[] => {
  // Same length, so that an index found in the hidden text cuts the line itself.
  const hidden = line.replace(/`[^`]*`/g, (span) => 'x'.repeat(span.length));
  const parts: string[] = [];
  let start = 0;
  for (const ending of hidden.matchAll(ENDING)) {
    parts.push(line.slice(start, ending.index + 1));
    start = ending.index + ending[0].length;
  }
  parts.push(line.slice(start));
  return parts.map((part) => part.trim()).filter((part) => part !== '');
};

// A list item or a table row stays one line, since a table row cannot be split.
const ONE_LINE = /^\s*(?:[-*+]|\d+[.)])\s|^\s*\|/;
const FENCE = /^\s*(?:```|~~~)/;

// The 1-based numbers of the lines of a Markdown text that hold more than one sentence.
export const longLines = (text: string): number[] => {
  const numbers: number[] = [];
  let fenced = false;
  text.split('\n').forEach((line, index) => {
    if (FENCE.test(line)) fenced = !fenced;
    else if (!fenced && !ONE_LINE.test(line) && sentences(line).length > 1) numbers.push(index + 1);
  });
  return numbers;
};

// The command without the process: 1 when a line of a page holds more than one sentence, else 0.
export const run = ({ list, read, out }: RunDeps): number => {
  let code = 0;
  for (const path of list().filter((name) => name.endsWith('.md'))) {
    for (const number of longLines(read(path))) {
      out(`${path}:${number}: more than one sentence on a line; start a new line after each one\n`);
      code = 1;
    }
  }
  return code;
};

/**
 * run over the pages of docs/design/ under `root`, only when the file is the script run
 * (`isMain`), else undefined, so the script's last line has no branch of its own and both cases
 * run under a test.
 */
export const exitCodeWhenMain = (
  isMain: boolean,
  root: string,
  out: (text: string) => void,
): number | undefined =>
  isMain
    ? run({
        list: () =>
          readdirSync(join(root, FOLDER), { recursive: true, encoding: 'utf8' }).map(
            (name) => `${FOLDER}${name.replaceAll('\\', '/')}`,
          ),
        read: (path) => readFileSync(join(root, path), 'utf8'),
        out,
      })
    : undefined;

process.exitCode = exitCodeWhenMain(
  import.meta.main,
  process.cwd(),
  process.stdout.write.bind(process.stdout),
);
