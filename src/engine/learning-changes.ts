// The files and pull request texts the accepted proposals of a learning list become: one
// change for each repository a rule or a curation is written to and one for the Brewery. Pure: it
// reads the base files it is given and starts no process.

import { formatRule, type Rule, readRules } from '../brewers/house-yeast.ts';
import { quoted } from '../checks/quoted.ts';
import { messageOf } from '../platform/errors.ts';
import type { Surface } from '../schemas/events.ts';
import { BREWERY, Lesson } from '../schemas/lesson.ts';
import type { State } from './fold.ts';
import { editGuidance } from './guidance-edit.ts';
import { evidenceOfSources, type MayQuote, ruleExcepted } from './learning-list.ts';
import { withoutSecrets } from './out-doc-text.ts';
import { unlinked } from './pull-request.ts';
import { mayHold, mayName, type VisibilityOf } from './sibling-pull-requests.ts';
import { sameRepo } from './task-tree.ts';

/** Files by their path from the root of the repository or Brewery that holds them. */
export type BaseFiles = Readonly<Record<string, string>>;

/**
 * A repository a rule may be written to, with the files it holds at the commit the change starts
 * from; undefined where the clone reads none, so a new rule's path is not checked against them.
 */
export interface TargetRepository {
  repo: string;
  /** Where its rules are kept: in the repository's own `.foedrum/house-yeast/`, or in the Brewery. */
  houseYeast: 'repo' | 'brewery';
  files: BaseFiles | undefined;
}

/** Who reads what a learning list and its pull requests quote. */
export interface Readers {
  visibility: VisibilityOf;
  /** The Brewery's `owner/name`, which the list and the change of `brewery` go to. */
  brewery: string;
  /** The Brewery's repositories and itself, which a text is read for. */
  named: readonly string[];
}

/** What a text posted in `to`, a repository or `brewery`, may quote of a lesson. */
export const mayQuoteIn =
  (readers: Readers | undefined, to: string): MayQuote =>
  (from, text) => {
    if (readers === undefined) return false;
    const { visibility, brewery, named } = readers;
    const at = to === BREWERY ? brewery : to;
    // The lesson is about `from`'s code, so its text counts as naming it.
    const own = sameRepo(from, at) || mayName(visibility, at, from);
    return own && mayHold(visibility, at, named, text);
  };

export interface PlanInput {
  /** The proposals of the answered question, in its order. */
  lessons: readonly Lesson[];
  /** The numbers the answer accepted, counted from 1. */
  accepted: readonly number[];
  /** Set when the Barkeeper gave the answer. */
  via?: Surface | undefined;
  /** The store, which each proposal's evidence is read from. */
  state: State;
  /** The date a new rule is created, `YYYY-MM-DD`. */
  today: string;
  /** The Brewery's files at its base; undefined where its clone reads none. */
  brewery: BaseFiles | undefined;
  repositories: readonly TargetRepository[];
  /** Without it no pull request quotes what a lesson says. */
  readers?: Readers | undefined;
}

export interface ChangedFile {
  path: string;
  text: string;
}

/** What one repository, or the Brewery (`repo: 'brewery'`), is given: the files and the pull request body. */
export interface RepositoryChange {
  repo: string;
  files: ChangedFile[];
  body: string;
}

export interface LearningChanges {
  changes: RepositoryChange[];
  /** Each accepted proposal that is written nowhere, with why. */
  leftOut: { id: string; why: string }[];
}

/** What one proposal writes: to which repository, which files, and the line that names it in the body. */
type Placed = { repo: string; files: ChangedFile[]; line: string } | { why: string };

/** What the answer makes of one repository so far: its files by path, and a body entry for each proposal. */
interface Pending {
  files: Map<string, string>;
  entries: string[];
}

const ruleSource = (lesson: Extract<Lesson, { kind: 'rule' }>): string =>
  ['learning list', ...new Set(lesson.sources.map(({ batch }) => batch))].join(' ');

/** The text of the file of the new active rule `lesson` writes, which `source` says it came from. */
const newRuleFile = (
  lesson: Extract<Lesson, { kind: 'rule' | 'combine' }>,
  source: string,
  today: string,
): string =>
  formatRule(
    {
      id: lesson.id,
      scope: lesson.scope,
      kind: lesson.ruleKind,
      source,
      because: lesson.because,
      created: today,
      status: 'active',
    },
    lesson.text,
  );

/** Why a proposal that reads a file of a base is left out where its clone reads none. */
const UNREAD = 'the clone reads no files at its base, so what it changes cannot be looked up';

const withoutLeaks = (text: string): string => withoutSecrets(text, '', () => false);

const listed = (files: ReadonlyMap<string, string>): ChangedFile[] =>
  [...files].map(([path, text]) => ({ path, text }));

/**
 * The changes the accepted proposals of `input` make, and the accepted proposals left out. A stored
 * proposal is checked again, since its id, repository and recipe become a path and a repository.
 */
export const planLearningChanges = ({
  lessons,
  accepted,
  via,
  state,
  today,
  brewery,
  repositories,
  readers,
}: PlanInput): LearningChanges => {
  const pending = new Map<string, Pending>();
  const leftOut: LearningChanges['leftOut'] = [];

  // A case-insensitive file system holds one file for two spellings, so a base is read that way.
  /** The path `base` holds the file of `path` by, in whatever case; undefined when it holds none. */
  const heldAs = (base: BaseFiles, path: string): string | undefined => {
    const lower = path.toLowerCase();
    return Object.keys(base).find((held) => held.toLowerCase() === lower);
  };

  /** Why a new file cannot take `path` of the change `to` over `base`, or undefined when it can. */
  const takenWhy = (base: BaseFiles | undefined, to: string, path: string): string | undefined => {
    if (base !== undefined && heldAs(base, path) !== undefined) {
      return `${path} exists at the base`;
    }
    if (pending.get(to)?.files.has(path) === true) {
      return `${path} is written by an earlier proposal`;
    }
    return undefined;
  };

  /** Where a rule of `repo` is written: to which change, over which base files, in which folder. */
  const placeOf = (repo: string) => {
    if (repo === BREWERY) return { to: BREWERY, base: brewery, folder: 'house-yeast' };
    // GitHub's names are not case-sensitive, so neither is the lookup nor the folder of one.
    const target = repositories.find((each) => each.repo.toLowerCase() === repo.toLowerCase());
    if (target === undefined) return undefined;
    return target.houseYeast === 'brewery'
      ? { to: BREWERY, base: brewery, folder: `house-yeast/${target.repo.toLowerCase()}` }
      : { to: target.repo, base: target.files, folder: '.foedrum/house-yeast' };
  };

  const unlisted = (repo: string): Placed => ({
    why: `repository ${repo} is not one the Brewery lists`,
  });

  const placeRule = (lesson: Extract<Lesson, { kind: 'rule' }>): Placed => {
    const place = placeOf(lesson.repo);
    if (place === undefined) return unlisted(lesson.repo);
    const path = `${place.folder}/${lesson.id}.md`;
    const why = takenWhy(place.base, place.to, path);
    if (why !== undefined) return { why };
    return {
      repo: place.to,
      files: [{ path, text: newRuleFile(lesson, ruleSource(lesson), today) }],
      line: `rule ${lesson.id} written to ${path}`,
    };
  };

  /** The rule `id` of `folder` in the change `to`, as the answer so far leaves it, or why it cannot be read. */
  const heldRule = (
    base: BaseFiles,
    to: string,
    folder: string,
    id: string,
  ): { path: string; found: Rule } | { why: string } => {
    const wanted = `${folder}/${id}.md`;
    // A Brewery folder of a repository may be spelled in another case than the one written.
    const path = heldAs(base, wanted) ?? wanted;
    // An earlier proposal of the answer may have made or changed the rule.
    const text = pending.get(to)?.files.get(path) ?? base[path];
    if (text === undefined) return { why: `rule ${id} is not in ${folder}/ of ${to}` };
    const read = readRules([{ path, text }]);
    const found = read.rules[0];
    if (found === undefined) {
      return {
        why: `rule ${id} cannot be read: ${read.invalid.map((one) => one.reason).join('; ')}`,
      };
    }
    return { path, found };
  };

  const placeException = (lesson: Extract<Lesson, { kind: 'exception' }>): Placed => {
    const place = placeOf(lesson.repo);
    if (place === undefined) return unlisted(lesson.repo);
    const { to, base, folder } = place;
    if (base === undefined) return { why: UNREAD };
    const held = heldRule(base, to, folder, lesson.rule);
    if ('why' in held) return held;
    const { path, found } = held;
    if (found.rule.doNotApplyWhen !== undefined) {
      return { why: `rule ${lesson.rule} already has a do not apply when` };
    }
    const doNotApplyWhen = { when: withoutLeaks(lesson.text), case: withoutLeaks(lesson.case) };
    return {
      repo: to,
      files: [{ path, text: formatRule({ ...found.rule, doNotApplyWhen }, found.body) }],
      line: `exception ${lesson.id} for rule ${lesson.rule} (case: ${unlinked(doNotApplyWhen.case)})`,
    };
  };

  const placeCuration = (
    lesson: Exclude<Lesson, { kind: 'rule' | 'guidance' | 'exception' }>,
  ): Placed => {
    const repeated = lesson.rules.find((id, at) => lesson.rules.indexOf(id) !== at);
    if (repeated !== undefined) return { why: `it names rule ${repeated} twice` };
    const place = placeOf(lesson.repo);
    if (place === undefined) return unlisted(lesson.repo);
    const { to, base, folder } = place;
    if (base === undefined) return { why: UNREAD };
    const files = new Map<string, string>();
    const made = `${folder}/${lesson.id}.md`;
    const taken = lesson.kind === 'combine' ? takenWhy(base, to, made) : undefined;
    if (taken !== undefined) return { why: taken };
    const joined = lesson.kind === 'merge' ? lesson.rules.slice(1) : lesson.rules;
    for (const id of lesson.rules) {
      const held = heldRule(base, to, folder, id);
      if ('why' in held) return held;
      const { path, found } = held;
      if (joined.includes(id)) {
        files.set(path, formatRule({ ...found.rule, status: 'retired' }, found.body));
      }
    }
    if (lesson.kind === 'combine') {
      files.set(made, newRuleFile(lesson, `combine of ${lesson.rules.join(', ')}`, today));
    }
    if (files.size === 0) return { why: 'it names no rule to change' };
    return {
      repo: to,
      files: listed(files),
      line: `${lesson.kind} ${lesson.id} of rules ${lesson.rules.join(', ')}`,
    };
  };

  const placeGuidance = (lesson: Extract<Lesson, { kind: 'guidance' }>): Placed => {
    const own = `recipes/${lesson.recipe}.jsonc`;
    const shipped = `defaults/recipes/${lesson.recipe}.jsonc`;
    const read = repositories.flatMap(({ repo, files }) =>
      files === undefined ? [] : [{ repo, files }],
    );
    // A copy that is not read could be the one a change goes into.
    if (brewery === undefined || read.length < repositories.length) return { why: UNREAD };
    // The Brewery's own copy replaces a default, so it is the one a change goes into.
    const copies = [
      { to: BREWERY, path: own, text: brewery[own] },
      ...read.map(({ repo, files }) => ({ to: repo, path: shipped, text: files[shipped] })),
    ];
    const place = copies.find(({ text }) => text !== undefined);
    if (place?.text === undefined) {
      return { why: `no copy of recipe ${lesson.recipe} is held by the Brewery or a repository` };
    }
    try {
      const text = editGuidance(
        pending.get(place.to)?.files.get(place.path) ?? place.text,
        lesson.field,
        lesson.text,
      );
      return {
        repo: place.to,
        files: [{ path: place.path, text }],
        line: `guidance ${lesson.id} to ${lesson.field} of recipe ${lesson.recipe}`,
      };
    } catch (error) {
      return { why: `recipe ${lesson.recipe}: ${messageOf(error)}` };
    }
  };

  for (const number of accepted) {
    const proposal = lessons[number - 1];
    if (proposal === undefined) throw new Error(`no proposal numbered ${number}`);
    const parsed = Lesson.safeParse(proposal);
    if (!parsed.success) {
      leftOut.push({
        id: proposal.id,
        why: parsed.error.issues
          .map(({ path, message }) => `${path.join('.')}: ${message}`)
          .join('; '),
      });
      continue;
    }
    const lesson = parsed.data;
    const placed =
      lesson.kind === 'rule'
        ? placeRule(lesson)
        : lesson.kind === 'guidance'
          ? placeGuidance(lesson)
          : lesson.kind === 'exception'
            ? placeException(lesson)
            : placeCuration(lesson);
    if ('why' in placed) {
      leftOut.push({ id: lesson.id, why: placed.why });
      continue;
    }
    const change: Pending = pending.get(placed.repo) ?? { files: new Map(), entries: [] };
    pending.set(placed.repo, change);
    for (const { path, text } of placed.files) change.files.set(path, text);
    const sources = 'sources' in lesson ? lesson.sources : [];
    change.entries.push(
      [
        `- ${placed.line}: ${unlinked(quoted(withoutLeaks(lesson.text)))}`,
        ...evidenceOfSources(
          state,
          sources,
          ruleExcepted(lesson),
          mayQuoteIn(readers, placed.repo),
        ).map((line) => `  - ${unlinked(withoutLeaks(line))}`),
      ].join('\n'),
    );
  }

  const who = via === 'barkeeper' ? 'The Barkeeper' : 'A person';
  const typed = via === 'once' ? ', typed by the Barkeeper' : '';
  const head = `${who} accepted these proposals of a learning list${typed}:`;
  return {
    changes: [...pending].map(([repo, { files, entries }]) => ({
      repo,
      files: listed(files),
      body: [head, '', ...entries].join('\n'),
    })),
    leftOut,
  };
};
