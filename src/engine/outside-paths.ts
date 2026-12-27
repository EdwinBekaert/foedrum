// Whether a brewer's rule names a path outside its worktree, which no rule of a project's brewer may
// (docs/design/security.md). It fails closed: a form it cannot read counts as outside.

import { parseRule } from '../schemas/primitives.ts';

const PATH_WORDS = new Set(['read', 'search', 'find', 'edit', 'write']);
/** The words of a rule that runs a command. */
export const SHELL_WORDS = new Set(['run', 'powershell']);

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

const leadsOut = (path: string): boolean => {
  // `\.` is a dot, whether it escapes one or separates a Windows path before a dot name.
  const spelled = spellings(path.replaceAll('\\.', '.'));
  return (
    spelled === undefined ||
    spelled.some((each) => ANCHORED.test(each) || each.split(/[/\\]/).some(canBeParent))
  );
};

/** The words of a command that may name a path, without their quotes and a short option's letter. */
const wordsOf = (command: string): string[] =>
  command
    .replace(/["']/g, '')
    .split(/[\s=;&|<>()`]+|,(?![^{}]*\})/)
    .map((word) => word.replace(/^(?:-[A-Za-z])?@?/, ''));

/** Whether `rule`, a path rule or a shell rule, names a path outside the worktree. */
export const namesOutside = (rule: string): boolean => {
  const { tool, specifier } = parseRule(rule);
  if (specifier === undefined) return false;
  if (PATH_WORDS.has(tool)) return leadsOut(specifier);
  return SHELL_WORDS.has(tool) && (VARIABLE.test(specifier) || wordsOf(specifier).some(leadsOut));
};
