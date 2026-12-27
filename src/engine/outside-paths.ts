// Whether a brewer's rule names a path outside its worktree, which no rule of a project's brewer may
// (docs/design/security.md). It fails closed: a form it cannot read counts as outside.

import { parseRule } from '../schemas/primitives.ts';

const PATH_WORDS = new Set(['read', 'search', 'find', 'edit', 'write']);
/** The words of a rule that runs a command. */
export const SHELL_WORDS = new Set(['run', 'powershell']);

/**
 * The longest rule a project's brewer may allow: reading one takes time that grows with the square
 * of its length, and whoever merges into one repository writes it.
 */
export const LONGEST_RULE = 500;

/** The start of an absolute path, the home folder, a drive or a file address. */
const ANCHORED = /^(?:[/\\~]|[A-Za-z]:|file:)/;
/** A variable a shell expands, which can hold any path. */
const VARIABLE = /\$[A-Za-z_{(]|%\w+%/;
const BRACES = /\{([^{}]*)\}/;
/** Past this many the braces of a path are not spelled out. */
const MOST_SPELLINGS = 64;

/** Every text the braces of `path` spell; undefined past `MOST_SPELLINGS`. */
const spellings = (path: string): string[] | undefined => {
  const waiting = [path];
  const spelled: string[] = [];
  for (const each of waiting) {
    if (waiting.length > MOST_SPELLINGS) return undefined;
    const braces = BRACES.exec(each);
    if (braces === null) {
      spelled.push(each);
      continue;
    }
    const [whole, parts = ''] = braces;
    const after = each.slice(braces.index + whole.length);
    waiting.push(...parts.split(',').map((part) => each.slice(0, braces.index) + part + after));
  }
  return spelled;
};

/**
 * Whether a segment of a glob can name the parent folder. Only one that spells its first dot itself
 * can: by convention a wildcard never starts a name that begins with a dot.
 */
const canBeParent = (segment: string): boolean => {
  if (!/^[.[]/.test(segment)) return false;
  // A class and `?` stand for any one character, `*` for any run of them.
  const pattern = segment.replace(/\[[^\]]*\]|\?|\*+|[.+^${}()|[\]\\]/g, (token) => {
    if (token.startsWith('*')) return '.*';
    return token === '?' || token.length > 1 ? '.' : `\\${token}`;
  });
  return new RegExp(`^${pattern}$`).test('..');
};

// `\.` escapes a dot in a glob and separates a Windows path before a dot name: either may lead out.
// A space around a segment is read away: it may not be part of the name.
const leadsOut = (path: string): boolean =>
  [path, path.replaceAll('\\.', '.')].some((reading) => {
    const spelled = spellings(reading);
    return (
      spelled === undefined ||
      spelled.some(
        (each) =>
          ANCHORED.test(each.trimStart()) ||
          each.split(/[/\\]/).some((segment) => canBeParent(segment.trim())),
      )
    );
  });

/**
 * What may stand before a path an option holds: its one letter, several letters in one word, or a
 * named parameter and its colon. A word does not say which, so each is read.
 */
const OPTION_HEADS = [/^(?:-[A-Za-z])?@?/, /^-[A-Za-z]+?(?=[/\\~.])/, /^-[A-Za-z-]+:/];

/**
 * `word` cut at its commas that no brace holds: a brace counts, nested ones too, only when its
 * partner is in the word.
 */
const cutAtCommas = (word: string): string[] => {
  const open: number[] = [];
  const paired = new Set<number>();
  for (let at = 0; at < word.length; at++) {
    if (word[at] === '{') open.push(at);
    const from = word[at] === '}' ? open.pop() : undefined;
    if (from !== undefined) paired.add(from).add(at);
  }
  const parts: string[] = [];
  let part = '';
  let depth = 0;
  for (let at = 0; at < word.length; at++) {
    const char = word.charAt(at);
    if (paired.has(at)) depth += char === '{' ? 1 : -1;
    if (char === ',' && depth === 0) {
      parts.push(part);
      part = '';
    } else part += char;
  }
  return [...parts, part];
};

/** What the words of a command may name as a path, without their quotes. */
const wordsOf = (command: string): string[] =>
  command
    .replace(/["']/g, '')
    .split(/[\s=;&|<>()`]+/)
    .flatMap(cutAtCommas)
    .flatMap((word) => OPTION_HEADS.map((head) => word.replace(head, '')));

/** Whether `rule`, a path rule or a shell rule, names a path outside the worktree. */
export const namesOutside = (rule: string): boolean => {
  const { tool, specifier } = parseRule(rule);
  if (specifier === undefined) return false;
  if (PATH_WORDS.has(tool)) return leadsOut(specifier);
  if (!SHELL_WORDS.has(tool)) return false;
  // A trailing `:*` is the prefix form of ` *`.
  const command = specifier.endsWith(':*') ? `${specifier.slice(0, -2)} *` : specifier;
  return VARIABLE.test(command) || wordsOf(command).some(leadsOut);
};
