// Part of `npm run check`: fails when a comment in the code names an ADR, naming the file and the
// line. In src/ and defaults/ no text at all may name one (strings, regular expressions and
// Markdown too), since Foedrum outputs it; scripts/ and test/ may name one in a string.

import { readdirSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { scan } from './source-scan.ts';

export interface RunDeps {
  /** The paths of the files to look at, each relative to the root, with `/`. */
  list: () => string[];
  read: (path: string) => string;
  out: (text: string) => void;
}

const FOLDERS = ['src', 'scripts', 'test', 'defaults', 'biome-plugins'];

interface Syntax {
  /** The characters that open a string, inside which a comment sign is text. */
  quotes: string;
  comments: { open: string; close: string }[];
}

const LINE = { open: '//', close: '\n' };

// The files the guard reads, by extension; a .ts file is read by scan, which knows its regular
// expressions and templates too.
const SYNTAX: Record<string, Syntax> = {
  '.jsonc': { quotes: '"', comments: [LINE, { open: '/*', close: '*/' }] },
  '.grit': { quotes: '"`', comments: [LINE] },
  '.sh': { quotes: '\'"', comments: [{ open: '#', close: '\n' }] },
};

const isCode = (path: string): boolean =>
  extname(path) === '.ts' || SYNTAX[extname(path)] !== undefined;

// The start and end offsets of each comment of a text in the syntax of a file that is not .ts.
const commentsOf = (text: string, { quotes, comments }: Syntax): [number, number][] => {
  const found: [number, number][] = [];
  let i = 0;
  while (i < text.length) {
    const comment = comments.find(({ open }) => text.startsWith(open, i));
    if (comment) {
      const end = text.indexOf(comment.close, i + comment.open.length);
      const to = end === -1 ? text.length : end + comment.close.length;
      found.push([i, to]);
      i = to;
    } else if (quotes.includes(text.charAt(i))) {
      let j = i + 1;
      while (j < text.length && text[j] !== text[i]) j += text[j] === '\\' ? 2 : 1;
      i = j + 1;
    } else i += 1;
  }
  return found;
};

// A record's name and its number in three or four digits, or the start of a template's
// placeholder where the number is filled in, with a space, a hyphen or nothing between.
const ADR = /\bADRs?[ -]?(?:\d{3,4}|\$\{)/;

// The comments of a file by its kind; none for a file the guard does not read.
const commentsIn = (path: string, text: string): [number, number][] => {
  const syntax = SYNTAX[extname(path)];
  if (syntax) return commentsOf(text, syntax);
  return extname(path) === '.ts' ? scan(text).comments : [];
};

// One line of a comment, without its `//`, `#` or ` *` sign. `joinsPrevious` says it goes on the
// line above: the next line of a block comment, or a comment that starts its own line right under
// another.
interface Piece {
  line: number;
  text: string;
  joinsPrevious: boolean;
}

const SIGN = /^\s*(?:\/\/+|#+|\/\*+|\*+)?/;

const piecesOf = (path: string, text: string): Piece[] => {
  const pieces: Piece[] = [];
  // `at` is where the previous comment starts and `line` the line it starts on.
  let line = 1;
  let at = 0;
  for (const [from, to] of commentsIn(path, text)) {
    line += text.slice(at, from).split('\n').length - 1;
    at = from;
    const ownLine = text.slice(text.lastIndexOf('\n', from - 1) + 1, from).trim() === '';
    text
      .slice(from, to)
      .replace(/\n$/, '')
      .split('\n')
      .forEach((part, index) => {
        const joinsPrevious = index > 0 || (ownLine && pieces.at(-1)?.line === line - 1);
        pieces.push({ line: line + index, text: part.replace(SIGN, '').trim(), joinsPrevious });
      });
  }
  return pieces;
};

// The numbers of the lines where an ADR's name starts, with its number on that line or on the line
// joined below it.
const namedLines = (pieces: Piece[]): number[] => {
  const named = pieces.flatMap((piece, index) => {
    const next = pieces[index + 1];
    const joined = next?.joinsPrevious ? `${piece.text} ${next.text}` : piece.text;
    const match = ADR.exec(joined);
    return match && match.index < piece.text.length ? [piece.line] : [];
  });
  return [...new Set(named)];
};

/**
 * The 1-based numbers of the lines of a source file's text where a comment names an ADR. A
 * comment that wraps joins its lines first, so "ADR" ending one line and its number starting the
 * next is found, and the line of "ADR" is named.
 */
export const adrCommentLines = (path: string, text: string): number[] =>
  namedLines(piecesOf(path, text));

// What Foedrum prints and ships is read whole: a string, a template, a regular expression or a
// Markdown line of src/ or defaults/ names no ADR either.
const readsWhole = (path: string): boolean =>
  (path.startsWith('src/') && extname(path) === '.ts') ||
  (path.startsWith('defaults/') && (isCode(path) || extname(path) === '.md'));

// Every line joins the one above, so a name that wraps in a comment there is found as in a comment.
const wholeLines = (text: string): number[] =>
  namedLines(
    text.split('\n').map((part, index) => ({
      line: index + 1,
      text: part.replace(SIGN, '').trim(),
      joinsPrevious: true,
    })),
  );

// The command without the process: 1 when a comment, or text Foedrum outputs, names an ADR, else 0.
export const run = ({ list, read, out }: RunDeps): number => {
  let code = 0;
  for (const path of list().filter((name) => isCode(name) || readsWhole(name))) {
    const text = read(path);
    for (const number of readsWhole(path) ? wholeLines(text) : adrCommentLines(path, text)) {
      out(
        `${path}:${number}: names an ADR; give the why in plain words, and point to the design page when a reader needs more\n`,
      );
      code = 1;
    }
  }
  return code;
};

/**
 * run over the code folders under `root`, only when the file is the script run (`isMain`), else
 * undefined, so the script's last line has no branch of its own and both cases run under a test.
 */
export const exitCodeWhenMain = (
  isMain: boolean,
  root: string,
  out: (text: string) => void,
): number | undefined =>
  isMain
    ? run({
        list: () =>
          FOLDERS.flatMap((folder) =>
            readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' }).map(
              (name) => `${folder}/${name.replaceAll('\\', '/')}`,
            ),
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
