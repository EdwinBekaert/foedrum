// House-yeast rules: reads rule files and selects those whose scope matches a change and a lens,
// within a budget. Pure, so /brew-review selects through it too (scripts/house-yeast.ts). The rules
// are docs/design/house-yeast.md's.

import { posix } from 'node:path';
import type { BaseRule } from '../engine/learnings.ts';
import {
  type HouseYeastCandidate,
  HouseYeastRule,
  type HouseYeastSelection,
} from '../schemas/house-yeast.ts';
import { BREWERY } from '../schemas/lesson.ts';
import { readDoc } from '../schemas/read.ts';
import type { BlobText } from '../workspace/git-blobs.ts';
import type { PromptInput } from './prompt.ts';

export interface RuleFile {
  path: string;
  text: string;
}

export interface Rule {
  path: string;
  rule: HouseYeastRule;
  body: string;
}

export interface Rules {
  rules: Rule[];
  invalid: { path: string; reason: string }[];
}

export interface Priced {
  rule: Rule;
  tokens: number;
}

export interface Selection {
  selected: Priced[];
  cut: Priced[];
}

export const defaultBudget = 2000;
/** The cap of the rules of every file, for a recipe that names none. */
export const defaultEverywhereTokens = 600;

// Not one regex over the blanks around a line feed: it is quadratic on a long run without one.
const oneLine = (text: string): string =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .join('; ');

/** Reads rule files given with `/` paths, as the skill writes them; a rule's id is its file name without `.md`. */
export const readRules = (files: readonly RuleFile[]): Rules => {
  const read: Rules = { rules: [], invalid: [] };
  for (const { path, text } of files) {
    const doc = readDoc(text, HouseYeastRule);
    const name = posix.basename(path, '.md');
    if (!doc.valid) {
      read.invalid.push({ path, reason: oneLine(doc.reason) });
    } else if (doc.frontmatter.id !== name) {
      read.invalid.push({
        path,
        reason: `id "${doc.frontmatter.id}" is not the file name "${name}"`,
      });
    } else if (
      doc.frontmatter.scope.language !== undefined &&
      !Object.values(languages).includes(doc.frontmatter.scope.language)
    ) {
      // A language no extension has would never match, and the rule would drop out silently.
      read.invalid.push({
        path,
        reason: `language "${doc.frontmatter.scope.language}" is none of ${[...new Set(Object.values(languages))].join(', ')}`,
      });
    } else {
      read.rules.push({ path, rule: doc.frontmatter, body: doc.body.trim() });
    }
  }
  return read;
};

/** The files of `git diff --name-status` the change adds, alters or renames (new path); not deleted ones. */
export const changedFiles = (nameStatus: string): string[] =>
  nameStatus
    .split(/\r?\n/)
    .map((line) => line.split('\t'))
    .filter(([status = '', path]) => path !== undefined && !status.startsWith('D'))
    .map((fields) => fields[fields.length - 1] as string);

/**
 * The files of `git diff --name-status -z` the change adds, alters or renames (new path), as git
 * wrote them, never quoted; not deleted ones.
 */
export const changedFilesZ = (nameStatus: string): string[] => {
  // Each entry is its status, then its path, or for a rename or a copy its old and new paths.
  const fields = nameStatus.split('\0');
  const files: string[] = [];
  for (let at = 0; at < fields.length - 1; ) {
    const status = fields[at] ?? '';
    const paths = /^[RC]/.test(status) ? 2 : 1;
    const path = fields[at + paths];
    if (path !== undefined && !status.startsWith('D')) files.push(path);
    at += 1 + paths;
  }
  return files;
};

/** The language of each file extension a rule's `language` is read from. */
export const languages: Readonly<Record<string, string>> = {
  '.ts': 'typescript',
  '.tsx': 'typescript',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.js': 'javascript',
  '.jsx': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.md': 'markdown',
  '.json': 'json',
  '.jsonc': 'json',
  '.yml': 'yaml',
  '.yaml': 'yaml',
  '.sh': 'bash',
  '.ps1': 'powershell',
};

const languageOf = (file: string): string | undefined =>
  languages[posix.extname(file).toLowerCase()];

type Scope = HouseYeastRule['scope'];

const fileMatches = (scope: Scope, file: string): boolean =>
  (scope.globs === undefined || scope.globs.some((glob) => posix.matchesGlob(file, glob))) &&
  (scope.language === undefined || languageOf(file) === scope.language);

/** A rule with neither globs nor a language: it matches every change, so curation is due. */
export const unscoped = ({ scope }: HouseYeastRule): boolean =>
  scope.globs === undefined && scope.language === undefined;

/** A rule whose scope is every file, so it matches even where no file changed yet. */
const everyFile = ({ scope }: HouseYeastRule): boolean =>
  scope.language === undefined &&
  (scope.globs?.every((glob) => glob === '**/*' || glob === '**') ?? true);

// A rule's lens by its name matches that lens in either folder: diff/<name> or plan/<name>. A lens
// given without its folder, as /brew-review gives its own, is the diff lens of that name.
const lensMatches = (ruleLens: string | undefined, given: string | undefined): boolean => {
  const lens = given === undefined || given.includes('/') ? given : `diff/${given}`;
  return (
    ruleLens === undefined ||
    (lens !== undefined && (ruleLens === lens || ruleLens === lens.slice(lens.indexOf('/') + 1)))
  );
};

const matches = (
  { rule }: Rule,
  files: readonly string[],
  lens: string | undefined,
  everyLens: boolean,
): boolean =>
  rule.status === 'active' &&
  (everyLens || lensMatches(rule.scope.lens, lens)) &&
  (everyFile(rule) || files.some((file) => fileMatches(rule.scope, file)));

// Lower comes first: a rule for this lens, then globs, a language alone, the whole repository.
const rank = ({ scope }: HouseYeastRule): [number, number] => [
  scope.lens === undefined ? 1 : 0,
  scope.globs !== undefined ? 0 : scope.language !== undefined ? 1 : 2,
];

// Not localeCompare: a locale's collation would make the order, and so the cut, differ by machine.
export const byCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const byPriority = (a: Rule, b: Rule): number => {
  const [lensA, scopeA] = rank(a.rule);
  const [lensB, scopeB] = rank(b.rule);
  return (
    lensA - lensB ||
    scopeA - scopeB ||
    byCodeUnits(b.rule.created, a.rule.created) ||
    byCodeUnits(a.rule.id, b.rule.id)
  );
};

/** A rule as a lens reads it: its heading, its body, why it exists and when it does not apply. */
export const section = ({
  rule: { id, kind, because, doNotApplyWhen },
  body,
}: {
  rule: Pick<HouseYeastRule, 'id' | 'kind' | 'because' | 'doNotApplyWhen'>;
  body: string;
}): string => {
  const exception =
    doNotApplyWhen === undefined
      ? ''
      : `Do not apply when: ${doNotApplyWhen.when} (case: ${doNotApplyWhen.case})\n`;
  return `## ${id} (${kind})\n\n${body}\n\nBecause: ${because}\n${exception}`;
};

// An estimate, about four characters per token, so a budget of this size needs no tokenizer.
const price = (rule: Rule): number => Math.ceil(section(rule).length / 4);

/**
 * The active rules whose scope matches the change and the lens, or with `everyLens` whatever lens
 * they name, in order of priority, within the budget: a rule that would pass what is left
 * is cut, and the next one is tried.
 */
export const selectRules = (
  rules: readonly Rule[],
  change: { files: readonly string[]; lens?: string; everyLens?: boolean },
  budget: number = defaultBudget,
): Selection => {
  const selection: Selection = { selected: [], cut: [] };
  let left = budget;
  const matching = rules.filter((r) =>
    matches(r, change.files, change.lens, change.everyLens === true),
  );
  for (const rule of matching.sort(byPriority)) {
    const tokens = price(rule);
    if (tokens <= left) {
      selection.selected.push({ rule, tokens });
      left -= tokens;
    } else {
      selection.cut.push({ rule, tokens });
    }
  }
  return selection;
};

/** A rule file as it was read, or why it could not be. */
export type RuleSource = BlobText;

/**
 * The rule files `git ls-tree -z <commit> -- .foedrum/house-yeast/` lists: the regular `.md` files
 * directly in the folder, by path and blob id; never a link or a folder.
 */
export const ruleBlobs = (lsTree: string): { path: string; blob: string }[] =>
  lsTree.split('\0').flatMap((entry) => {
    const [, blob, path] = /^100(?:644|755) blob ([0-9a-f]+)\t(.+\.md)$/s.exec(entry) ?? [];
    return blob === undefined || path === undefined ? [] : [{ path, blob }];
  });

/**
 * The Brewery's rule files by layer: those directly in `house-yeast/` are the Brewery
 * layer, and for a repository whose rules are kept in the Brewery, those in
 * `house-yeast/<owner>/<name>/` are its repository layer.
 */
export const breweryRules = (
  files: readonly RuleSource[],
  repo: string,
  keptIn: 'repo' | 'brewery',
): { brewery: RuleSource[]; repository: RuleSource[] } => {
  // GitHub's names are not case-sensitive, so neither is the folder of one.
  const folder = `house-yeast/${repo.toLowerCase()}`;
  // A folder that could not be listed is named by its own path, in the layer it holds.
  const unlisted = (file: RuleSource, name: string): boolean =>
    'unreadable' in file && file.path.toLowerCase() === name;
  const inFolder = (file: RuleSource): boolean =>
    unlisted(file, folder) ||
    unlisted(file, posix.dirname(folder)) ||
    (file.path.toLowerCase().startsWith(`${folder}/`) &&
      !file.path.slice(folder.length + 1).includes('/'));
  return {
    // `.md` alone: an owner folder that could not be listed is directly in house-yeast/ too.
    brewery: files.filter(
      (file) => unlisted(file, 'house-yeast') || /^house-yeast\/[^/]+\.md$/.test(file.path),
    ),
    repository: keptIn === 'brewery' ? files.filter(inFolder) : [],
  };
};

/** A lesson that became a rule: the rule file's frontmatter and body, and the reviews that saw it. */
export interface Proposal {
  rule: HouseYeastRule;
  body: string;
  reviews: number;
}

/**
 * The rule a lesson becomes once `threshold` distinct reviews recorded it: the newest occurrence's
 * scope, kind and text, every occurrence's source.
 */
export const proposeRule = (
  candidates: readonly HouseYeastCandidate[],
  lesson: string,
  threshold: number,
): Proposal | undefined => {
  const seen = candidates.filter((candidate) => candidate.lesson === lesson);
  const newest = seen.at(-1);
  const reviews = new Set(seen.map((candidate) => candidate.review)).size;
  if (newest === undefined || reviews < threshold) return undefined;
  return {
    rule: {
      id: lesson,
      scope: newest.scope,
      kind: newest.kind,
      source: [...new Set(seen.map((candidate) => candidate.source))].join(', '),
      because: newest.because,
      created: newest.seen,
      status: 'active',
    },
    body: newest.rule.trim(),
    reviews,
  };
};

/** The text of `.foedrum/house-yeast/<id>.md`: JSON frontmatter, then the rule. */
export const formatRule = (rule: HouseYeastRule, body: string): string =>
  `---\n${JSON.stringify(rule, null, 2)}\n---\n${body.trim()}\n`;

/**
 * A proposed rule no person accepted yet, as the input a rule file of the repository would be. Its
 * `id` must be a path segment: it names the file.
 */
export const proposalInput = (
  id: string,
  kind: HouseYeastRule['kind'],
  text: string,
  because: string,
): PromptInput => ({
  name: 'houseYeast',
  source: { kind: 'house-yeast', rule: id, path: `.foedrum/house-yeast/${id}.md` },
  text: section({ rule: { id, kind, because }, body: text }),
});

/** The rules one attempt gets: its inputs, and what it records. */
export interface PickedRules {
  inputs: PromptInput[];
  record: HouseYeastSelection;
}

/** The rules of `files`, with those that could not be read among the invalid. */
export const readLayer = (files: readonly RuleSource[]): Rules => {
  // A byte that is not UTF-8 was read as U+FFFD, from the file system as from git.
  const garbled = (file: RuleSource): RuleSource =>
    'text' in file && file.text.includes('�')
      ? { path: file.path, unreadable: 'it is not UTF-8 text' }
      : file;
  const checked = files.map(garbled);
  const read = readRules(checked.flatMap((file) => ('text' in file ? [file] : [])));
  const unread = checked.flatMap((file) =>
    'unreadable' in file ? [{ path: file.path, reason: file.unreadable }] : [],
  );
  return { rules: read.rules, invalid: [...read.invalid, ...unread] };
};

/** The active rules of the files of one layer: those a curation can be about. */
export const activeRules = (layer: string, files: readonly RuleSource[]): BaseRule[] =>
  readLayer(files).rules.flatMap(({ rule, body }) =>
    rule.status === 'active' ? [{ layer, rule, body }] : [],
  );

/**
 * The active rules of the layers the Brewery's files hold: its own, and that of each of
 * `repositories` whose rules it keeps.
 */
export const breweryLayers = (
  { files, keptIn }: { files: readonly RuleSource[]; keptIn: (repo: string) => 'repo' | 'brewery' },
  repositories: readonly { repo: string }[],
): BaseRule[] => [
  ...activeRules(BREWERY, breweryRules(files, '', 'repo').brewery),
  ...repositories.flatMap(({ repo }) =>
    activeRules(repo, breweryRules(files, repo, keptIn(repo)).repository),
  ),
];

/**
 * The rules of both layers whose scope matches `change`, within `budget`, or for `everyLens` within
 * its `cap` alone: a repository rule over a Brewery rule of its id, each selected one as an input
 * named `houseYeast`, and the ids selected and cut and the files left out as invalid, which the
 * attempt records.
 */
export const pickRules = (
  layers: { repository: readonly RuleSource[]; brewery: readonly RuleSource[] },
  change: {
    files: readonly string[];
    lens?: string;
    lenses?: readonly string[];
    everyLens?: boolean;
    cap?: number;
  },
  budget: number = defaultBudget,
): PickedRules => {
  const repository = readLayer(layers.repository);
  const brewery = readLayer(layers.brewery);
  const own = new Set(repository.rules.map(({ rule }) => rule.id));
  const rules = [...repository.rules, ...brewery.rules.filter(({ rule }) => !own.has(rule.id))];
  // A step's lenses together get the rules each would get apart, each once, in their order, and
  // a rule one lens cut and another selected counts as selected. A step that writes gets every
  // rule that matches the change, none cut for a budget: only a cap cuts one.
  const each = change.everyLens
    ? [selectRules(rules, change, change.cap ?? Infinity)]
    : (change.lenses ?? [change.lens]).map((lens) =>
        selectRules(
          rules,
          { files: change.files, ...(lens === undefined ? {} : { lens }) },
          budget,
        ),
      );
  const once = (priced: readonly Priced[]): Priced[] => [
    ...new Map(priced.map((found) => [found.rule.rule.id, found])).values(),
  ];
  const selected = once(each.flatMap((selection) => selection.selected));
  const taken = new Set(selected.map(({ rule }) => rule.rule.id));
  const cut = once(each.flatMap((selection) => selection.cut)).filter(
    ({ rule }) => !taken.has(rule.rule.id),
  );
  const invalid = [...repository.invalid, ...brewery.invalid].map(({ path }) => path);
  const idsOf = (priced: readonly Priced[]): string[] => priced.map(({ rule }) => rule.rule.id);
  return {
    inputs: selected.map(({ rule }) => ({
      name: 'houseYeast',
      source: { kind: 'house-yeast', rule: rule.rule.id, path: rule.path },
      text: section(rule),
    })),
    record: {
      selected: idsOf(selected),
      cut: idsOf(cut),
      ...(invalid.length === 0 ? {} : { invalid }),
    },
  };
};
