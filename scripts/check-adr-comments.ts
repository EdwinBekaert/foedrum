// Part of `npm run check`: fails when a comment in the code names an ADR, naming the file and the
// line. So does any line of a .ts file of src/ and of a file of defaults/, Markdown included, since
// Foedrum outputs their strings and prompts. A string of scripts/ or test/ and Markdown elsewhere
// may name one.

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

// A record's name and its number in three or four digits, with a space, a hyphen or nothing between.
const ADR = /\bADRs?[ -]?\d{3,4}/;

// The comments of a file by its kind; none for a file the guard does not read.
const commentsIn = (path: string, text: string): [number, number][] => {
  const syntax = SYNTAX[extname(path)];
  if (syntax) return commentsOf(text, syntax);
  return extname(path) === '.ts' ? scan(text).comments : [];
};

/** The 1-based numbers of the lines of a source file's text where a comment names an ADR. */
export const adrCommentLines = (path: string, text: string): number[] => {
  const found = new Set<number>();
  // `at` is where the previous comment starts and `line` the line it starts on.
  let line = 1;
  let at = 0;
  for (const [from, to] of commentsIn(path, text)) {
    line += text.slice(at, from).split('\n').length - 1;
    at = from;
    text
      .slice(from, to)
      .split('\n')
      .forEach((part, index) => {
        if (ADR.test(part)) found.add(line + index);
      });
  }
  return [...found];
};

// Whether every line of a file is read, not its comments only: Foedrum outputs the text of a .ts
// file of src/ and of any file of defaults/, Markdown included, so no line of them may name an ADR.
const readsText = (path: string): boolean =>
  path.startsWith('defaults/')
    ? isCode(path) || extname(path) === '.md'
    : path.startsWith('src/') && extname(path) === '.ts';

// The command without the process: 1 when a comment or a text Foedrum outputs names an ADR, else 0.
export const run = ({ list, read, out }: RunDeps): number => {
  let code = 0;
  for (const path of list().filter((one) => isCode(one) || readsText(one))) {
    const text = read(path);
    const comments = adrCommentLines(path, text);
    for (const number of comments) {
      out(
        `${path}:${number}: a comment names an ADR; say why in its own words, and point to the design page when a reader needs more\n`,
      );
      code = 1;
    }
    if (!readsText(path)) continue;
    text.split('\n').forEach((line, index) => {
      if (!ADR.test(line) || comments.includes(index + 1)) return;
      out(
        `${path}:${index + 1}: a text names an ADR; give the why in plain words, and point to the design page when a reader needs more\n`,
      );
      code = 1;
    });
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
