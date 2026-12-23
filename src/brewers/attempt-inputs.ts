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
  type RecipeChoice,
  type StepBrewer,
} from '../engine/recipe-files.ts';
import type { ReleaseInput } from '../engine/release-input.ts';
import { outDocPath } from '../engine/state-branch.ts';
import { succeededIn } from '../engine/succeeded-attempt.ts';
import { cappedMap, type MappedRepository, mapLines, mapName } from '../engine/system-map.ts';
import { sameRepo } from '../engine/task-tree.ts';
import type { BrewerFrontmatter } from '../schemas/brewer.ts';
import type { Command } from '../schemas/primitives.ts';
import { SCOUTING } from '../schemas/scouting.ts';
import { MAX_CHANGE_INPUT_BYTES } from './attempt-rounds.ts';
import { scoutFolderOf } from './attempt-session.ts';
import { bounded, flatLine } from './input-text.ts';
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

/** The worktree a finished attempt ran in, a resumed one its session's. */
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

/** The input `name`: the Brewery's repositories, one line each. */
const repositoriesInput = (name: string, brewery: BreweryRepositories): PlannedInput => ({
  name,
  source: { kind: 'repositories' },
  read: { kind: 'text', text: repositoriesText(brewery) },
});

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

/**
 * The recipes input `name`: a line per recipe, its name, type and description, and under it its
 * guidance, a line each.
 */
const recipesInput = (name: string, choices: readonly RecipeChoice[]): PlannedInput => ({
  name,
  source: { kind: 'recipes' },
  read: {
    kind: 'text',
    text: choices
      .map(
        ({ name: recipe, type, description, guidance }) =>
          `- ${recipe} (${type}): ${description}\n` +
          `  Choose when: ${guidance.chooseWhen}\n` +
          `  Not when: ${guidance.notWhen}\n` +
          `  Best used: ${guidance.bestUsed}\n`,
      )
      .join(''),
  },
});

/**
 * The input `name`: the changed lines a plan aims a sub-order at (`sub-order-lines`), or the most
 * a sub-order holds (`sub-order-most-lines`), as the Brewery sets them.
 */
const subOrderSizeInput = (
  name: string,
  kind: 'sub-order-lines' | 'sub-order-most-lines',
  lines: number,
): PlannedInput => ({
  name,
  source: { kind },
  read: { kind: 'text', text: `${lines.toLocaleString('en-US')} changed lines` },
});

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
): PlannedInput[] => [
  planInput('plan', batch, stepBrewer),
  repositoriesInput('repositories', brewery),
  recipesInput('recipes', choices),
  ...(subOrderLines === undefined
    ? []
    : [subOrderSizeInput('subOrderLines', 'sub-order-lines', subOrderLines)]),
  ...(subOrderMostLines === undefined
    ? []
    : [subOrderSizeInput('subOrderMostLines', 'sub-order-most-lines', subOrderMostLines)]),
];

/** The input of a Stocktaker whose step names its attack classes: those classes, one a line. */
export const classesInput = (classes: readonly string[]): PlannedInput => ({
  name: CLASSES_INPUT,
  source: { kind: 'classes' },
  read: { kind: 'text', text: classes.join('\n') },
});

/**
 * Where each of `inputs` is read from, leaving out those of a step the batch skipped, that
 * `recipeHas` says its recipe does not have, or with no succeeded attempt yet; throws when a step
 * it names is no brewer's. `stepBrewer` finds a step's brewer in the recipe the attempt `attempt` of it was
 * scheduled under, the attempt whose out doc an input reads; without one, in the planned
 * attempt's. A lens input's text is in `lenses`, a repositories input's in `brewery`, the recipes
 * input's in `choices`, and each other input the engine fills in the parameter of its name, left
 * out when that is undefined. `breweryIssue` is the Brewery issue that is a claimed batch's order,
 * which its order input's source names. The inputs are docs/design/recipes/brewers.md's.
 */
export function inputsOf(
  inputs: BrewerFrontmatter['inputs'],
  batch: Batch,
  stepBrewer: (stepId: string, attempt?: number) => StepBrewer | undefined,
  worktree: string,
  lenses: ReadonlyMap<string, Lens> = new Map(),
  brewery?: BreweryRepositories,
  choices: readonly RecipeChoice[] = [],
  corrects = false,
  planEntry?: string,
  release?: ReleaseInput,
  recipeHas: (stepId: string) => boolean = () => true,
  checks?: ChecksInput,
  breweryIssue?: number,
  earlierSections?: EarlierSectionsInput,
  testLine?: TestLineInput,
  testChanged?: TestChangedInput,
  learnings?: LearningsInput,
  subOrderLines?: number,
  orders?: OrdersInput,
  openPullRequests?: OpenPullRequestsInput,
  recheck?: RecheckInputs,
  walkThrough?: WalkThroughInput,
  docsPart?: DocsPartInput,
  hunters?: StepBrewer['hunters'],
  subOrderMostLines?: number,
  childrenOf: NonNullable<StepBrewer['childrenOf']> = () => undefined,
  outside: OutsideTexts = {},
): PlannedInput[] {
  const isOutside = (from: string): from is keyof OutsideTexts =>
    from === 'outside-questions' || from === 'outside-answers';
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
    const session = output.schema === SCOUTING ? done?.session : undefined;
    const root = session === undefined ? worktreeOf(done) : scoutFolderOf(session.id);
    if (root === undefined) return [];
    return {
      name,
      source: { kind: 'out-doc', step },
      read: { kind: 'file', path: join(root, doc), root },
    };
  };
  // A plan input is for a step that corrects the plan: one a person chose, or one a findings route
  // sent back; left out elsewhere. A plan entry input is a sub-order's: left out of a batch that is
  // none.
  const skipped = (from: string): boolean =>
    (from === 'plan' && !corrects) ||
    (from === 'plan-entry' && batch.plan === undefined) ||
    (from === 'release' && release === undefined) ||
    (from === 'checks' && checks === undefined) ||
    (from === 'earlier-sections' && earlierSections === undefined) ||
    (from === 'test-line' && testLine === undefined) ||
    (from === 'test-changed' && testChanged === undefined) ||
    (from === 'learnings' && learnings === undefined) ||
    (from === 'sub-order-lines' && subOrderLines === undefined) ||
    (from === 'sub-order-most-lines' && subOrderMostLines === undefined) ||
    (from === 'orders' && orders === undefined) ||
    (from === 'open-pull-requests' && openPullRequests === undefined) ||
    (from === 'earlier-findings' && recheck === undefined) ||
    (from === 'changed-files' && recheck?.changedFiles === undefined) ||
    (from === 'stocktake-findings' && walkThrough === undefined) ||
    (from === 'docs-part' && docsPart === undefined) ||
    (from === 'hunters' && hunters === undefined) ||
    (isOutside(from) && outside[from] === undefined) ||
    // Read after the out doc of the map it lists the tests of, so the caller adds it.
    from === 'older-tests' ||
    (from.startsWith('step:') && stepLeftOut(from.slice('step:'.length))) ||
    (from.startsWith('group:') && stepLeftOut(from.slice('group:'.length)));
  return inputs
    .filter(({ from }) => !skipped(from))
    .flatMap(({ name, from }): PlannedInput | PlannedInput[] => {
      if (from === 'order') {
        const { issue, repo } = batch;
        const read: InputRead = { kind: 'order', issue, ...(repo === undefined ? {} : { repo }) };
        const claimed = breweryIssue === undefined ? {} : { breweryIssue };
        return { name, source: { kind: 'issue-body', issue, ...claimed }, read };
      }
      if (from === 'repositories') {
        if (brewery === undefined) throw new Error(`the input "${name}" has no repositories`);
        return repositoriesInput(name, brewery);
      }
      if (from === 'recipes') return recipesInput(name, choices);
      if (isOutside(from) && outside[from] !== undefined) {
        return { name, source: { kind: from }, read: { kind: 'text', text: outside[from] } };
      }
      if (from === 'sub-order-lines' && subOrderLines !== undefined) {
        return subOrderSizeInput(name, from, subOrderLines);
      }
      if (from === 'sub-order-most-lines' && subOrderMostLines !== undefined) {
        return subOrderSizeInput(name, from, subOrderMostLines);
      }
      if (from === 'plan-entry' && batch.plan !== undefined) {
        const origin = batch.plan;
        if (planEntry === undefined) {
          throw new Error(
            `the input "${name}" needs the plan entry ${origin.entry} of batch ${origin.batchId}, which was not read`,
          );
        }
        return {
          name,
          source: { kind: 'plan-entry', origin },
          read: { kind: 'text', text: planEntry },
        };
      }
      if (from === 'release' && release !== undefined) {
        const source = { kind: 'release', issue: batch.issue, releases: release.releases } as const;
        return { name, source, read: { kind: 'text', text: release.text } };
      }
      if (from === 'checks' && checks !== undefined) {
        const source = { kind: 'checks', commit: checks.commit } as const;
        return { name, source, read: { kind: 'text', text: checks.text } };
      }
      if (from === 'earlier-sections' && earlierSections !== undefined) {
        const source = { kind: 'earlier-sections', attempt: earlierSections.attempt } as const;
        return { name, source, read: { kind: 'text', text: earlierSections.text } };
      }
      if (from === 'docs-part' && docsPart !== undefined) {
        const { repo, since, text } = docsPart;
        return {
          name,
          source: { kind: 'docs-part', repo, since },
          read: { kind: 'text', text },
        };
      }
      if (from === 'test-line' && testLine !== undefined) {
        const source = { kind: 'test-line', repo: testLine.repo } as const;
        return { name, source, read: { kind: 'text', text: testLineText(testLine.command) } };
      }
      if (from === 'test-changed' && testChanged !== undefined) {
        const { repo, base, line } = testChanged;
        return {
          name,
          source: { kind: 'test-changed', repo, base },
          read: { kind: 'text', text: line },
        };
      }
      if (from === 'learnings' && learnings !== undefined) {
        return {
          name,
          source: { kind: 'learnings' },
          read: { kind: 'text', text: learnings.text },
        };
      }
      if (from === 'orders' && orders !== undefined) {
        return { name, source: { kind: 'orders' }, read: { kind: 'text', text: orders.text } };
      }
      if (from === 'open-pull-requests' && openPullRequests !== undefined) {
        const source = { kind: 'open-pull-requests' } as const;
        return { name, source, read: { kind: 'text', text: openPullRequests.text } };
      }
      if (from === 'earlier-findings' && recheck !== undefined) {
        const source = { kind: 'earlier-findings', commit: recheck.commit } as const;
        return { name, source, read: { kind: 'text', text: recheck.findings } };
      }
      if (from === 'changed-files' && recheck?.changedFiles !== undefined) {
        const source = {
          kind: 'changed-files',
          since: recheck.commit,
          commit: recheck.head,
        } as const;
        return { name, source, read: { kind: 'text', text: recheck.changedFiles } };
      }
      if (from === 'stocktake-findings' && walkThrough !== undefined) {
        const source = { kind: 'stocktake-findings', commit: walkThrough.commit } as const;
        return { name, source, read: { kind: 'text', text: walkThrough.findings } };
      }
      if (from === 'hunters' && hunters !== undefined) {
        const text = hunters
          .map(({ field, lens, classes }) => {
            const hunts = classes === undefined ? '' : `, classes: ${classes.join('; ')}`;
            return `${field}: ${lens}${hunts}`;
          })
          .join('\n');
        const classed = hunters.some(({ classes }) => classes !== undefined);
        return { name, source: { kind: 'hunters', classed }, read: { kind: 'text', text } };
      }
      if (from === 'plan') return planInput(name, batch, stepBrewer);
      if (from.startsWith('step:')) return outDocInput(name, from.slice('step:'.length));
      if (from.startsWith('group:')) {
        const group = from.slice('group:'.length);
        const children = childrenOf(group);
        if (children === undefined) {
          throw new Error(`the input "${name}" names step ${group}, which is no parallel group`);
        }
        return children
          .filter((child) => !stepLeftOut(child))
          .flatMap((child) => outDocInput(name, child));
      }
      if (from.startsWith('lens:')) {
        // A step's lenses together are one input that names each.
        const named = from.slice('lens:'.length).split(',');
        const each = named.flatMap((lens) => lenses.get(lens) ?? []);
        const [first] = each;
        // The loader refuses a brewer whose lens it did not find.
        if (first === undefined || each.length < named.length) {
          throw new Error(`the input "${name}" has no ${from}`);
        }
        if (each.length === 1) {
          return {
            name,
            source: { kind: 'lens', lens: first.name, path: first.path },
            read: { kind: 'text', text: first.text },
          };
        }
        return {
          name,
          source: { kind: 'lenses', lenses: each.map(({ name, path }) => ({ lens: name, path })) },
          // Each lens file as it is, a blank line apart.
          read: {
            kind: 'text',
            text: each.map(({ text }) => (text.endsWith('\n') ? text : `${text}\n`)).join('\n'),
          },
        };
      }
      // `file:<path>`: a relative path with `/`, checked by the brewer's schema.
      const path = from.slice('file:'.length);
      const read: InputRead = {
        kind: 'file',
        path: join(worktree, ...path.split('/')),
        root: worktree,
      };
      return { name, source: { kind: 'file', path }, read };
    });
}
