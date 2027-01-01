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
    String.raw`(?<ref>(?:[\w.-]+(?:/[\w.-]+)?)?#\d+)`,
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

// What GitHub may act on nothing in: a fenced block, in a list or a quote too, a hidden comment,
// an indented line, and a run of backticks with the next one as long in its paragraph.
const QUIET =
  /^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?(?<fence>`{3,}(?=[^`\n]*$)|~{3,})[\s\S]*?(?:^[ \t>]*\k<fence>[`~]*[ \t\r]*$|(?![\s\S]))|^ {0,3}<!--[\s\S]*?(?:-->|(?![\s\S]))|^(?: {4}|\t).*|(?<!`)(?<run>`+)(?!`)(?:(?!\n[ \t\r]*\n)[\s\S])*?(?<!`)\k<run>(?!`)/gm;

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
  const apart = defused(text, had).replace(QUIET, (piece) => `\0${quiet.push(piece) - 1}\0`);
  return defused(apart, had.replace(QUIET, ' '))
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
