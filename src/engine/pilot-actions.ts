// The writeFindings action of a pilot (docs/design/recipes/recipes.md): the trial's findings are
// committed to the Brewery's branch `foedrum/pilot/<n>`, n the Brewery issue, pushed and linked in a
// comment on that issue, each a ledger effect found by its key (I4). Where the shell gives no clone
// of the Brewery the comment holds the findings itself. Nothing is written to a target repository.

import { messageOf } from '../platform/errors.ts';
import { findingsOf, PILOT_FINDINGS, type PilotFinding } from '../schemas/pilot-findings.ts';
import { CommitSha, PushResult } from '../schemas/store.ts';
import type { AttemptRef } from './attempt-key.ts';
import { type IssueMarks, markedComment } from './claim-effects.ts';
import { breweryIssueOf } from './claim-order-of.ts';
import { longestComment } from './comment-revisions.ts';
import type { Ending } from './decide.ts';
import type { DriverActions } from './driver.ts';
import { effectKey } from './effect-key.ts';
import type { EffectTarget } from './effects.ts';
import { attemptRecipeOf, batchOf, type State } from './fold.ts';
import type { LearningDestination } from './learning-pull-requests.ts';
import { succeededOutput } from './merge-brief-post.ts';
import { withoutSecrets } from './out-doc-text.ts';
import { plainWithin } from './plain-within.ts';
import { brewedOf, counted, tokens as tokensText } from './receipt.ts';
import type { StepBrewers } from './recipe-files.ts';
import { fileCommit, keyedComment, pushStopped, scannedPush } from './stocktake-actions.ts';

export interface PilotActionsOptions {
  /** The Brewery's clone; without it the findings are not committed. */
  clone: Pick<LearningDestination, 'worktree' | 'push' | 'base'> | undefined;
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

type Clone = NonNullable<PilotActionsOptions['clone']>;
type Stage = 'commit' | 'push' | 'comment';
type Effect = { pilot: Pilot } & (
  | { stage: 'comment'; commit: string | undefined }
  | { stage: 'commit'; clone: Clone }
  | { stage: 'push'; clone: Clone; commit: string }
);

/** The effects of this action are named `pilot.<stage>`, which routes them to it. */
export const PILOT_EFFECT = /^pilot\./;

const branchOf = (issue: number): string => `foedrum/pilot/${issue}`;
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

const keyOf = (ref: AttemptRef, stage: Stage) => ({ ...ref, effect: `pilot.${stage}` });

/** The writeFindings action's effects and ending, for the driver. */
export const pilotActions = (options: PilotActionsOptions): DriverActions => {
  const { clone, marks, brewery, isTrial } = options;

  const read = (state: State, ref: AttemptRef): { pilot: Pilot } | { reason: string } => {
    try {
      return { pilot: pilotOf(state, ref, isTrial) };
    } catch (error) {
      return { reason: messageOf(error) };
    }
  };

  // The effect behind each key `due` gave; the driver asks `due` before it applies a key.
  const effects = new Map<string, Effect>();
  const effectOf = (key: string): Effect => {
    const effect = effects.get(key);
    if (effect === undefined) throw new Error(`No pilot effect ${key} is due`);
    return effect;
  };

  const targetOf = (effect: Effect): EffectTarget => {
    const { pilot } = effect;
    const branch = branchOf(pilot.issue);
    switch (effect.stage) {
      case 'commit': {
        const file = { path: pathOf(pilot.issue), text: fileText(pilot) };
        const message = `Add the findings of pilot ${pilot.issue}`;
        return fileCommit(effect.clone.worktree, branch, message, async () => file);
      }
      case 'push': {
        const { push, base } = effect.clone;
        return scannedPush(push, branch, base, CommitSha.parse(effect.commit));
      }
      case 'comment':
        return keyedComment(marks, brewery, pilot.issue, (key) =>
          markedComment(commentText(pilot, brewery, effect.commit), key),
        );
    }
  };

  const recorded = (state: State, ref: AttemptRef, stage: Stage): unknown =>
    state.effects.get(effectKey.encode(keyOf(ref, stage)));

  return {
    due: (state, ref) => {
      const said = read(state, ref);
      if ('reason' in said) return [];
      const { pilot } = said;
      const due = (stage: Stage, effect: Effect) => {
        const key = keyOf(ref, stage);
        effects.set(effectKey.encode(key), effect);
        return key;
      };
      const comment = (commit: string | undefined) =>
        due('comment', { stage: 'comment', pilot, commit });
      if (clone === undefined) return [comment(undefined)];
      const commitKey = due('commit', { stage: 'commit', pilot, clone });
      const commit = CommitSha.safeParse(recorded(state, ref, 'commit'));
      if (!commit.success) return [commitKey];
      const pushKey = due('push', { stage: 'push', pilot, clone, commit: commit.data });
      const answer = PushResult.safeParse(recorded(state, ref, 'push'));
      // The comment follows a push that went: a refused or rejected one ends the action instead.
      const went = answer.success && pushStopped(branchOf(pilot.issue), answer.data) === undefined;
      return went ? [commitKey, pushKey, comment(commit.data)] : [commitKey, pushKey];
    },
    target: {
      find: async (key, signal) => targetOf(effectOf(key)).find(key, signal),
      apply: async (key, signal) => targetOf(effectOf(key)).apply(key, signal),
    },
    ending: (state, ref): Ending => {
      const said = read(state, ref);
      if ('reason' in said) return { kind: 'failed', retryable: false, reason: said.reason };
      const { issue } = said.pilot;
      const answer = PushResult.safeParse(recorded(state, ref, 'push'));
      return (
        pushStopped(branchOf(issue), answer.data) ?? {
          kind: 'succeeded',
          output: clone === undefined ? {} : { findingsPath: pathOf(issue) },
        }
      );
    },
  };
};
