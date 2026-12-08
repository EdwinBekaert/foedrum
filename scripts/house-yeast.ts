// `node scripts/house-yeast.ts select|list|recurring|record …`: the house-yeast rules of /brew-review
// (docs/design/house-yeast.md). house-yeast/core.ts decides; this file reads and writes the files.

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, posix, sep } from 'node:path';
import { formatRule, proposeRule } from '../src/brewers/house-yeast.ts';
import {
  changedFiles,
  defaultBudget,
  defaultSince,
  minReviews,
  type Rule,
  readCandidates,
  readRules,
  recurringRules,
  renderRules,
  selectRules,
  unscoped,
} from './house-yeast/core.ts';
import { sessionRuleFiles } from './house-yeast/session-rules.ts';

export interface RunDeps {
  readFile: (path: string) => string;
  readDir: (dir: string) => string[];
  exists: (path: string) => boolean;
  writeFile: (path: string, text: string) => void;
  appendFile: (path: string, text: string) => void;
  removeFile: (path: string) => void;
  out: (text: string) => void;
  err: (text: string) => void;
}

const usage = `usage:
  node scripts/house-yeast.ts select <rules-dir> <files.txt> <lens> <out.md> [--budget <tokens>]
  node scripts/house-yeast.ts list <candidates.jsonl>
  node scripts/house-yeast.ts recurring <rules-dir> <candidates.jsonl> [--min <n>] [--since <date>]
  node scripts/house-yeast.ts record <candidates.jsonl> <candidate.json> <rules-dir> [--asked]
`;

const firstLine = (error: unknown): string => (error as Error).message.split('\n')[0] ?? '';

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ENOENT';

// The candidates, empty when the store does not exist yet; undefined, with the reason printed, when
// it exists but cannot be read, so a store that is there is never taken for an empty one.
const readStore = (deps: RunDeps, store: string): string | undefined => {
  try {
    return deps.readFile(store);
  } catch (error) {
    if (missing(error)) return '';
    deps.out(`cannot read the candidates: ${firstLine(error)}\n`);
    return undefined;
  }
};

// The rules of a folder, none when it does not exist yet; undefined, with the reason printed, when
// it exists but cannot be read. An invalid rule file is named and left out.
const readRuleDir = (deps: RunDeps, dir: string): Rule[] | undefined => {
  let names: string[] = [];
  try {
    names = deps
      .readDir(dir)
      .filter((name) => name.endsWith('.md'))
      .sort();
  } catch (error) {
    // No rules folder at the base: no rules yet. Any other error is not "no rules".
    if (!missing(error)) {
      deps.out(`cannot read the rules: ${firstLine(error)}\n`);
      return undefined;
    }
  }
  const { rules, invalid } = readRules(
    names.map((name) => posix.join(dir, name)).map((path) => ({ path, text: deps.readFile(path) })),
  );
  for (const { path, reason } of invalid) deps.out(`invalid ${path}: ${reason}\n`);
  return rules;
};

const select = (
  [dir, filesTxt, lens, outFile]: string[],
  budget: number,
  deps: RunDeps,
): number => {
  if (dir === undefined || filesTxt === undefined || lens === undefined || outFile === undefined) {
    deps.err(usage);
    return 2;
  }
  let nameStatus: string;
  try {
    nameStatus = deps.readFile(filesTxt);
  } catch (error) {
    deps.out(`cannot read the changed files: ${firstLine(error)}\n`);
    return 1;
  }
  const rules = readRuleDir(deps, dir);
  if (rules === undefined) return 1;
  const selection = selectRules(rules, { files: changedFiles(nameStatus), lens }, budget);
  for (const { rule, tokens } of selection.selected) {
    const promotion = rule.rule.kind === 'structural' ? ', promotion candidate' : '';
    deps.out(`selected ${rule.rule.id} (${tokens} tokens)${promotion}\n`);
  }
  for (const { rule, tokens } of selection.cut) {
    deps.out(`cut ${rule.rule.id} (${tokens} tokens): over the budget of ${budget}\n`);
  }
  for (const { rule } of [...selection.selected, ...selection.cut]) {
    if (unscoped(rule.rule)) {
      deps.out(`no scope ${rule.rule.id}: selected for every change, due for curation\n`);
    }
  }
  deps.writeFile(outFile, renderRules(lens, selection));
  return 0;
};

const list = ([store]: string[], deps: RunDeps): number => {
  if (store === undefined) {
    deps.err(usage);
    return 2;
  }
  const text = readStore(deps, store);
  if (text === undefined) return 1;
  const { candidates, invalid } = readCandidates(text);
  for (const line of invalid) deps.out(`invalid ${line}\n`);
  if (candidates.length === 0) deps.out('no candidates\n');
  for (const lesson of new Set(candidates.map((candidate) => candidate.lesson))) {
    const seen = candidates.filter((candidate) => candidate.lesson === lesson);
    const newest = seen.at(-1);
    if (newest === undefined) continue;
    const reviews = plural(new Set(seen.map((candidate) => candidate.review)).size, 'review');
    deps.out(`${lesson} (${newest.kind}, ${reviews}): ${newest.rule.replace(/\s+/g, ' ')}\n`);
  }
  return 0;
};

const recurring = ([dir, store]: string[], min: number, since: string, deps: RunDeps): number => {
  if (dir === undefined || store === undefined) {
    deps.err(usage);
    return 2;
  }
  const rules = readRuleDir(deps, dir);
  if (rules === undefined) return 1;
  const text = readStore(deps, store);
  if (text === undefined) return 1;
  const { candidates, invalid } = readCandidates(text);
  for (const line of invalid) deps.out(`invalid ${line}\n`);
  const adopted = rules.map(({ rule }) => rule).filter(({ status }) => status === 'active');
  if (adopted.length === 0) {
    deps.out('no adopted rules\n');
    return 0;
  }
  const { counted, unnamed } = recurringRules(adopted, candidates, since);
  for (const r of counted) {
    deps.out(
      `${r.id}: ${r.reviews} of ${plural(r.of, 'review')} since ${r.created}, ` +
        `${r.sinceReviews} of ${r.sinceOf} since ${r.created > since ? r.created : since}\n`,
    );
  }
  const often = counted.filter(({ reviews }) => reviews >= min).map(({ id }) => `  ${id}\n`);
  deps.out(
    `\ncandidates for a check (in ${min} reviews or more):` +
      (often.length === 0 ? ' none\n' : `\n${often.join('')}`),
  );
  if (unnamed.length > 0) {
    deps.out(`\nnever recorded as a lesson:\n${unnamed.map((id) => `  ${id}\n`).join('')}`);
  }
  return 0;
};

const record = ([store, file, dir]: string[], asked: boolean, deps: RunDeps): number => {
  if (store === undefined || file === undefined || dir === undefined) {
    deps.err(usage);
    return 2;
  }
  let text: string;
  try {
    text = deps.readFile(file);
  } catch (error) {
    deps.out(`cannot read the candidate: ${firstLine(error)}\n`);
    return 1;
  }
  // A JSON string holds no raw line break, so a pretty-printed candidate is one line without them.
  const { candidates: [candidate] = [], invalid } = readCandidates(text.replace(/\r?\n/g, ' '));
  if (candidate === undefined) {
    deps.out(`invalid candidate: ${invalid[0]?.replace(/^line 1: /, '') ?? 'empty'}\n`);
    return 1;
  }
  const before = readStore(deps, store);
  if (before === undefined) return 1;
  const separator = before === '' || before.endsWith('\n') ? '' : '\n';
  deps.appendFile(store, `${separator}${JSON.stringify(candidate)}\n`);
  const proposal = proposeRule(
    [...readCandidates(before).candidates, candidate],
    candidate.lesson,
    asked ? 1 : 2,
  );
  if (proposal === undefined) {
    deps.out(`recorded ${candidate.lesson}: seen in 1 review\n`);
    return 0;
  }
  const path = posix.join(dir, `${candidate.lesson}.md`);
  if (deps.exists(path)) {
    deps.out(`exists ${path}: not overwritten\n`);
    return 0;
  }
  deps.writeFile(path, formatRule(proposal.rule, proposal.body));
  const why = proposal.reviews >= 2 ? `seen in ${plural(proposal.reviews, 'review')}` : 'asked for';
  deps.out(`proposed ${path}: ${why}\n`);
  return regenerateSessionRules(dir, deps);
};

/**
 * Rewrites the session rule files of the rules in `<checkout>/.foedrum/house-yeast/` (`dir`), in
 * `<checkout>/.claude/rules/house-yeast/`, and removes the ones no rule makes any more;
 * writes nothing and exits 1 while a rule file is invalid.
 */
export const regenerateSessionRules = (dir: string, deps: RunDeps): number => {
  const plan = plannedSessionRules(dir, deps);
  if (plan === undefined) return 1;
  const { out, files, existing } = plan;
  for (const name of existing) {
    if (!files.some((file) => file.name === name)) deps.removeFile(posix.join(out, name));
  }
  for (const { name, text } of files) deps.writeFile(posix.join(out, name), text);
  deps.out(`regenerated ${out}: ${plural(files.length, 'file')}\n`);
  return 0;
};

// What the generator and its check both start from: the session files the rules of `dir` make, the
// folder they go in and the names in it now. Undefined, with the reason printed, while a rule file is invalid.
const plannedSessionRules = (
  dir: string,
  deps: Pick<RunDeps, 'readFile' | 'readDir' | 'out'>,
): { out: string; files: { name: string; text: string }[]; existing: string[] } | undefined => {
  const out = posix.join(dir, '..', '..', '.claude', 'rules', 'house-yeast');
  const { files, invalid } = sessionRuleFiles(
    deps
      .readDir(dir)
      .filter((name) => name.endsWith('.md'))
      .map((name) => {
        const path = posix.join(dir, name);
        return { path, text: deps.readFile(path) };
      }),
  );
  if (invalid.length > 0) {
    for (const { path, reason } of invalid) {
      deps.out(`cannot regenerate the session rules: ${path}: ${reason}\n`);
    }
    return undefined;
  }
  let existing: string[] = [];
  try {
    existing = deps.readDir(out);
  } catch (error) {
    if (!missing(error)) throw error;
  }
  return { out, files, existing };
};

/**
 * Part of `npm run check`: 0 while the session rule files in
 * `<checkout>/.claude/rules/house-yeast/` are what `regenerateSessionRules` would write for the rules
 * in `dir`; else 1, saying which command to run. Writes and removes nothing.
 */
export const checkSessionRules = (
  dir: string,
  deps: Pick<RunDeps, 'readFile' | 'readDir' | 'out'>,
): number => {
  const plan = plannedSessionRules(dir, deps);
  if (plan === undefined) return 1;
  const { out, files, existing } = plan;
  const current =
    existing.length === files.length &&
    files.every(
      ({ name, text }) => existing.includes(name) && deps.readFile(posix.join(out, name)) === text,
    );
  if (current) return 0;
  deps.out(
    'the session rule files are not current: run npm run house-yeast:rules and commit .claude/rules/house-yeast/\n',
  );
  return 1;
};

/**
 * checkSessionRules for the checkout whose scripts/ folder is `scriptsDir`: its rules are in
 * `<scriptsDir>/../.foedrum/house-yeast`, whatever the working folder.
 */
export const checkCheckoutSessionRules = (
  scriptsDir: string,
  deps: Pick<RunDeps, 'readFile' | 'readDir' | 'out'>,
): number =>
  checkSessionRules(join(scriptsDir, '..', '.foedrum', 'house-yeast').split(sep).join('/'), deps);

// The command without the process: the exit code for these arguments.
export const run = (args: string[], deps: RunDeps): number => {
  const positional: string[] = [];
  let budget = defaultBudget;
  let asked = false;
  let min = minReviews;
  let since = defaultSince;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (arg === '--asked') asked = true;
    else if (arg === '--budget' || arg === '--min') {
      const value = args[++i] ?? '';
      if (!/^[1-9][0-9]*$/.test(value)) {
        deps.err(usage);
        return 2;
      }
      if (arg === '--budget') budget = Number(value);
      else min = Number(value);
    } else if (arg === '--since') {
      since = args[++i] ?? '';
      if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(since)) {
        deps.err(usage);
        return 2;
      }
    } else positional.push(arg);
  }
  const [command, ...rest] = positional;
  switch (command) {
    case 'select':
      return select(rest, budget, deps);
    case 'list':
      return list(rest, deps);
    case 'recurring':
      return recurring(rest, min, since, deps);
    case 'record':
      return record(rest, asked, deps);
    default:
      deps.err(usage);
      return 2;
  }
};

/** The file system and the console of this process. */
export const processDeps: RunDeps = {
  readFile: (path) => readFileSync(path, 'utf8'),
  readDir: (dir) => readdirSync(dir),
  exists: (path) => existsSync(path),
  writeFile: (path, text) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  },
  appendFile: (path, text) => {
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, text);
  },
  removeFile: (path) => rmSync(path),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
};

if (import.meta.main) process.exitCode = run(process.argv.slice(2), processDeps);
