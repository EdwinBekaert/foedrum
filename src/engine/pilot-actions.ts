// The writeFindings action of a pilot (docs/design/recipes/recipes.md): the trial's findings are
// committed to the Brewery's branch `foedrum/pilot/<n>`, n the Brewery issue, pushed and linked in a
// comment on that issue, each a ledger effect found by its key (I4). Where the shell gives no clone
// of the Brewery the comment holds the findings itself. Nothing is written to a target repository.

import { findingsOf, PILOT_FINDINGS, type PilotFinding } from '../schemas/pilot-findings.ts';
import type { AttemptRef } from './attempt-key.ts';
import { type IssueMarks, markedComment } from './claim-effects.ts';
import { breweryIssueOf } from './claim-order-of.ts';
import { longestComment } from './comment-revisions.ts';
import type { DriverActions } from './driver.ts';
import { attemptRecipeOf, batchOf, type State } from './fold.ts';
import { succeededOutput } from './merge-brief-post.ts';
import { withoutSecrets } from './out-doc-text.ts';
import { plainWithin } from './plain-within.ts';
import { brewedOf, counted, tokens as tokensText } from './receipt.ts';
import type { StepBrewers } from './recipe-files.ts';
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
  (brewers: Pick<StepBrewers, 'find'>): PilotActionsOptions['isTrial'] =>
  (state, ref, stepId) => {
    const recipe = attemptRecipeOf(state, ref);
    if (recipe === undefined) {
      throw new Error(`the batch ${ref.batchId} has no recipe to find the pilot's trial in`);
    }
    return brewers.find(recipe, stepId)?.brewer.output.schema === PILOT_FINDINGS;
  };

/** What the action writes, as the batch recorded it. */
interface Pilot {
  /** The Brewery issue the findings are commented on, and the number the branch is named after. */
  issue: number;
  findings: readonly PilotFinding[];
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

const fileText = ({ issue, findings }: Pilot): string =>
  `# Findings of pilot ${issue}\n\n${sections(findings, Number.POSITIVE_INFINITY)}\n`;

const commentText = (pilot: Pilot, brewery: string, commit: string | undefined): string => {
  const { issue, findings, rounds, tokens } = pilot;
  const took = tokens === undefined ? 'no tokens recorded' : tokensText(tokens);
  const head = `# Pilot findings\n\n${counted(rounds, 'round')}, ${took}.`;
  if (commit === undefined) {
    // The findings share `longestComment`; the rest fits in what GitHub takes beyond it.
    const each = Math.floor(longestComment / findings.length);
    return `${head} The findings are not committed: the shell gives no clone of the Brewery.\n\n${sections(findings, each)}`;
  }
  const path = pathOf(issue);
  return `${head}\n\nThe findings are in [\`${path}\`](https://github.com/${brewery}/blob/${commit}/${path}).`;
};

/** What the findings of `ref`'s batch are; throws when there are none to write. */
const pilotOf = (state: State, ref: AttemptRef, isTrial: PilotActionsOptions['isTrial']): Pilot => {
  const batch = batchOf(state, ref.batchId);
  const issue = breweryIssueOf(state, batch);
  if (issue === undefined) throw new Error(`the batch ${ref.batchId} has no Brewery issue`);
  const trial = [...batch.steps].find(([stepId]) => isTrial(state, ref, stepId));
  const findings = trial && findingsOf(succeededOutput(batch, trial[0])?.output);
  if (trial === undefined || findings === undefined) {
    throw new Error("the pilot's trial left no findings to read");
  }
  return { issue, findings, rounds: trial[1].attempts.size, tokens: brewedOf(batch)?.tokens };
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
        text: async () => fileText(pilot),
        comment: (key, commit) => markedComment(commentText(pilot, brewery, commit), key),
      };
    },
  });
};
