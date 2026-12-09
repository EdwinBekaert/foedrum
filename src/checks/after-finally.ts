// The branch V8 adds after a `try` statement that never completes (ADR 1696): a coverage report's
// untaken branch on the `finally` line of a `try` whose every path returns or throws, which no test
// can take. LCOV alone cannot tell it from a real untaken branch, so the file's text decides. Pure.

import type { CoverageReport, CoveredLine } from '../formats/coverage-report.ts';
import { comparedPath } from '../platform/paths.ts';

interface Word {
  text: string;
  line: number;
}

const OPENERS = new Set(['(', '{', '[']);
const CLOSERS = new Set([')', '}', ']']);
/** The words a statement of a block can follow. */
const STARTS = new Set([';', '}', '{']);

/** The files the scanner reads: JavaScript and TypeScript, whose V8 adds the branch. */
const SCRIPT = /\.(?:[cm]?[jt]s|[jt]sx)$/;

/** Whether a `/` after the word `text` opens a regular expression, not a division. */
const regexFollows = (text: string): boolean =>
  text === 'return' || text === 'typeof' || !/^[\w$"')\]}]/.test(text);

/**
 * The words and punctuation of JavaScript or TypeScript `source` with their lines. A literal is one
 * `"` word, a comment or a space none, and the braces of a template's `${}` none.
 */
const wordsOf = (source: string): Word[] => {
  const out: Word[] = [];
  // The brace depth at each `${` whose template is still open.
  const inTemplate: number[] = [];
  let braces = 0;
  // The text of the last word, none at the start of the file.
  let last = '';
  let line = 1;
  let at = 0;
  /** The index after the quote that closes the literal opened at `at`, or at its line's end. */
  const quoted = (quote: string): number => {
    let end = at + 1;
    while (end < source.length && source[end] !== quote && source[end] !== '\n') {
      end += source[end] === '\\' ? 2 : 1;
    }
    return source[end] === quote ? end + 1 : end;
  };
  /** The index after a regular expression opened at `at`, whose `/` inside `[]` does not close it. */
  const regex = (): number => {
    let end = at + 1;
    let inClass = false;
    while (end < source.length && source[end] !== '\n' && (inClass || source[end] !== '/')) {
      if (source[end] === '\\') end += 1;
      else if (source[end] === '[') inClass = true;
      else if (source[end] === ']') inClass = false;
      end += 1;
    }
    return end + 1;
  };
  /** The index after the text of a template from `from`: its closing backtick, or its next `${`. */
  const template = (from: number): number => {
    let end = from;
    while (end < source.length) {
      if (source[end] === '\\') end += 2;
      else if (source[end] === '`') return end + 1;
      else if (source.startsWith('${', end)) {
        inTemplate.push(braces);
        braces += 1;
        return end + 2;
      } else end += 1;
    }
    return end;
  };
  while (at < source.length) {
    const char = source.charAt(at);
    let end = at + 1;
    let text: string | undefined;
    if (/\s/.test(char)) {
      // No word.
    } else if (source.startsWith('//', at)) {
      const newline = source.indexOf('\n', at);
      end = newline < 0 ? source.length : newline;
    } else if (source.startsWith('/*', at)) {
      const close = source.indexOf('*/', at + 2);
      end = close < 0 ? source.length : close + 2;
    } else if (char === '"' || char === "'") {
      end = quoted(char);
      text = '"';
    } else if (char === '`') {
      end = template(at + 1);
      text = '"';
    } else if (char === '}' && inTemplate.at(-1) === braces - 1) {
      inTemplate.pop();
      braces -= 1;
      end = template(at + 1);
    } else if (/[\w$]/.test(char)) {
      while (/[\w$]/.test(source.charAt(end))) end += 1;
      text = source.slice(at, end);
    } else if (char === '/' && regexFollows(last)) {
      end = regex();
      text = '"';
    } else {
      if (char === '{') braces += 1;
      if (char === '}') braces -= 1;
      text = char;
    }
    if (text !== undefined) {
      out.push({ text, line });
      last = text;
    }
    for (; at < end; at += 1) if (source[at] === '\n') line += 1;
  }
  return out;
};

/** A closed bracket pair: where it closes, and whether it holds a `return` or `throw` of its own. */
interface Pair {
  close: number;
  ends: boolean;
}

/**
 * The bracket pairs of `list` by the index of their opener, in one pass. A pair ends every path when
 * it has a `return` or `throw` statement of its own: one in a nested block, or after an `if` or
 * `else`, ends some paths only. A statement starts after a `{`, a `;` or the `}` of one before it.
 */
const pairsOf = (list: readonly Word[]): Map<number, Pair> => {
  const pairs = new Map<number, Pair>();
  const open: { at: number; ends: boolean }[] = [];
  let previous = '';
  list.forEach(({ text }, at) => {
    if (OPENERS.has(text)) {
      open.push({ at, ends: false });
    } else if (CLOSERS.has(text)) {
      const opened = open.pop();
      if (opened !== undefined) pairs.set(opened.at, { close: at, ends: opened.ends });
    } else if ((text === 'return' || text === 'throw') && STARTS.has(previous)) {
      const inner = open.at(-1);
      if (inner !== undefined) inner.ends = true;
    }
    previous = text;
  });
  return pairs;
};

/** The line of the `finally` of each `try` with a catch, whose try and catch blocks never complete. */
const finallyLines = (list: readonly Word[]): Set<number> => {
  const pairs = pairsOf(list);
  const lines = new Set<number>();
  /** The line of the word at `at`, none past the end of the file. */
  const lineAt = (at: number): number => list[at]?.line ?? 0;
  list.forEach(({ text }, from) => {
    if (text !== 'try') return;
    const tried = pairs.get(from + 1);
    if (tried === undefined || list[tried.close + 1]?.text !== 'catch') return;
    // The catch's parameter, when it has one, sits in parentheses before its block.
    let blockAt = tried.close + 2;
    if (list[blockAt]?.text === '(') {
      const parameter = pairs.get(blockAt);
      if (parameter === undefined) return;
      blockAt = parameter.close + 1;
    }
    const caught = pairs.get(blockAt);
    if (caught === undefined) return;
    const keyword = list[caught.close + 1];
    if (keyword?.text !== 'finally' || !tried.ends || !caught.ends) return;
    // A catch that never ran has its 0-hit range on the line it ends on, and V8 then writes no
    // branch after the finally: the line must hold only the catch's `}`, `finally` and the `{`.
    if (lineAt(caught.close - 1) < keyword.line && lineAt(caught.close + 3) > keyword.line) {
      lines.add(keyword.line);
    }
  });
  return lines;
};

/** `line` with its one untaken branch counted as taken; a line with none or several as it is. */
const explained = (line: CoveredLine): CoveredLine =>
  line.branches !== undefined && line.branches.total - line.branches.taken === 1
    ? { ...line, branches: { taken: line.branches.total, total: line.branches.total } }
    : line;

/**
 * `report` without that branch: a line that is the `finally` of a `try` statement whose try and
 * catch blocks every path end in return or throw counts its one unreachable branch as taken.
 * `sources` holds each file's text at the tip by its path, compared in either case where
 * `foldCase`; a file it does not hold is left as it is.
 */
export function withoutAfterFinally(
  report: CoverageReport,
  sources: ReadonlyMap<string, string>,
  foldCase = false,
): CoverageReport {
  const texts = new Map([...sources].map(([path, text]) => [comparedPath(path, foldCase), text]));
  return new Map(
    [...report].map(([file, lines]) => {
      const text = SCRIPT.test(file) ? texts.get(comparedPath(file, foldCase)) : undefined;
      const unreachable = text === undefined ? new Set<number>() : finallyLines(wordsOf(text));
      return [
        file,
        new Map(
          [...lines].map(([number, line]) => [
            number,
            unreachable.has(number) ? explained(line) : line,
          ]),
        ),
      ];
    }),
  );
}
