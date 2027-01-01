// The inputs a brewer file names, and where the text of each is read from. The inputs are
// docs/design/recipes/brewers.md's.

import { basename, join } from 'node:path';
import type { ChecksInput } from '../engine/check-readings.ts';
import { type DocsPart, describedPages } from '../engine/docs-step.ts';
import type { EarlierSectionsInput } from '../engine/earlier-sections.ts';
import type { Attempt, Batch, State } from '../engine/fold.ts';
import type { LearningsInput } from '../engine/learnings.ts';
import type { OpenPullRequestsInput } from '../engine/open-pull-requests-input.ts';
import type { OrdersInput } from '../engine/orders-input.ts';
import type { OutsideTexts } from '../engine/outside-questions.ts';
import { latestPlan } from '../engine/plan-comment.ts';
import {
  CLASSES_INPUT,
  type Lens,
  type OfferedSources,
  type RecipeChoice,
  type RecipeSources,
  type StepBrewer,
} from '../engine/recipe-files.ts';
import type { ReleaseInput } from '../engine/release-input.ts';
import { outDocPath } from '../engine/state-branch.ts';
import { succeededIn } from '../engine/succeeded-attempt.ts';
import { cappedMap, type MappedRepository, mapLines, mapName } from '../engine/system-map.ts';
import { sameRepo } from '../engine/task-tree.ts';
import { bounded, flatLine, MAX_ROUTE_INPUT_BYTES, unlessSecret } from '../formats/input-text.ts';
import type { BrewerFrontmatter } from '../schemas/brewer.ts';
import type { Command } from '../schemas/primitives.ts';
import type { RepositoryRecipes } from './attempt-recipe-lists.ts';
import { MAX_CHANGE_INPUT_BYTES } from './attempt-rounds.ts';
import { scoutFolderOf } from './attempt-session.ts';
import type { InputSource } from './prompt.ts';

/**
 * Where the text of an input is read from: the order's issue, a file inside `root`, or nowhere,
 * since the brewer's loader read it (a lens).
 */
export type InputRead =
  | { kind: 'order'; issue: number; repo?: string }
  | { kind: 'file'; path: string; root: string }
  | { kind: 'text'; text: string };

/** An input of the brewer, where it comes from, and where its text is read. */
export interface PlannedInput {
  name: string;
  source: InputSource;
  read: InputRead;
}

/** The worktree a finished attempt ran in: its own, else the one its session names. */
const worktreeOf = (ran: Attempt | undefined): string | undefined =>
  ran?.phase === 'finished' ? (ran.worktree?.path ?? ran.session?.worktree) : undefined;

/**
 * Where the state branch keeps the out doc that the input `step:<step>` reads, once the batch's
 * worktrees are cleaned: that of the latest attempt of `step` that succeeded, which
 * `inputsOf` found before it came here.
 */
export const keptOutDocOf = (batch: Batch, step: string): string =>
  outDocPath({
    batchId: batch.id,
    stepId: step,
    attempt: succeededIn(batch, step)?.attempt ?? 0,
  });

/**
 * The Brewery's repositories and their bases, and the one an attempt's worktree holds: none for a
 * Brewery order's folder of checkouts, whose `checkouts` say where each one is.
 */
interface BreweryRepositories {
  repositories: readonly {
    repo: string;
    base: string;
    description?: string;
    sensitivePaths?: readonly string[];
  }[];
  /** Each repository's recorded system map entry, by lower-case name. */
  map?: State['systemMap'];
  own: string | undefined;
  checkouts?: readonly { repo: string; path: string }[];
}

/**
 * The text of an input `from: "repositories"`: one line per repository, its own marked, or in a
 * folder of checkouts the folder each one is read in, each followed by its sensitive paths, kept
 * whole, and its lines of the system map, held to its size.
 */
const repositoriesText = ({ repositories, map, own, checkouts }: BreweryRepositories): string => {
  const line = ({ repo, base }: { repo: string; base: string }): string => {
    const checkout = checkouts?.find((each) => sameRepo(each.repo, repo));
    if (checkout !== undefined) {
      return `- ${repo}, base ${base}: read it in ${basename(checkout.path)}/`;
    }
    if (own !== undefined && sameRepo(repo, own)) {
      return `- ${repo}, base ${base}: this attempt's repository, the one in your worktree`;
    }
    return `- ${repo}, base ${base}`;
  };
  const heading =
    checkouts === undefined
      ? "The Brewery's repositories, each with the base its work starts from:"
      : "The Brewery's repositories, each checked out read-only at its base in a folder of your working directory, none of them this attempt's own:";
  const mapped: MappedRepository[] = repositories.map(({ repo, description }) => {
    const entry = map?.get(repo.toLowerCase())?.entry;
    return {
      repo,
      ...(description === undefined ? {} : { description }),
      ...(entry === undefined ? {} : { entry }),
    };
  });
  // Each glob is the owner's text on its way to a prompt: it stays on this one line.
  const sensitive = ({ sensitivePaths = [] }: { sensitivePaths?: readonly string[] }): string =>
    sensitivePaths.length === 0
      ? ''
      : `\n  Sensitive paths: ${sensitivePaths.map(mapName).join(', ')}`;
  const blocks = repositories.map((repository, at) => ({
    line: line(repository) + sensitive(repository),
    map: mapLines(mapped[at] ?? repository, mapped),
  }));
  return [heading, ...cappedMap(blocks)].join('\n');
};

/** The input `name` of the text `text`, which needs no file read. */
const textInput = (name: string, source: InputSource, text: string): PlannedInput => ({
  name,
  source,
  read: { kind: 'text', text },
});

/** The input `name`: the Brewery's repositories, one line each. */
const repositoriesInput = (name: string, brewery: BreweryRepositories): PlannedInput =>
  textInput(name, { kind: 'repositories' }, repositoriesText(brewery));

/**
 * The input `name` of the batch's latest plan: the out doc of the plan
 * attempt that wrote it, read where that attempt ran; throws while the batch has none.
 */
const planInput = (
  name: string,
  batch: Batch,
  stepBrewer: (stepId: string, attempt?: number) => StepBrewer | undefined,
): PlannedInput => {
  const latest = latestPlan(batch);
  if (latest !== undefined) {
    const { stepId: step, attempt } = latest;
    const root = worktreeOf(batch.steps.get(step)?.attempts.get(attempt));
    const doc = stepBrewer(step, attempt)?.brewer.output.doc;
    if (root !== undefined && doc !== undefined) {
      return {
        name,
        source: { kind: 'plan', step, attempt },
        read: { kind: 'file', path: join(root, doc), root },
      };
    }
  }
  throw new Error(`the input "${name}" needs the batch's plan, which it has none of yet`);
};

/**
 * What a rechecking stocktake's brewer reads of the last stocktake: its commit, its open
 * findings as text, and, for a Stocktaker, the names of the files changed between that commit and
 * `head`, the commit this stocktake reads.
 */
export interface RecheckInputs {
  commit: string;
  findings: string;
  head: string;
  changedFiles?: string;
}

/** The findings a stocktake left open, for its walk-through: the commit it read and them as text. */
export interface WalkThroughInput {
  commit: string;
  findings: string;
}

/** The test line `foedrum.jsonc` gives an attempt's repository. */
export interface TestLineInput {
  repo: string;
  command: Command;
}

/** A repository's testChanged line on this platform from `base`, `{base}` replaced. */
export interface TestChangedInput {
  repo: string;
  base: string;
  line: string;
}

/**
 * The docs part where the batch started, against the change from `since`: the decision records'
 * folder and each page whose `describes` matched, with what it matched.
 */
export interface DocsPartInput {
  repo: string;
  since: string;
  text: string;
}

/** The most matched paths a page of the docs input lists, so no page crowds out the next. */
const MOST_MATCHED = 200;

/** The docs-part input's text; `cut` when the changed paths were more than git's answer holds. */
export const docsPartText = (docs: DocsPart, changed: readonly string[], cut: boolean): string => {
  const globs = (named: readonly string[]) => named.map(flatLine).join(', ');
  const entries = describedPages(changed, docs).map(({ page, matched }) => {
    const more = matched.length - MOST_MATCHED;
    const listed = matched.slice(0, MOST_MATCHED).map((path) => `  - ${flatLine(path)}\n`);
    return `\n- pages ${globs(page.paths)}, which describe ${globs(page.describes)}; the change matched:\n${listed.join('')}${more > 0 ? `  - and ${more} more\n` : ''}`;
  });
  const folder =
    docs.decisions === undefined
      ? 'The docs part names no folder of decision records.'
      : `The decision records are in the folder ${flatLine(docs.decisions)}.`;
  const heading =
    entries.length === 0
      ? '\n\nNo page describes what the change touched.'
      : '\n\nThe pages that describe what the change touched:\n';
  const partial = cut ? '\nThe list of changed files is cut: a page may be missing.\n' : '';
  return bounded(
    `${folder}${heading}${entries.join('')}${partial}`,
    MAX_CHANGE_INPUT_BYTES,
    'docs input',
  );
};

/** The test-line input's text: the line as written, or each platform's line of it, named. */
const testLineText = (command: Command): string =>
  typeof command === 'string'
    ? command
    : (['run', 'windows', 'macos', 'linux'] as const)
        .flatMap((key) => (command[key] === undefined ? [] : [`${key}: ${command[key]}`]))
        .join('\n');

/** Where a recipe's file and those of its brewers and lenses come from, a line under it. */
const fromLine = (from: RecipeSources | undefined): string => {
  if (from === undefined) return '';
  const named = (kind: string, names: readonly string[]) =>
    names.length === 0 ? [] : [`${kind} ${names.join(', ')}`];
  const parts = [from.recipe, ...named('brewers', from.brewers), ...named('lenses', from.lenses)];
  return `  From: ${parts.join('; ')}\n`;
};

/** A line per recipe, its name, type and description, and under it its guidance and sources. */
const recipeEntries = (choices: readonly RecipeChoice[], sources?: OfferedSources): string =>
  choices
    .map(
      (choice) =>
        // A description is a repository's own text too: on one line, it starts no entry.
        `- ${choice.name} (${choice.type}): ${flatLine(choice.description)}\n` +
        `  Choose when: ${choice.guidance.chooseWhen}\n` +
        `  Not when: ${choice.guidance.notWhen}\n` +
        `  Best used: ${choice.guidance.bestUsed}\n` +
        fromLine(sources?.get(choice.name)),
    )
    .join('');

/** The list of one repository's recipes, under its name. */
const repositoryEntries = ({ repo, list }: RepositoryRecipes): string =>
  'broken' in list
    ? `Repository ${repo} is broken, so no order can be planned for it: ${unlessSecret(flatLine(list.broken))}\n`
    : `Repository ${repo}:\n${recipeEntries(list.choices, list.sources)}`;

/**
 * The recipes input `name`: those of `choices`, or per repository those of `apart`, each held to a
 * limit of its own so that no repository's list cuts another's.
 */
const recipesInput = (
  name: string,
  choices: readonly RecipeChoice[],
  sources?: OfferedSources,
  apart?: readonly RepositoryRecipes[],
): PlannedInput =>
  textInput(
    name,
    { kind: 'recipes' },
    apart === undefined
      ? recipeEntries(choices, sources)
      : apart
          .map((each) =>
            bounded(repositoryEntries(each), MAX_ROUTE_INPUT_BYTES, "repository's recipes"),
          )
          .join('\n'),
  );

/**
 * The input `name`: the changed lines a plan aims a sub-order at (`sub-order-lines`), or the most
 * a sub-order holds (`sub-order-most-lines`), as the Brewery sets them; or the lines of the batch's
 * first plan (`first-plan-lines`).
 */
const linesInput = (
  name: string,
  kind: 'sub-order-lines' | 'sub-order-most-lines' | 'first-plan-lines',
  lines: number,
): PlannedInput => textInput(name, { kind }, `${lines.toLocaleString('en-US')} changed lines`);

/**
 * What the engine gives a step whose lenses review a plan, after its brewer's own inputs: the
 * batch's latest plan as `plan`, the Brewery's repositories as `repositories`, its recipes as
 * `recipes`, the list the Brewmaster reads, and the size of a sub-order: the aim as `subOrderLines`
 * and the most as `subOrderMostLines`.
 */
export const planLensInputs = (
  batch: Batch,
  stepBrewer: (stepId: string, attempt?: number) => StepBrewer | undefined,
  brewery: BreweryRepositories,
  choices: readonly RecipeChoice[] = [],
  subOrderLines?: number,
  subOrderMostLines?: number,
  apart?: readonly RepositoryRecipes[],
  sources?: OfferedSources,
): PlannedInput[] => [
  planInput('plan', batch, stepBrewer),
  repositoriesInput('repositories', brewery),
  recipesInput('recipes', choices, sources, apart),
  ...(subOrderLines === undefined
    ? []
    : [linesInput('subOrderLines', 'sub-order-lines', subOrderLines)]),
  ...(subOrderMostLines === undefined
    ? []
    : [linesInput('subOrderMostLines', 'sub-order-most-lines', subOrderMostLines)]),
];

/** The input of a Stocktaker whose step names its attack classes: those classes, one a line. */
export const classesInput = (classes: readonly string[]): PlannedInput =>
  textInput(CLASSES_INPUT, { kind: 'classes' }, classes.join('\n'));

/** What `inputsOf` plans the inputs of an attempt from. */
export interface InputsOptions {
  inputs: BrewerFrontmatter['inputs'];
  batch: Batch;
  /**
   * A step's brewer in the recipe the attempt `attempt` of it was scheduled under, the attempt
   * whose out doc an input reads; without one, in the planned attempt's.
   */
  stepBrewer: (stepId: string, attempt?: number) => StepBrewer | undefined;
  worktree: string;
  lenses?: ReadonlyMap<string, Lens> | undefined;
  brewery?: BreweryRepositories | undefined;
  choices?: readonly RecipeChoice[] | undefined;
  sources?: OfferedSources | undefined;
  /** The recipes of each repository apart, for a step that lists them for several. */
  apart?: readonly RepositoryRecipes[] | undefined;
  /** Whether the step corrects the batch's plan. */
  corrects?: boolean | undefined;
  planEntry?: string | undefined;
  release?: ReleaseInput | undefined;
  recipeHas?: ((stepId: string) => boolean) | undefined;
  checks?: ChecksInput | undefined;
  /** The Brewery issue that is a claimed batch's order, which its order input's source names. */
  breweryIssue?: number | undefined;
  earlierSections?: EarlierSectionsInput | undefined;
  testLine?: TestLineInput | undefined;
  testChanged?: TestChangedInput | undefined;
  learnings?: LearningsInput | undefined;
  subOrderLines?: number | undefined;
  subOrderMostLines?: number | undefined;
  /** The plan lenses that review the plan this step writes, in its recipe's order. */
  planLenses?: readonly Lens[] | undefined;
  firstPlanLines?: number | undefined;
  orders?: OrdersInput | undefined;
  openPullRequests?: OpenPullRequestsInput | undefined;
  recheck?: RecheckInputs | undefined;
  walkThrough?: WalkThroughInput | undefined;
  docsPart?: DocsPartInput | undefined;
  hunters?: StepBrewer['hunters'] | undefined;
  childrenOf?: StepBrewer['childrenOf'] | undefined;
  outside?: OutsideTexts | undefined;
}

/**
 * Where each of `inputs` is read from, leaving out those of a step the batch skipped, that
 * `recipeHas` says its recipe does not have, or with no succeeded attempt yet; throws when a step
 * it names is no brewer's. A lens input's text is in `lenses`, a repositories input's in
 * `brewery`, the recipes input's in `choices`, and each other input the engine fills in the option
 * of its name, left out when that is undefined. The inputs are docs/design/recipes/brewers.md's.
 */
export function inputsOf({
  inputs,
  batch,
  stepBrewer,
  worktree,
  lenses = new Map(),
  brewery,
  choices = [],
  sources,
  apart,
  corrects = false,
  planEntry,
  release,
  recipeHas = () => true,
  checks,
  breweryIssue,
  earlierSections,
  testLine,
  testChanged,
  learnings,
  subOrderLines,
  subOrderMostLines,
  planLenses = [],
  firstPlanLines,
  orders,
  openPullRequests,
  recheck,
  walkThrough,
  docsPart,
  hunters,
  childrenOf = () => undefined,
  outside = {},
}: InputsOptions): PlannedInput[] {
  // A step the batch skipped, or one its recipe does not have, gives the input nothing.
  const stepLeftOut = (step: string): boolean =>
    (batch.skipped?.has(step) ?? false) || !recipeHas(step);
  /** The input `name` of the out doc `step` wrote when it last succeeded: none before it has. */
  const outDocInput = (name: string, step: string): PlannedInput | PlannedInput[] => {
    const done = succeededIn(batch, step);
    const output = stepBrewer(step, done?.attempt)?.brewer.output;
    if (output === undefined) {
      // A check, an action or a group: a mistake in the brewer's file, never left out.
      throw new Error(
        `the input "${name}" names step ${step}, which is no brewer's step and has no out doc`,
      );
    }
    const { doc } = output;
    // A Hop scout wrote its out doc in its session's own folder, not in its worktree.
    const scratch = done?.session && scoutFolderOf(output.schema, batch.id, done.session);
    const root = scratch ?? worktreeOf(done);
    if (root === undefined) return [];
    return {
      name,
      source: { kind: 'out-doc', step },
      read: { kind: 'file', path: join(root, doc), root },
    };
  };
  /** The input `name` of the out docs the steps of `group` wrote, one each. */
  const groupInput = (name: string, group: string): PlannedInput[] => {
    if (stepLeftOut(group)) return [];
    const children = childrenOf(group);
    if (children === undefined) {
      throw new Error(`the input "${name}" names step ${group}, which is no parallel group`);
    }
    return children
      .filter((child) => !stepLeftOut(child))
      .flatMap((child) => outDocInput(name, child));
  };
  /** The input `name` of the texts of `each`, which has at least one lens. */
  const lensTexts = (name: string, each: readonly Lens[]): PlannedInput => {
    const [first] = each;
    if (first !== undefined && each.length === 1) {
      return textInput(name, { kind: 'lens', lens: first.name, path: first.path }, first.text);
    }
    const source: InputSource = {
      kind: 'lenses',
      lenses: each.map(({ name, path }) => ({ lens: name, path })),
    };
    // Each lens file as it is, a blank line apart.
    const texts = each.map(({ text }) => (text.endsWith('\n') ? text : `${text}\n`));
    return textInput(name, source, texts.join('\n'));
  };
  /** The input `name` of the lenses `from` names: a step's lenses together are one that names each. */
  const lensInput = (name: string, from: string): PlannedInput => {
    const named = from.slice('lens:'.length).split(',');
    const each = named.flatMap((lens) => lenses.get(lens) ?? []);
    // The loader refuses a brewer whose lens it did not find.
    if (each.length < named.length) throw new Error(`the input "${name}" has no ${from}`);
    return lensTexts(name, each);
  };
  const planned = ({ name, from }: (typeof inputs)[number]): PlannedInput | PlannedInput[] => {
    switch (from) {
      case 'order': {
        const { issue, repo } = batch;
        const read: InputRead = { kind: 'order', issue, ...(repo === undefined ? {} : { repo }) };
        const claimed = breweryIssue === undefined ? {} : { breweryIssue };
        return { name, source: { kind: 'issue-body', issue, ...claimed }, read };
      }
      case 'repositories':
        if (brewery === undefined) throw new Error(`the input "${name}" has no repositories`);
        return repositoriesInput(name, brewery);
      case 'recipes':
        return recipesInput(name, choices, sources, apart);
      case 'outside-questions':
      case 'outside-answers': {
        const asked = outside[from];
        return asked === undefined ? [] : textInput(name, { kind: from }, asked);
      }
      case 'sub-order-lines':
        return subOrderLines === undefined ? [] : linesInput(name, from, subOrderLines);
      case 'sub-order-most-lines':
        return subOrderMostLines === undefined ? [] : linesInput(name, from, subOrderMostLines);
      case 'first-plan-lines':
        return firstPlanLines === undefined ? [] : linesInput(name, from, firstPlanLines);
      // What will review the plan this step writes: left out when no lens step does.
      case 'plan-lenses':
        return planLenses.length === 0 ? [] : lensTexts(name, planLenses);
      // A plan entry is a sub-order's: left out of a batch that is none.
      case 'plan-entry': {
        const origin = batch.plan;
        if (origin === undefined) return [];
        if (planEntry === undefined) {
          throw new Error(
            `the input "${name}" needs the plan entry ${origin.entry} of batch ${origin.batchId}, which was not read`,
          );
        }
        return textInput(name, { kind: 'plan-entry', origin }, planEntry);
      }
      case 'release': {
        if (release === undefined) return [];
        const { releases, text } = release;
        return textInput(name, { kind: 'release', issue: batch.issue, releases }, text);
      }
      case 'checks':
        return checks === undefined
          ? []
          : textInput(name, { kind: 'checks', commit: checks.commit }, checks.text);
      case 'earlier-sections': {
        if (earlierSections === undefined) return [];
        const { attempt, text } = earlierSections;
        return textInput(name, { kind: 'earlier-sections', attempt }, text);
      }
      case 'docs-part': {
        if (docsPart === undefined) return [];
        const { repo, since, text } = docsPart;
        return textInput(name, { kind: 'docs-part', repo, since }, text);
      }
      case 'test-line': {
        if (testLine === undefined) return [];
        const { repo, command } = testLine;
        return textInput(name, { kind: 'test-line', repo }, testLineText(command));
      }
      case 'test-changed': {
        if (testChanged === undefined) return [];
        const { repo, base, line } = testChanged;
        return textInput(name, { kind: 'test-changed', repo, base }, line);
      }
      case 'learnings':
        return learnings === undefined
          ? []
          : textInput(name, { kind: 'learnings' }, learnings.text);
      case 'orders':
        return orders === undefined ? [] : textInput(name, { kind: 'orders' }, orders.text);
      case 'open-pull-requests':
        return openPullRequests === undefined
          ? []
          : textInput(name, { kind: 'open-pull-requests' }, openPullRequests.text);
      case 'earlier-findings':
        return recheck === undefined
          ? []
          : textInput(name, { kind: 'earlier-findings', commit: recheck.commit }, recheck.findings);
      case 'changed-files': {
        if (recheck?.changedFiles === undefined) return [];
        const { commit: since, head: commit, changedFiles } = recheck;
        return textInput(name, { kind: 'changed-files', since, commit }, changedFiles);
      }
      case 'stocktake-findings': {
        if (walkThrough === undefined) return [];
        const { commit, findings } = walkThrough;
        return textInput(name, { kind: 'stocktake-findings', commit }, findings);
      }
      case 'hunters': {
        if (hunters === undefined) return [];
        const lines = hunters.map(({ field, lens, classes }) => {
          const hunts = classes === undefined ? '' : `, classes: ${classes.join('; ')}`;
          return `${field}: ${lens}${hunts}`;
        });
        const classed = hunters.some(({ classes }) => classes !== undefined);
        return textInput(name, { kind: 'hunters', classed }, lines.join('\n'));
      }
      // For a step that corrects the plan: one a person chose, or one a findings route sent back.
      case 'plan':
        return corrects ? planInput(name, batch, stepBrewer) : [];
      // Read after the out doc of the map it lists the tests of, so the caller adds it.
      case 'older-tests':
        return [];
    }
    if (from.startsWith('step:')) {
      const step = from.slice('step:'.length);
      return stepLeftOut(step) ? [] : outDocInput(name, step);
    }
    if (from.startsWith('group:')) return groupInput(name, from.slice('group:'.length));
    if (from.startsWith('lens:')) return lensInput(name, from);
    // `file:<path>`: a relative path with `/`, checked by the brewer's schema.
    const path = from.slice('file:'.length);
    const read: InputRead = {
      kind: 'file',
      path: join(worktree, ...path.split('/')),
      root: worktree,
    };
    return { name, source: { kind: 'file', path }, read };
  };
  return inputs.flatMap(planned);
}
