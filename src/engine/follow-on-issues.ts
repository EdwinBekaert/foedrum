// A follow-on issue on the target repository once a batch's pull requests merged: one for each
// acceptance item left built in part or missing, and one for each capability a brewer reported
// missing. Each opens through the ledger and is found by its key before it is applied, with no brew
// label (docs/design/recipes/follow-on-issues.md).

import { flatLine } from '../brewers/input-text.ts';
import { IssueNumber, type OrderRef, pullRequestOf } from '../schemas/events.ts';
import { type KeptFinding, lensFirst, OutDocSummary, placeOf } from '../schemas/out-doc.ts';
import type { BatchEffectKey } from '../schemas/store.ts';
import { z } from '../schemas/zod.ts';
import { effectMarker, type IssueMarks } from './claim-effects.ts';
import { breweryIssueOf } from './claim-order-of.ts';
import { code, longest } from './comment-text.ts';
import type { DriverEffects } from './driver.ts';
import { effectKey } from './effect-key.ts';
import { type Batch, orderOfBatch, type State, type Step } from './fold.ts';
import type { LaneLabelHost } from './lane-labels.ts';
import { lensRounds, roundFindings, withDispositions } from './lens-rounds.ts';
import {
  cutTitle,
  endShownIn,
  issueWriter,
  longestWhy,
  merged,
  NOT_ORDERED,
} from './pre-existing-issues.ts';
import { ranIn } from './ran-in.ts';
import { sameRepo } from './task-tree.ts';

/** The label of every follow-on issue: it names no recipe, so the intake does not order it. */
const FOLLOW_ON = 'foedrum:follow-on';

/** The most follow-ons for the unmet items of one step, and for the capabilities of one batch. */
const MOST_ITEMS_PER_STEP = 10;
const MOST_CAPABILITIES = 10;

/** The longest a step's summary is in an issue's body. */
const longestBuilt = 500;

/** Where the issues open: the issues and labels of a repository. */
export interface FollowOnHost
  extends Pick<IssueMarks, 'findIssue' | 'openIssue'>,
    Pick<LaneLabelHost, 'createLabel'> {
  /** The number of the milestone of the issue; none when it has none, or a person deleted it. */
  milestone(repo: string, issue: number, signal?: AbortSignal): Promise<number | undefined>;
}

/**
 * The milestone an issue opening in `repo` for a batch of `order` takes: that of the target issue
 * the order came from. A milestone's number belongs to its repository, so an issue elsewhere takes
 * none.
 */
export const milestoneFor = async (
  host: Pick<FollowOnHost, 'milestone'>,
  order: OrderRef,
  repo: string,
  signal: AbortSignal | undefined,
): Promise<number | undefined> =>
  order.repo !== undefined && sameRepo(order.repo, repo)
    ? host.milestone(order.repo, order.issue, signal)
    : undefined;

interface FollowOnIssueEffectsOptions {
  host: FollowOnHost;
  /** The Brewery repository, `owner/name`. */
  brewery: string;
}

/** What a batch left to do, and the attempt that said so. */
interface FollowOn {
  key: BatchEffectKey;
  /** The repository the attempt worked in, where the issue opens. */
  repo: string;
  stepId: string;
  attempt: number;
  /** The Taster's `why` of an unmet item, or the capability reported missing. */
  asked: string;
  file?: string | undefined;
  line?: number | undefined;
  /** How an item of the order was judged; none for a capability. */
  unmet?: KeptFinding['unmet'];
}

/** A follow-on the ledger has an issue for. */
export type FiledFollowOn = FollowOn & { number: number };

const judged = { part: 'built in part', missing: 'not built' } as const;

const kindOf = ({ unmet }: FollowOn): string =>
  unmet === undefined ? 'missing capability' : judged[unmet];

/** A follow-on as one line of a list, before it is filtered for where it is shown. */
export const followOnText = (found: FollowOn): string =>
  `${kindOf(found)} (${placeOf(found)}): ${found.asked}`;

/**
 * What makes two rounds' findings one item: its place, or with none its words, on one line and cut
 * shorter than a blocked round records them, so both kinds of round read the same.
 */
const itemOf = (finding: KeptFinding): string =>
  JSON.stringify([
    lensFirst(finding),
    finding.file === undefined ? flatLine(finding.why).slice(0, longest) : placeOf(finding),
  ]);

/**
 * The unmet items of `step`. The latest round says what still stands, less what a disposition
 * fixed or dismissed. An item of an earlier round that no later one raised stands only when it was
 * left as pre-existing: otherwise the later review found it done.
 */
const unmetItems = (batch: Batch, step: Step): FollowOn[] => {
  const stepId = step.id;
  const rounds = lensRounds(batch, stepId);
  const raised = rounds.map(({ ran }) => roundFindings(ran).map(itemOf));
  return rounds
    .flatMap(({ attempt, ran, dispositions }, nth) => {
      const repo = ranIn(step, ran)?.worktree.repo;
      if (repo === undefined) return [];
      const latest = nth === rounds.length - 1;
      return withDispositions(roundFindings(ran), dispositions).flatMap(
        ({ finding, disposition }, at): FollowOn[] => {
          const { unmet, why, file, line } = finding;
          if (unmet === undefined) return [];
          const left = disposition?.disposition;
          const stands = latest
            ? left !== 'fixed' && left !== 'dismissed'
            : left === 'pre-existing' &&
              !raised.slice(nth + 1).some((later) => later.includes(itemOf(finding)));
          if (!stands) return [];
          const key = { batchId: batch.id, effect: `follow-on.${stepId}.${attempt}.${at + 1}` };
          return [{ key, repo, stepId, attempt, asked: why, file, line, unmet }];
        },
      );
    })
    .slice(0, MOST_ITEMS_PER_STEP);
};

/** Each capability the batch's attempts reported missing, once per repository, as first reported. */
const capabilities = (batch: Batch): FollowOn[] => {
  const found = new Map<string, FollowOn>();
  for (const step of batch.steps.values()) {
    const stepId = step.id;
    for (const ran of step.attempts.values()) {
      const repo = ranIn(step, ran)?.worktree.repo;
      if (ran.phase !== 'finished' || repo === undefined) continue;
      const { attempt, missing = [] } = ran;
      for (const [at, { capability, file, line }] of missing.entries()) {
        const same = JSON.stringify([repo.toLowerCase(), capability]);
        if (found.has(same)) continue;
        const effect = `follow-on.${stepId}.${attempt}.missing.${at + 1}`;
        const key = { batchId: batch.id, effect };
        found.set(same, { key, repo, stepId, attempt, asked: capability, file, line });
      }
    }
  }
  return [...found.values()].slice(0, MOST_CAPABILITIES);
};

/** What `batch` leaves to file, merged or not. */
export const followOnsOf = (batch: Batch): FollowOn[] => [
  ...[...batch.steps.values()].flatMap((step) => unmetItems(batch, step)),
  ...capabilities(batch),
];

/** The follow-on issues the ledger has for `batchId`, in the order they are due. */
export const filedFollowOns = (state: State, batchId: string): FiledFollowOn[] => {
  const batch = state.batches.get(batchId);
  return (batch === undefined ? [] : followOnsOf(batch)).flatMap((found) => {
    const number = IssueNumber.safeParse(state.effects.get(effectKey.encode(found.key)));
    return number.success ? [{ ...found, number: number.data }] : [];
  });
};

/** A summary of an attempt that built: a Taster's out doc, which has findings, is none. */
const Built = OutDocSummary.extend({ findings: z.never().optional() });

/** Each step's latest summary of work in `repo`. */
const builtIn = (batch: Batch, repo: string): { stepId: string; summary: string }[] =>
  [...batch.steps.values()].flatMap((step) => {
    const summaries = [...step.attempts.values()].flatMap((ran) => {
      if (ran.phase !== 'finished' || ran.outcome.kind !== 'succeeded') return [];
      if (!sameRepo(ranIn(step, ran)?.worktree.repo ?? '', repo)) return [];
      const read = Built.safeParse(ran.outcome.output);
      return read.success ? [read.data.summary] : [];
    });
    const summary = summaries.at(-1);
    return summary === undefined ? [] : [{ stepId: step.id, summary }];
  });

/**
 * The issue of `found`: its title and its body. It names pull requests and work of its own
 * repository only, which its readers can see.
 */
const issueOf = (
  state: State,
  batch: Batch,
  urls: readonly string[],
  found: FollowOn,
  brewery: string,
) => {
  const { oneLine, told } = issueWriter(state, batch.id);
  const { repo, stepId, attempt, asked, unmet } = found;
  const subject = unmet === undefined ? `missing ${asked}` : asked;
  const title = cutTitle(`Follow-on: ${oneLine(subject, stepId)}`);
  const order = breweryIssueOf(state, batch);
  const of = order === undefined ? '' : ` of ${brewery}#${order}`;
  const here = urls
    .map(pullRequestOf)
    .filter((each) => sameRepo(each.repo, repo))
    .map((each) => `${each.repo}#${each.number}`);
  const merge =
    here.length === 0 ? 'whose pull requests merged' : `which merged as ${here.join(', ')}`;
  const built = builtIn(batch, repo).map(
    (each) => `- ${code(each.stepId)}: ${told(each.summary, each.stepId, longestBuilt)}`,
  );
  const said = unmet === undefined ? 'reported it' : 'judged it';
  const body = [
    '## Today',
    '',
    `Batch ${code(batch.id)}${of}, ${merge}.`,
    '',
    'What the batch built here:',
    '',
    ...(built.length === 0 ? ['- No step said what it built.'] : built),
    '',
    `Still missing, at ${told(placeOf(found), stepId, longest)}: ${kindOf(found)}, as ${code(stepId)} ${said} in its attempt ${attempt}.`,
    '',
    '## What to build',
    '',
    `- [ ] ${told(asked, stepId, longestWhy)}`,
    '',
    NOT_ORDERED,
  ].join('\n');
  return { title, body };
};

/**
 * The follow-on issues of a batch whose pull requests all merged, for the driver: the label made
 * first, then the issue, in the repository the work was in. One found by its key is not opened
 * again.
 */
export const followOnIssueEffects = (options: FollowOnIssueEffectsOptions): DriverEffects => {
  const { host, brewery } = options;
  // What each key `due` gave opens; the driver asks `due` before it applies a key.
  const issues = new Map<
    string,
    { repo: string; title: string; body: string; order: OrderRef; orderedAt: string | undefined }
  >();
  const issueFor = (key: string) => {
    const issue = issues.get(key);
    if (issue === undefined) throw new Error(`No follow-on issue ${key} is due`);
    return issue;
  };
  return {
    // A batch whose end its status comment showed, before this record too, opens none.
    due: (state, batchId) => {
      const batch = state.batches.get(batchId);
      if (batch?.lane.kind !== 'on_tap' || !merged(batch) || endShownIn(state, batchId)) return [];
      const { pullRequests } = batch.lane;
      const order = orderOfBatch(state, batch);
      return followOnsOf(batch).map((found) => {
        const { orderedAt } = batch;
        const text = issueOf(state, batch, pullRequests, found, brewery);
        const issue = { repo: found.repo, order, orderedAt, ...text };
        issues.set(effectKey.encode(found.key), issue);
        return found.key;
      });
    },
    target: {
      find: async (key, signal) => {
        const { repo, orderedAt } = issueFor(key);
        const found = await host.findIssue(repo, effectMarker(key), signal, orderedAt);
        return found === undefined ? undefined : { result: IssueNumber.parse(found) };
      },
      apply: async (key, signal) => {
        const { repo, title, body, order } = issueFor(key);
        const milestone = await milestoneFor(host, order, repo, signal);
        await host.createLabel(repo, FOLLOW_ON, signal);
        const marked = `${body}\n\n${effectMarker(key)}`;
        return IssueNumber.parse(
          await host.openIssue(repo, title, marked, [FOLLOW_ON], signal, milestone),
        );
      },
    },
  };
};
