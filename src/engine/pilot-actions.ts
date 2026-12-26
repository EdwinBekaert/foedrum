// The writeFindings action of a pilot (docs/design/recipes/recipes.md): each point's latest finding
// over every trial, and the orders its panel filed, are committed to the Brewery's branch
// `foedrum/pilot/<n>`, n the Brewery issue, pushed and linked in a comment on that issue, each a
// ledger effect found by its key (I4). Where the shell gives no clone of the Brewery the comment
// holds the findings itself. Nothing is written to a target repository.

import { MOST_SUB_ORDERS } from '../schemas/events.ts';
import { findingsOf, PILOT_FINDINGS, type PilotFinding } from '../schemas/pilot-findings.ts';
import type { PanelBounds } from '../schemas/pilot-panel.ts';
import { outputOf } from './approved-plan.ts';
import type { AttemptRef } from './attempt-key.ts';
import { type IssueMarks, markedComment } from './claim-effects.ts';
import { breweryIssueOf } from './claim-order-of.ts';
import { longestComment } from './comment-revisions.ts';
import type { DriverActions } from './driver.ts';
import { attemptRecipeOf, type Batch, batchOf, orderOf, type State, type Step } from './fold.ts';
import { issueUrl } from './order-changes.ts';
import { withoutSecrets } from './out-doc-text.ts';
import { plainWithin } from './plain-within.ts';
import { brewedOf, counted, tokens as tokensText } from './receipt.ts';
import type { StepBrewers } from './recipe-files.ts';
import { scopeAt } from './scope-review.ts';
import { askedOf, type Repositories } from './shelf.ts';
import { type BreweryClone, filingActions } from './stocktake-actions.ts';

export interface PilotActionsOptions {
  /** The Brewery's clone; without it the findings are not committed. */
  clone: BreweryClone | undefined;
  marks: Pick<IssueMarks, 'findComment' | 'comment'>;
  /** The Brewery repository, `owner/name`: where the findings are commented. */
  brewery: string;
  /** Whether step `stepId` of the recipe of attempt `ref` is the pilot's trial. */
  isTrial: (state: State, ref: AttemptRef, stepId: string) => boolean;
}

/**
 * The `isTrial` of the loaded recipes' brewers: the trial is the step whose brewer writes the
 * pilot's findings. Throws, naming it, when the attempt has no recipe.
 */
export const pilotTrialOf =
  (
    brewers: Pick<StepBrewers, 'find'>,
    repositories?: Repositories,
  ): PilotActionsOptions['isTrial'] =>
  (state, ref, stepId) => {
    const recipe = attemptRecipeOf(state, ref);
    if (recipe === undefined) {
      throw new Error(`the batch ${ref.batchId} has no recipe to find the pilot's trial in`);
    }
    const asked = askedOf(state, ref.batchId, repositories);
    return brewers.find(recipe, stepId, asked)?.brewer.output.schema === PILOT_FINDINGS;
  };

/** What the action writes, as the batch recorded it. */
interface Pilot {
  /** The Brewery issue the findings are commented on, and the number the branch is named after. */
  issue: number;
  findings: readonly PilotFinding[];
  /** The orders its panel filed, over every round: Brewery issues. */
  orders: readonly { issue: number; repo: string }[];
  /** The attempts of the trial. */
  rounds: number;
  /** The tokens of every session of the batch; none when none recorded its usage. */
  tokens: number | undefined;
}

/** The effects of this action are named `pilot.<stage>`, which routes them to it. */
export const PILOT_EFFECT = /^pilot\./;

const pathOf = (issue: number): string => `pilot/${issue}/findings.md`;

/**
 * A finding, which a model wrote, as one line of plain text of at most `most` characters. It is read
 * for a secret as written and as shown: escaping can hide one, and can make what the push's scan
 * takes for one. The Brewery's clone holds no commit a finding may name.
 */
const shown = (text: string, most: number): string => {
  const left = (each: string): string => withoutSecrets(each, '', () => false);
  return left(plainWithin(left(text), most));
};

const sections = (findings: readonly PilotFinding[], most: number): string =>
  findings.map(({ point, text }) => `## Point ${point}\n\n${shown(text, most)}`).join('\n\n');

/** The list of the orders filed, by full link since a file links no `#n`; nothing for none. */
const ordersText = ({ orders }: Pilot, brewery: string): string => {
  const lines = orders.map(
    ({ issue, repo }) => `- [#${issue}](${issueUrl(brewery, issue)}) in ${repo}`,
  );
  return lines.length === 0 ? '' : `\n\n## Orders filed\n\n${lines.join('\n')}`;
};

const fileText = (pilot: Pilot, brewery: string): string =>
  `# Findings of pilot ${pilot.issue}\n\n${sections(pilot.findings, Number.POSITIVE_INFINITY)}${ordersText(pilot, brewery)}\n`;

const commentText = (pilot: Pilot, brewery: string, commit: string | undefined): string => {
  const { issue, findings, rounds, tokens } = pilot;
  const took = tokens === undefined ? 'no tokens recorded' : tokensText(tokens);
  const head = `# Pilot findings\n\n${counted(rounds, 'round')}, ${took}.`;
  const orders = ordersText(pilot, brewery);
  if (commit === undefined) {
    // The findings and orders share `longestComment`; the rest fits in what GitHub takes beyond it.
    const each = Math.floor((longestComment - orders.length) / findings.length);
    return `${head} The findings are not committed: the shell gives no clone of the Brewery.\n\n${sections(findings, each)}${orders}`;
  }
  const path = pathOf(issue);
  return `${head}\n\nThe findings are in [\`${path}\`](https://github.com/${brewery}/blob/${commit}/${path}).${orders}`;
};

/** Each point's latest finding over every trial since the trial last ran anew, by point. */
const latestFindings = (batch: Batch, trial: Step): PilotFinding[] => {
  const from = trial.anewAt ?? 0;
  const latest = new Map<number, PilotFinding>();
  for (const { attempt } of trial.attempts.values()) {
    if (attempt < from) continue;
    const output = outputOf(batch, { stepId: trial.id, attempt });
    for (const each of findingsOf(output) ?? []) latest.set(each.point, each);
  }
  return [...latest.values()].sort((a, b) => a.point - b.point);
};

/** What the findings of `ref`'s batch are; throws when there are none to write. */
const pilotOf = (state: State, ref: AttemptRef, isTrial: PilotActionsOptions['isTrial']): Pilot => {
  const batch = batchOf(state, ref.batchId);
  const issue = breweryIssueOf(state, batch);
  if (issue === undefined) throw new Error(`the batch ${ref.batchId} has no Brewery issue`);
  const trial = [...batch.steps].find(([stepId]) => isTrial(state, ref, stepId))?.[1];
  const findings = trial === undefined ? [] : latestFindings(batch, trial);
  if (trial === undefined || findings.length === 0) {
    throw new Error("the pilot's trial left no findings to read");
  }
  const orders = [...state.subOrders.values()]
    .filter(({ plan, cancelled }) => plan?.batchId === batch.id && !cancelled)
    .map(({ issue, repo }) => ({ issue, repo }));
  return { issue, findings, orders, rounds: trial.attempts.size, tokens: brewedOf(batch)?.tokens };
};

/**
 * What a panel's answer may name in `batchId`: the points of the scope its approval signed off, and
 * as many orders as its order has room for, which is none for a sub-order, since it is never split.
 */
export const panelBoundsOf = (state: State, batchId: string): PanelBounds => {
  const batch = batchOf(state, batchId);
  const scope = batch.approval === undefined ? undefined : scopeAt(batch, batch.approval);
  const order = breweryIssueOf(state, batch);
  return {
    points: scope?.map(({ number }) => number) ?? [],
    room:
      order === undefined || state.subOrders.has(order)
        ? 0
        : MOST_SUB_ORDERS - orderOf(state, order).subOrders.length,
  };
};

/** The writeFindings action's effects and ending, for the driver. */
export const pilotActions = (options: PilotActionsOptions): DriverActions => {
  const { clone, marks, brewery, isTrial } = options;
  return filingActions({
    name: 'pilot',
    clone,
    marks,
    brewery,
    read: (state, ref) => {
      const pilot = pilotOf(state, ref, isTrial);
      return {
        branch: `foedrum/pilot/${pilot.issue}`,
        issue: pilot.issue,
        message: `Add the findings of pilot ${pilot.issue}`,
        findingsPath: pathOf(pilot.issue),
        text: async () => fileText(pilot, brewery),
        comment: (key, commit) => markedComment(commentText(pilot, brewery, commit), key),
      };
    },
  });
};
