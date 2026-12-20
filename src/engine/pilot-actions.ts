// The writeFindings action of a pilot (docs/design/recipes/recipes.md): the trial's findings are
// committed to the Brewery's branch `foedrum/pilot/<n>`, n the Brewery issue, pushed and linked in a
// comment on that issue, each a ledger effect found by its key (I4). Where the shell gives no clone
// of the Brewery the comment holds the findings itself. Nothing is written to a target repository.

import { messageOf } from '../platform/errors.ts';
import { findingsOf, type PilotFinding } from '../schemas/pilot-findings.ts';
import { CommitSha, PushResult } from '../schemas/store.ts';
import type { AttemptRef } from './attempt-key.ts';
import { commentId, effectMarker, type IssueMarks, markedComment } from './claim-effects.ts';
import { breweryIssueOf } from './claim-order-of.ts';
import type { Ending } from './decide.ts';
import type { DriverActions } from './driver.ts';
import { effectKey } from './effect-key.ts';
import type { EffectTarget } from './effects.ts';
import { batchOf, latestAttempt, type State } from './fold.ts';
import type { LearningDestination } from './learning-pull-requests.ts';
import { withoutSecrets } from './out-doc-text.ts';
import { plainWithin } from './plain-within.ts';
import { brewedOf, counted, tokens as tokensText } from './receipt.ts';
import { pushStopped, scannedPush } from './stocktake-actions.ts';

export interface PilotActionsOptions {
  /** The Brewery's clone; without it the findings are not committed. */
  clone: Pick<LearningDestination, 'worktree' | 'push' | 'base'> | undefined;
  marks: Pick<IssueMarks, 'findComment' | 'comment'>;
  /** The Brewery repository, `owner/name`: where the findings are commented. */
  brewery: string;
  /** Whether step `stepId` of the recipe of attempt `ref` is the pilot's trial. */
  isTrial: (state: State, ref: AttemptRef, stepId: string) => boolean;
}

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

/** The characters of findings a comment shows, so that the rest of it fits in what GitHub takes. */
const COMMENT_ROOM = 60_000;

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
    const each = Math.floor(COMMENT_ROOM / findings.length);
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
  const trial = [...batch.steps].find(([stepId]) => isTrial(state, ref, stepId))?.[1];
  const latest = trial === undefined ? undefined : latestAttempt(trial);
  const findings =
    latest?.phase === 'finished' && latest.outcome.kind === 'succeeded'
      ? findingsOf(latest.outcome.output)
      : undefined;
  if (trial === undefined || findings === undefined) {
    throw new Error("the pilot's trial left no findings to read");
  }
  return { issue, findings, rounds: trial.attempts.size, tokens: brewedOf(batch)?.tokens };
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
        const { worktree } = effect.clone;
        return {
          // Nothing of a commit is found: its worktree holds it, and the push finds the branch.
          find: async () => undefined,
          apply: async (_key, signal) => {
            const path = await worktree.open(branch, signal);
            const file = { path: pathOf(pilot.issue), text: fileText(pilot) };
            await worktree.write(path, [file], signal);
            return worktree.commit(path, `Add the findings of pilot ${pilot.issue}`, signal);
          },
        };
      }
      case 'push': {
        const { push, base } = effect.clone;
        return scannedPush(push, branch, base, CommitSha.parse(effect.commit));
      }
      case 'comment': {
        const { commit } = effect;
        return {
          find: async (key, signal) => {
            const id = await marks.findComment(brewery, pilot.issue, effectMarker(key), signal);
            return id === undefined ? undefined : { result: commentId(id) };
          },
          apply: async (key, signal) => {
            const body = markedComment(commentText(pilot, brewery, commit), key);
            return commentId(await marks.comment(brewery, pilot.issue, body, signal));
          },
        };
      }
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
