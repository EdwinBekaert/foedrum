// The texts of a discussion, which a model types and GitHub takes under the engineer's login
// (docs/design/security.md): each is one argument of `foedrum talk`, and what GitHub would act on
// in it is made harmless before it goes out. Pure.

import { Repo } from '../schemas/events.ts';
import { isMarkerLine } from './claim-effects.ts';
import { KEYWORD } from './plain-within.ts';
import { outsideSpans } from './pull-request.ts';
import { sameRepo } from './task-tree.ts';

/** A typed text: `\n` is a line break and `\\` a backslash, so a command line holds many lines. */
export const typedText = (text: string): string =>
  text.replace(/\\([\\n])/g, (_, char: string) => (char === 'n' ? '\n' : char));

// What GitHub acts on outside code. A link to an issue loses its scheme, and any other address is
// matched so that what looks like a reference inside it is left alone.
const ACTED_ON = new RegExp(
  [
    String.raw`(?<link>(?:https?://(?:www\.)?|(?<![\w./-])www\.)[^\s/<>()]+/[\w.-]+/[\w.-]+/(?:issues|pull|discussions|commit)/\w+)`,
    String.raw`(?<address>https?://[^\s<>()]+)`,
    // From a word's first character alone, so a long word is not searched again from each one.
    String.raw`(?<ref>(?:(?<![\w.-])[\w.-]+(?:/[\w.-]+)?)?#\d+)`,
    String.raw`(?<short>(?<![\w-])GH-\d+)`,
    // A team's name ends in no full stop, which the sentence around it may.
    String.raw`(?<mention>(?<![A-Za-z0-9])@[A-Za-z0-9][\w-]*(?:/[\w.-]*[\w-])?)`,
    // With the word after it, since a reference may spell the `@` or `#` before one.
    String.raw`(?<entity>&(?!amp;)(?:#\d+|#[xX][\da-fA-F]+|[A-Za-z][A-Za-z\d]*);(?=(?<word>[\w-]*)))`,
  ].join('|'),
  'giu',
);

const harmlessForm: Readonly<Record<string, (found: string) => string>> = {
  link: (found) => found.replace(/^(?:https?:\/\/)?(?:www\.)?/i, ''),
  address: (found) => found,
  ref: (found) => found.replace('#', found.startsWith('#') ? 'no. ' : ' no. '),
  short: (found) => found.replace('-', ' '),
  mention: (found) => found.slice(1),
  entity: (found) => `&amp;${found.slice(1)}`,
};

// What GitHub may act on nothing in: a fenced block, in a list or a quote too, a hidden comment, a
// line of indented code, which `markCode` marks, and a run of backticks with the next one as long
// in its paragraph. An escaped backtick or backslash, and a run with no partner, are matched as
// `LITERAL` so that none of them opens a run.
const QUIET =
  /^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?(?<fence>`{3,}(?=[^`\n]*$)|~{3,})[\s\S]*?(?:^[ \t>]*\k<fence>[`~]*[ \t\r]*$|(?![\s\S]))|^ {0,3}<!--[\s\S]*?(?:-->|(?![\s\S]))|^\0.*|\\[\\`]|(?<run>`+)(?!`)(?:(?!\n[ \t\r]*\n)[\s\S])*?(?<!`)\k<run>(?!`)|`+/gm;
const LITERAL = /^(?:\\|`+$)/;

// A list item or a footnote, whose indented lines are its text.
const ITEM = /^ {0,3}(?:[-*+]|\d{1,9}[.)]|\[\^[^\]\n]*\]:)(?:[ \t]|$)/;

/**
 * `text` with a NUL, which no text holds, before each line of indented code: one after a blank line
 * and outside a list item. Where this cannot tell, the line stays text.
 */
const markCode = (text: string): string => {
  let blank = true;
  let listed = false;
  let code = false;
  return text
    .split('\n')
    .map((line) => {
      const empty = /^[ \t\r]*$/.test(line);
      if (!empty) {
        code = /^(?: {4}|\t)/.test(line) && !listed && (code || blank);
        if (ITEM.test(line)) listed = true;
        else if (blank && /^\S/.test(line)) listed = false;
      }
      blank = empty;
      return code && !empty ? `\0${line}` : line;
    })
    .join('\n');
};

/** A line in a piece that may start a list item, where GitHub ends the text before it. */
const LATER_ITEM = /\n[ \t>]*(?:[-*+]|\d{1,9}[.)])[ \t]/;

/**
 * `text` with each piece GitHub may act on nothing in replaced by what `put` gives for it. A piece
 * is `unsure` when its backticks may pair otherwise on GitHub: from the first pair that reaches
 * into a later list item to the end of the paragraph.
 */
const setAside = (text: string, put: (piece: string, unsure: boolean) => string): string => {
  const marked = markCode(text);
  let unsureTo = 0;
  return marked.replace(QUIET, (piece: string, ...rest: unknown[]) => {
    if (LITERAL.test(piece)) return piece;
    const { run } = rest.at(-1) as { run?: string };
    const at = rest.at(-3) as number;
    if (run !== undefined && at >= unsureTo && LATER_ITEM.test(piece)) {
      const length = marked.slice(at).search(/\n[ \t\r]*\n/);
      unsureTo = length === -1 ? marked.length : at + length;
    }
    return put(piece.replaceAll('\0', ''), run !== undefined && at < unsureTo);
  });
};

/** `text` with what GitHub would act on outside its code spans made harmless, but for `had`'s. */
const defused = (text: string, had: string): string => {
  const keyOf = (found: string, word = '') => `${found}${word}`.toLowerCase();
  const kept = new Set(
    Array.from(had.matchAll(ACTED_ON), ({ 0: found, groups }) => keyOf(found, groups?.word)),
  );
  // A keyword with its whole reference, so one before #12 is not one before #1.
  const closing = (keyword: string, at: number, whole: string) => {
    const after = whole.slice(at + keyword.length);
    const target = /^(?:https?:\S*[\w/]|[\w./-]*(?:#|GH-)\d+)/i.exec(after)?.[0] ?? '';
    return `${keyword}${target}`.toLowerCase();
  };
  const closed = new Set(
    Array.from(had.matchAll(KEYWORD), (found) => closing(found[0], found.index, found.input)),
  );
  const edit = (part: string): string =>
    part
      // Before the references, since a keyword counts only before one.
      .replace(KEYWORD, (keyword: string, at: number, whole: string) =>
        closed.has(closing(keyword, at, whole)) ? keyword : '',
      )
      .replace(ACTED_ON, (found: string, ...rest: unknown[]) => {
        const groups = rest.at(-1) as Record<string, string | undefined>;
        if (kept.has(keyOf(found, groups.word))) return found;
        const kind = Object.keys(groups).find((name) => groups[name] !== undefined) as string;
        return (harmlessForm[kind] as (found: string) => string)(found);
      });
  let out = text;
  // A removal can make what it removes again (`@@ann`), or complete a marker, which is found by
  // its first words anywhere in a text, code included.
  for (let before: string | undefined; before !== out; ) {
    before = out;
    out = outsideSpans(out.replace(/(<!--\s*foedrum):/gi, '$1 :'), edit);
  }
  return out;
};

/**
 * `text` without a mention, a closing keyword or a link to an issue that GitHub would act on, and
 * with no Foedrum marker. What `had`, the text it replaces, already held stays: what it held only
 * in code or a hidden comment stays only there.
 */
export const harmless = (text: string, had = ''): string => {
  const quiet: string[] = [];
  // First in place, where the lines around say what is code, then with the quiet pieces stood
  // aside. No argument of a command holds a NUL, so no text can pose as a piece's place.
  const apart = setAside(defused(text, had), (piece, unsure) =>
    unsure ? piece : `\0${quiet.push(piece) - 1}\0`,
  );
  return defused(
    apart,
    setAside(had, () => ' '),
  )
    .split('\0')
    .map((part, at) => (at % 2 === 1 ? quiet[Number(part)] : part))
    .join('');
};

/** The repository of `repos` the first line of `body` names, when it names one. */
export const targetNamed = (body: string, repos: readonly string[]): string | undefined => {
  const [first = ''] = body.replace(/^\u{FEFF}/u, '').split(/\r\n|[\r\n]/);
  const named = Repo.safeParse(first.trim());
  return named.success && repos.some((repo) => sameRepo(repo, named.data))
    ? first.trim()
    : undefined;
};

/**
 * The text a rewrite gives a ticket: `typed`, made harmless, with the marker lines of `old` as they
 * were, and for a Brewery issue, which passes the target repositories as `repos`, the first line of
 * `old` that names one.
 */
export const rewritten = (
  typed: string,
  old: string,
  had: string,
  repos: readonly string[] | undefined,
): string => {
  const markers = old.split(/\r\n|[\r\n]/).filter((line) => isMarkerLine(line.trim()));
  const lines = typed.split('\n').filter((line) => !isMarkerLine(line.trim()));
  let headed = harmless(lines.join('\n'), had);
  if (repos !== undefined) {
    // The text names no target of its own: the one the ticket had stays, and none is added. Read
    // from the text made harmless, since a removal can make a line name one.
    const rest = headed.split('\n');
    while (targetNamed(rest.join('\n'), repos) !== undefined) rest.shift();
    const first = targetNamed(old, repos);
    headed = [...(first === undefined ? [] : [first]), ...rest].join('\n');
  }
  return markers.length === 0 ? headed : `${headed.trimEnd()}\n\n${markers.join('\n')}`;
};
