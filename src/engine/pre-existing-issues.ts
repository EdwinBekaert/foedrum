// The findings a batch leaves as there before the change, those a Finer makes about tests, and the
// Brewery issue of each security one once the batch's pull requests merged: through the ledger,
// found by its key before it is applied, with the label that marks it and no recipe. The others are
// items of the target's leftovers issue (docs/design/recipes/follow-on-issues.md).

import { pullRequestOf } from '../schemas/events.ts';
import {
  dispositionsOf,
  type FiningChange,
  type KeptFinding,
  lensFirst,
  placeOf,
  testFindingsOf,
} from '../schemas/out-doc.ts';
import { StatusRevision } from '../schemas/status-comment.ts';
import type { BatchEffectKey } from '../schemas/store.ts';
import { effectMarker } from './claim-effects.ts';
import { breweryIssueOf } from './claim-order-of.ts';
import { code, longest } from './comment-text.ts';
import type { DriverEffects } from './driver.ts';
import { effectKey, numberedEffects } from './effect-key.ts';
import type { Batch, State } from './fold.ts';
import { ignoredIn } from './follow-on-issues.ts';
import { answeredFindings, markedFindings, settledLater } from './lens-rounds.ts';
import { withoutSecrets } from './out-doc-text.ts';
import { plainWithin } from './plain-within.ts';
import { OpenedIssue, openedIssue } from './plan-applied.ts';
import { knownCommits } from './pull-request.ts';
import type { Recipes } from './recipes.ts';
import { type StepLenses, securityFinding, stepLensesOf } from './security-findings.ts';
import { type Repositories, recipesFor } from './shelf.ts';
import { latestFirst } from './stuck-text.ts';
import type { SubIssues } from './sub-issues.ts';

/** The label of every issue a pre-existing finding opens. */
export const PRE_EXISTING = 'foedrum:pre-existing';

/** The longest a Taster's or a brewer's words are in an issue's body. */
export const longestWhy = 2_000;

/** The last line of an issue's body that opens with no recipe label. */
const NOT_ORDERED = 'It has no recipe label, so the intake does not order it.';

/** Where the issues open: the Brewery's issues, and its labels. */
export interface PreExistingHost extends Pick<SubIssues, 'findIssue' | 'openIssue'> {
  /** Creates the label `label` in `repo`; one there already counts as made. */
  createLabel(repo: string, label: string, signal?: AbortSignal): Promise<void>;
}

export interface PreExistingIssueEffectsOptions {
  host: PreExistingHost;
  /** The Brewery repository, `owner/name`. */
  brewery: string;
  /** The Brewery's recipes, which say what lenses the step of a finding runs. */
  recipes: Recipes;
  repositories?: Repositories | undefined;
}

/** An issue the ledger has for a security finding of a batch. */
export interface FiledIssue {
  number: number;
}

/**
 * Why a Taster's finding was left as pre-existing: the words of the disposition and the step that
 * wrote it, that only the Taster's mark left it, or that only an answer at its place that names no
 * step did, whose words may be about another finding and so are not kept.
 */
export type Left = { why: string; by: string } | 'marked' | 'unnamed';

/** What is filed: a Taster's finding and why it was left, or a Finer's test finding. */
type Found =
  { by: 'taster'; finding: KeptFinding; left: Left } | { by: 'finer'; finding: FiningChange };

/** A finding to file, with the step and attempt that raised it. */
export type PreExisting = Found & {
  key: BatchEffectKey;
  stepId: string;
  attempt: number;
  /** Whether it is a security finding, which only the Brewery gets. */
  security: boolean;
};

/** The ledger's key of the finding at `at` among those of attempt `attempt` of `stepId`. */
const keyOf = (batch: Batch, stepId: string, attempt: number, at: number): BatchEffectKey => ({
  batchId: batch.id,
  effect: `pre-existing.${stepId}.${attempt}.${at + 1}`,
});

/** The number and output of the latest attempt of `stepId` that succeeded; else undefined. */
export const latestSucceeded = (
  batch: Batch,
  stepId: string,
): { attempt: number; output: unknown } | undefined => {
  for (const attempt of latestFirst(batch, stepId)) {
    if (attempt.phase === 'finished' && attempt.outcome.kind === 'succeeded') {
      return { attempt: attempt.attempt, output: attempt.outcome.output };
    }
  }
  return undefined;
};

/** The test findings of the latest done attempt of `stepId`, when it is a Finer's step. */
const testFindingsIn = (batch: Batch, stepId: string): PreExisting[] => {
  const done = latestSucceeded(batch, stepId);
  if (done === undefined) return [];
  const { attempt, output } = done;
  return testFindingsOf(output).map((finding, at) => {
    const key = keyOf(batch, stepId, attempt, at);
    return { by: 'finer', key, stepId, attempt, finding, security: false };
  });
};

/** Whether every pull request of `batch` merged. */
export const merged = (batch: Batch): boolean => {
  const { lane } = batch;
  if (lane.kind !== 'on_tap' || lane.pullRequests.length === 0) return false;
  return lane.pullRequests.every((url) => batch.pullRequestEnds?.[url] === 'merged');
};

/**
 * Whether a revision of the status comment of `batchId` in the ledger showed its end:
 * one rendered after it ended, or before that record, which said nothing of it. Unlike
 * `endShown`, which a mark and its recovery clear, the ledger keeps it.
 */
export const endShownIn = (state: State, batchId: string): boolean =>
  numberedEffects(
    state,
    (n) => ({ batchId, effect: `status.${n}` }),
    StatusRevision,
    "a status comment's revision",
  ).some((revision) => revision.open !== true);

/**
 * Whether a `pre-existing` answer at the file of `finding` that names no step was written after the
 * round of attempt `attempt` of `stepId`. Among a group it is credited to one reviewer, yet may be
 * about a security finding of another. No place tells one about the change as a whole from another.
 */
const unnamedAnswer = (
  batch: Batch,
  path: NonNullable<Batch['path']>,
  stepId: string,
  attempt: number,
  finding: KeptFinding,
): boolean => {
  const at = path.findIndex((ref) => ref.stepId === stepId && ref.attempt === attempt);
  return (
    finding.file !== undefined &&
    path.slice(at + 1).some((ref) => {
      const ran = batch.steps.get(ref.stepId)?.attempts.get(ref.attempt);
      if (ran?.phase !== 'finished' || ran.outcome.kind !== 'succeeded') return false;
      return dispositionsOf(ran.outcome.output).some(
        (found) =>
          found.disposition === 'pre-existing' &&
          found.step === undefined &&
          placeOf(found) === placeOf(finding),
      );
    })
  );
};

/**
 * The findings of `batch` left as there before the change, but no unmet item and none a person
 * ignored (`ignoredIn`): by a disposition its
 * round holds (`lensRounds`), paired as the merge brief pairs them, or by a Taster's approval mark,
 * which sent no round and which no disposition answered. A security finding with neither is left by
 * an answer at its place that names no step too (`unnamedAnswer`), since only the Brewery reads it.
 * Each is keyed by its step, its round and its place among the round's findings. Every approving
 * round's mark counts, only as many as the merge brief lists (`markedFindings`), and a finding a
 * later round settled (`settledLater`) is left to that round. Each test finding of a Finer's step
 * comes too, keyed by its step, its attempt and its place among them.
 */
export const preExistingOf = (batch: Batch, lensesOf: StepLenses): PreExisting[] => {
  const path = batch.path ?? [];
  return [...batch.steps.keys()].flatMap((stepId) => {
    const { rounds, filed } = markedFindings(batch, stepId);
    const ignored = ignoredIn(batch, stepId, rounds);
    const tasted = rounds.flatMap((round, nth) => {
      const { attempt, by: leftBy = stepId } = round;
      return answeredFindings(round).flatMap(({ finding, disposition }, at): PreExisting[] => {
        // An unmet item is listed as still missing, however it was left.
        if (finding.unmet !== undefined || ignored(nth, finding)) return [];
        if (settledLater(rounds, nth, finding, filed)) return [];
        const disposed = disposition?.disposition === 'pre-existing' ? disposition : undefined;
        const security = securityFinding(finding, lensesOf(stepId, attempt));
        const marked = filed[nth]?.[at] === true ? 'marked' : undefined;
        const left: Left | undefined =
          disposed !== undefined
            ? { why: disposed.why, by: leftBy }
            : (marked ??
              (security &&
              disposition === undefined &&
              unnamedAnswer(batch, path, stepId, attempt, finding)
                ? 'unnamed'
                : undefined));
        if (left === undefined) return [];
        const key = keyOf(batch, stepId, attempt, at);
        return [{ by: 'taster', key, stepId, attempt, finding, left, security }];
      });
    });
    return [...tasted, ...testFindingsIn(batch, stepId)];
  });
};

/** The issues the ledger has for the security findings of `batchId`, in the order they are due. */
export const filedIssues = (state: State, batchId: string): FiledIssue[] => {
  const batch = state.batches.get(batchId);
  if (batch === undefined) return [];
  // Only the keys are read, so every step counts as a security one, which leaves no key out: the
  // ledger holds an issue or none.
  return preExistingOf(batch, () => ['any/security']).flatMap((found) => {
    const opened = openedIssue(state, found.key);
    return opened === undefined ? [] : [{ number: opened.number }];
  });
};

/**
 * How an issue of `batchId` writes a model's text, with what looks like a secret left out:
 * `oneLine` for its title, plain text as GitHub shows a title, and `told` for its body, escaped as
 * the status comment's.
 */
export const issueWriter = (state: State, batchId: string) => {
  const isCommit = knownCommits(state, batchId);
  const shown = (text: string, stepId: string): string => withoutSecrets(text, stepId, isCommit);
  return {
    oneLine: (text: string, stepId: string): string => shown(text, stepId).replace(/\s+/g, ' '),
    told: (text: string, stepId: string, most: number): string =>
      plainWithin(shown(text, stepId), most),
  };
};

/** The line that says why a Taster's finding was left, in a Brewery issue and a leftovers issue. */
export const leftText = (left: Left, told: ReturnType<typeof issueWriter>['told']): string => {
  if (left === 'marked') {
    return 'Marked by the Taster as there before the change, so it sent no round.';
  }
  return left === 'unnamed'
    ? 'Left as pre-existing by an answer that names no step. Its words may be about another finding, so they are not repeated.'
    : `Left as pre-existing: ${told(left.why, left.by, longestWhy)}`;
};

/** `title` cut to what an issue's title holds: between characters, never inside one. */
const cutTitle = (title: string): string => [...title].slice(0, longest).join('');

/** A Taster's finding: the only kind a Brewery issue is for, as a test finding is no security one. */
type Tasted = Extract<PreExisting, { by: 'taster' }>;

/** The issue of `found`: its title and its body. */
const issueOf = (state: State, batch: Batch, found: Tasted) => {
  const { oneLine, told } = issueWriter(state, batch.id);
  const { stepId, attempt, finding, left } = found;
  const place = oneLine(placeOf(finding), stepId);
  const kind = `${lensFirst(finding)}${finding.severity}`;
  const title = cutTitle(`Pre-existing: ${kind} in ${place}`);
  const where = told(placeOf(finding), stepId, longest);
  const why = told(finding.why, stepId, longestWhy);
  const order = breweryIssueOf(state, batch);
  const names = batch.lane.kind === 'on_tap' ? batch.lane.pullRequests : [];
  const pullRequests = names.map((url) => {
    const { repo, number } = pullRequestOf(url);
    return `${repo}#${number}`;
  });
  const body = [
    `A finding there before the change, from batch ${code(batch.id)}${order === undefined ? '' : ` of #${order}`}, which merged as ${pullRequests.join(', ')}.`,
    '',
    `- Found by ${code(stepId)} in its attempt ${attempt}: ${told(kind, stepId, longest)} in ${where}`,
    `- The Taster: ${why}`,
    `- ${leftText(left, told)}`,
    '',
    NOT_ORDERED,
  ].join('\n');
  return { title, body };
};

/**
 * The issue of each pre-existing security finding of a batch whose pull requests all merged, for
 * the driver: the label made first, then the issue, in the Brewery only. One found by its key is
 * not opened again.
 */
export const preExistingIssueEffects = (options: PreExistingIssueEffectsOptions): DriverEffects => {
  const { host, brewery, recipes } = options;
  // What each key `due` gave opens; the driver asks `due` before it applies a key.
  const issues = new Map<string, { title: string; body: string; orderedAt: string | undefined }>();
  const issueFor = (key: string) => {
    const issue = issues.get(key);
    if (issue === undefined) throw new Error(`No pre-existing finding's issue ${key} is due`);
    return issue;
  };
  return {
    // A batch whose end its status comment showed, before this record too, opens none.
    due: (state, batchId) => {
      const batch = state.batches.get(batchId);
      if (batch === undefined || !merged(batch) || endShownIn(state, batchId)) return [];
      const bound = recipesFor(recipes, state, batchId, options.repositories);
      return preExistingOf(batch, stepLensesOf(batch, bound))
        .filter((found): found is Tasted => found.by === 'taster' && found.security)
        .map((found) => {
          const { orderedAt } = batch;
          issues.set(effectKey.encode(found.key), { orderedAt, ...issueOf(state, batch, found) });
          return found.key;
        });
    },
    target: {
      find: async (key, signal) => {
        const { orderedAt } = issueFor(key);
        const found = await host.findIssue(effectMarker(key), signal, orderedAt);
        return found === undefined ? undefined : { result: OpenedIssue.parse(found) };
      },
      apply: async (key, signal) => {
        const issue = issueFor(key);
        await host.createLabel(brewery, PRE_EXISTING, signal);
        const body = `${issue.body}\n\n${effectMarker(key)}`;
        return OpenedIssue.parse(await host.openIssue(issue.title, body, [PRE_EXISTING], signal));
      },
    },
  };
};
