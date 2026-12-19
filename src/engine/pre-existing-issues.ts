// A pre-existing finding as a Brewery issue once its batch's pull requests merged: one issue per
// finding a Taster raised and the step its findings route went back to left as there before the
// change, or a Taster's approval marked so, each through the ledger and found by its key before it
// is applied, with the label that marks it and no recipe (docs/design/recipes/tasting.md).

import { pullRequestOf } from '../schemas/events.ts';
import { type Disposition, type KeptFinding, lensFirst, placeOf } from '../schemas/out-doc.ts';
import { StatusRevision } from '../schemas/status-comment.ts';
import type { BatchEffectKey } from '../schemas/store.ts';
import { effectMarker } from './claim-effects.ts';
import { breweryIssueOf } from './claim-order-of.ts';
import { code, longest } from './comment-text.ts';
import type { DriverEffects } from './driver.ts';
import { effectKey, numberedEffects } from './effect-key.ts';
import type { Batch, State } from './fold.ts';
import { markedFindings, roundFindings, withDispositions } from './lens-rounds.ts';
import { withoutSecrets } from './out-doc-text.ts';
import { plainWithin } from './plain-within.ts';
import { OpenedIssue, openedIssue } from './plan-applied.ts';
import { knownCommits } from './pull-request.ts';
import type { SubIssues } from './sub-issues.ts';

/** The label of every issue a pre-existing finding opens. */
export const PRE_EXISTING = 'foedrum:pre-existing';

/** The longest a Taster's or a brewer's words are in an issue's body. */
export const longestWhy = 2_000;

/** The last line of an issue's body that opens with no recipe label. */
export const NOT_ORDERED = 'It has no recipe label, so the intake does not order it.';

/** Where the issues open: the Brewery's issues, and its labels. */
export interface PreExistingHost extends Pick<SubIssues, 'findIssue' | 'openIssue'> {
  /** Creates the label `label` in `repo`; one there already counts as made. */
  createLabel(repo: string, label: string, signal?: AbortSignal): Promise<void>;
}

export interface PreExistingIssueEffectsOptions {
  host: PreExistingHost;
  /** The Brewery repository, `owner/name`. */
  brewery: string;
}

/** An issue the ledger has for a pre-existing finding of a batch, and the finding. */
export interface FiledIssue {
  number: number;
  stepId: string;
  finding: KeptFinding;
}

/** A pre-existing finding: the Taster's step and round, the finding, and what was said of it. */
interface PreExisting {
  key: BatchEffectKey;
  stepId: string;
  attempt: number;
  finding: KeptFinding;
  /** The disposition that left it as pre-existing; none when only the Taster's mark did. */
  left: Extract<Disposition, { disposition: 'pre-existing' }> | undefined;
  /** The step that left it as pre-existing. */
  by: string;
}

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
 * The findings of `batch` the step a findings route went back to left as pre-existing, each paired
 * with its disposition as the merge brief pairs them, and those a Taster's approval marked as there
 * before the change, which sent no round and which no disposition answered, but no unmet item,
 * keyed by its step, its round and its place among the round's findings: none until
 * every pull request of it merged. Every approving round's mark counts, a finding a later round
 * raised again once, from that round, and only as many as the merge brief lists (`markedFindings`).
 */
const preExistingOf = (batch: Batch): PreExisting[] => {
  if (!merged(batch)) return [];
  return [...batch.steps.keys()].flatMap((stepId) => {
    const { rounds, filed } = markedFindings(batch, stepId);
    return rounds.flatMap((round, nth) => {
      const { attempt, ran, dispositions, by = stepId } = round;
      return withDispositions(roundFindings(ran), dispositions).flatMap(
        ({ finding, disposition }, at): PreExisting[] => {
          // An unmet item is a follow-on on the target repository, however it was left.
          if (finding.unmet !== undefined) return [];
          const left = disposition?.disposition === 'pre-existing' ? disposition : undefined;
          if (left === undefined && filed[nth]?.[at] !== true) return [];
          const key = { batchId: batch.id, effect: `pre-existing.${stepId}.${attempt}.${at + 1}` };
          return [{ key, stepId, attempt, finding, left, by }];
        },
      );
    });
  });
};

/** The issues the ledger has for the pre-existing findings of `batchId`, in the order they are due. */
export const filedIssues = (state: State, batchId: string): FiledIssue[] => {
  const batch = state.batches.get(batchId);
  return (batch === undefined ? [] : preExistingOf(batch)).flatMap(({ key, stepId, finding }) => {
    const opened = openedIssue(state, key);
    return opened === undefined ? [] : [{ number: opened.number, stepId, finding }];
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

/** `title` cut to what an issue's title holds: between characters, never inside one. */
export const cutTitle = (title: string): string => [...title].slice(0, longest).join('');

/** The issue of `found`: its title and its body. */
const issueOf = (state: State, batch: Batch, found: PreExisting) => {
  const { oneLine, told } = issueWriter(state, batch.id);
  const { stepId, attempt, finding, left, by } = found;
  const place = oneLine(placeOf(finding), stepId);
  const title = cutTitle(`Pre-existing: ${lensFirst(finding)}${finding.severity} in ${place}`);
  const where = told(placeOf(finding), stepId, longest);
  const order = breweryIssueOf(state, batch);
  const names = batch.lane.kind === 'on_tap' ? batch.lane.pullRequests : [];
  const pullRequests = names.map((url) => {
    const { repo, number } = pullRequestOf(url);
    return `${repo}#${number}`;
  });
  const body = [
    `A finding there before the change, from batch ${code(batch.id)}${order === undefined ? '' : ` of #${order}`}, which merged as ${pullRequests.join(', ')}.`,
    '',
    `- Found by ${code(stepId)} in its attempt ${attempt}: ${told(`${lensFirst(finding)}${finding.severity}`, stepId, longest)} in ${where}`,
    `- The Taster: ${told(finding.why, stepId, longestWhy)}`,
    left === undefined
      ? '- Marked by the Taster as there before the change, so it sent no round.'
      : `- Left as pre-existing: ${told(left.why, by, longestWhy)}`,
    '',
    NOT_ORDERED,
  ].join('\n');
  return { title, body };
};

/**
 * The issue of each pre-existing finding of a batch whose pull requests all merged, for the driver:
 * the label made first, then the issue, in the Brewery only. One found by its key is not opened
 * again.
 */
export const preExistingIssueEffects = (options: PreExistingIssueEffectsOptions): DriverEffects => {
  const { host, brewery } = options;
  // What each key `due` gave opens; the driver asks `due` before it applies a key.
  const issues = new Map<string, { title: string; body: string }>();
  return {
    // A batch whose end its status comment showed, before this record too, opens none.
    due: (state, batchId) => {
      const batch = state.batches.get(batchId);
      if (batch === undefined || endShownIn(state, batchId)) return [];
      return preExistingOf(batch).map((found) => {
        issues.set(effectKey.encode(found.key), issueOf(state, batch, found));
        return found.key;
      });
    },
    target: {
      find: async (key, signal) => {
        const found = await host.findIssue(effectMarker(key), signal);
        return found === undefined ? undefined : { result: OpenedIssue.parse(found) };
      },
      apply: async (key, signal) => {
        const issue = issues.get(key);
        if (issue === undefined) throw new Error(`No pre-existing finding's issue ${key} is due`);
        await host.createLabel(brewery, PRE_EXISTING, signal);
        const body = `${issue.body}\n\n${effectMarker(key)}`;
        return OpenedIssue.parse(await host.openIssue(issue.title, body, [PRE_EXISTING], signal));
      },
    },
  };
};
