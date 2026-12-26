// Claude Code's path rules of a settings file, as far as a test reads them: `//x` is an absolute
// path, `~/x` is under the home, `./x` or `x` is under claude's working directory, a name with no
// slash matches at any depth below it, and `/x` is relative to the settings file, which names no
// folder of a test.

import { resolve } from 'node:path';

export interface RuleRoots {
  cwd: string;
  home: string;
}

/** A path as a rule writes it: forward slashes, a drive as `/c`, lower case on Windows. */
export const rulePath = (path: string): string => {
  const slashed = path.replaceAll('\\', '/').replace(/^([A-Za-z]):/, '/$1');
  return process.platform === 'win32' ? slashed.toLowerCase() : slashed;
};

/** The absolute glob the specifier of a path rule stands for; undefined when it names none. */
export const ruleGlob = (specifier: string, { cwd, home }: RuleRoots): string | undefined => {
  const under = (folder: string, rest: string) => `${rulePath(folder)}/${rest}`;
  if (specifier.startsWith('//')) return rulePath(specifier.slice(1));
  if (specifier.startsWith('~/')) return under(home, specifier.slice(2));
  if (specifier.startsWith('/')) return undefined;
  if (specifier.startsWith('./')) return under(cwd, specifier.slice(2));
  return under(cwd, specifier.includes('/') ? specifier : `**/${specifier}`);
};

/** The specifier of `rule` when it is a rule of `tool`. */
export const specifierOf = (rule: string, tool: string): string | undefined =>
  new RegExp(`^${tool}\\((.*)\\)$`).exec(rule)?.[1];

const regexOf = (glob: string): RegExp => {
  const source = glob
    .split(/(\*\*\/|\/\*\*$|\*\*|\*|\?)/)
    .map((part) => {
      if (part === '**/') return '(?:.*/)?';
      if (part === '/**') return '(?:/.*)?';
      if (part === '**') return '.*';
      if (part === '*') return '[^/]*';
      if (part === '?') return '[^/]';
      return part.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    })
    .join('');
  return new RegExp(`^${source}$`);
};

/** Whether a rule of `tool` among `rules` covers `file`. */
export const pathRuled = (
  rules: readonly string[],
  tool: string,
  file: string,
  roots: RuleRoots,
): boolean =>
  rules.some((rule) => {
    const specifier = specifierOf(rule, tool);
    const glob = specifier === undefined ? undefined : ruleGlob(specifier, roots);
    return glob !== undefined && regexOf(glob).test(rulePath(resolve(file)));
  });

/** The folder a rule's glob stays in: its path up to the first name with a wildcard. */
export const folderOfGlob = (glob: string): string => {
  const names = glob.split('/');
  const wild = names.findIndex((name) => /[*?[{]/.test(name));
  return names.slice(0, wild === -1 ? names.length : wild).join('/');
};
