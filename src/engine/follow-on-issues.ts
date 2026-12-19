// A follow-on issue on the target repository once a batch's pull requests merged: one for each
// acceptance item left built in part or missing, and one for each capability a brewer reported
// missing. Each opens through the ledger and is found by its key before it is applied, with no brew
// label (docs/design/recipes/follow-on-issues.md).

import { pullRequestOf } from '../schemas/events.ts';
import { type KeptFinding, lensFirst, placeOf, StoredFinding } from '../schemas/out-doc.ts';
import type { BatchEffectKey } from '../schemas/store.ts';
import { z } from '../schemas/zod.ts';
import { effectMarker, type IssueMarks } from './claim-effects.ts';
import { breweryIssueOf } from './claim-order-of.ts';
import { code, longest } from './comment-text.ts';
import type { DriverEffects } from './driver.ts';
import { effectKey } from './effect-key.ts';
import type { Batch, State } from './fold.ts';
import type { LaneLabelHost } from './lane-labels.ts';
import { type LensRound, lensRounds, roundFindings, withDispositions } from './lens-rounds.ts';
import { withoutSecrets } from './out-doc-text.ts';
import { plainWithin } from './plain-within.ts';
import { endShownIn, merged } from './pre-existing-issues.ts';
import { knownCommits } from './pull-request.ts';

/** The label of every follow-on issue: it names no recipe, so the intake does not order it. */
export const FOLLOW_ON = 'foedrum:follow-on';

/** The most follow-ons for the unmet items of one step, and for the capabilities of one batch. */
const MOST_ITEMS_PER_STEP = 10;
const MOST_CAPABILITIES = 10;

/** The longest the quoted text, and a step's summary, are in an issue's body. */
const longestAsked = 2_000;
const longestBuilt = 500;

/** Where the issues open: the issues and labels of a repository. */
export interface FollowOnHost
  extends Pick<IssueMarks, 'findIssue' | 'openIssue'>,
    Pick<LaneLabelHost, 'createLabel'> {}

export interface FollowOnIssueEffectsOptions {
  host: FollowOnHost;
  /** The Brewery repository, `owner/name`. */
  brewery: string;
}

/** What a batch left to do, and the attempt that said so. */
export interface FollowOn {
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
 * What makes two rounds' findings one item: its place, or with none its words, cut as a blocked
 * round records them.
 */
const itemOf = (finding: KeptFinding): string =>
  JSON.stringify([
    lensFirst(finding),
    finding.file === undefined
      ? finding.why.replace(/\s+/g, ' ').trim().slice(0, longest)
      : placeOf(finding),
  ]);

const Judged = z.looseObject({ findings: z.array(StoredFinding).catch([]) });

/** The findings of a round, whatever its verdict: only `unmet` says what to file. */
const findingsOf = ({ ran }: LensRound): readonly KeptFinding[] =>
  ran.outcome.kind === 'succeeded' ? Judged.parse(ran.outcome.output).findings : roundFindings(ran);

/**
 * The unmet items of `stepId`. The latest round says what still stands, less what a disposition
 * fixed or dismissed. An item of an earlier round that no later one raised stands only when it was
 * left as pre-existing: otherwise the later review found it done.
 */
const unmetItems = (batch: Batch, stepId: string): FollowOn[] => {
  const rounds = lensRounds(batch, stepId);
  const raised = rounds.map((round) => findingsOf(round).map(itemOf));
  return rounds
    .flatMap((round, nth) => {
      const { attempt, ran, dispositions } = round;
      const repo = ran.worktree?.repo;
      if (repo === undefined) return [];
      const latest = nth === rounds.length - 1;
      return withDispositions(findingsOf(round), dispositions).flatMap(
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
  for (const { id: stepId, attempts } of batch.steps.values()) {
    for (const ran of attempts.values()) {
      if (ran.phase !== 'finished' || ran.worktree === undefined) continue;
      const { attempt, worktree, missing = [] } = ran;
      const { repo } = worktree;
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
  ...[...batch.steps.keys()].flatMap((stepId) => unmetItems(batch, stepId)),
  ...capabilities(batch),
];

const IssueNumber = z.int().positive();

/** The follow-on issues the ledger has for `batchId`, in the order they are due. */
export const filedFollowOns = (state: State, batchId: string): FiledFollowOn[] => {
  const batch = state.batches.get(batchId);
  return (batch === undefined ? [] : followOnsOf(batch)).flatMap((found) => {
    const number = IssueNumber.safeParse(state.effects.get(effectKey.encode(found.key)));
    return number.success ? [{ ...found, number: number.data }] : [];
  });
};

/** A summary of an attempt that built: a Taster's out doc, which has findings, is none. */
const Built = z.looseObject({ summary: z.string(), findings: z.never().optional() });

/** Each step's latest summary of work in `repo`. */
const builtIn = (batch: Batch, repo: string): { stepId: string; summary: string }[] =>
  [...batch.steps.values()].flatMap(({ id: stepId, attempts }) => {
    const summaries = [...attempts.values()].flatMap((ran) => {
      if (ran.phase !== 'finished' || ran.outcome.kind !== 'succeeded') return [];
      if (ran.worktree?.repo !== repo) return [];
      const read = Built.safeParse(ran.outcome.output);
      return read.success ? [read.data.summary] : [];
    });
    const summary = summaries.at(-1);
    return summary === undefined ? [] : [{ stepId, summary }];
  });

/**
 * The issue of `found`: its title, plain text as GitHub shows a title, and its body, every model
 * text in both with what looks like a secret left out, and in the body escaped as the status
 * comment's. It names pull requests and work of its own repository only, which its readers can see.
 */
const issueOf = (
  state: State,
  batch: Batch,
  urls: readonly string[],
  found: FollowOn,
  brewery: string,
) => {
  const isCommit = knownCommits(state, batch.id);
  const told = (text: string, stepId: string, most: number): string =>
    plainWithin(withoutSecrets(text, stepId, isCommit), most);
  const { repo, stepId, attempt, asked, unmet } = found;
  const subject = unmet === undefined ? `missing ${asked}` : asked;
  const oneLine = withoutSecrets(subject, stepId, isCommit).replace(/\s+/g, ' ');
  // Cut between characters, never inside one.
  const title = [...`Follow-on: ${oneLine}`].slice(0, longest).join('');
  const order = breweryIssueOf(state, batch);
  const of = order === undefined ? '' : ` of ${brewery}#${order}`;
  const here = urls
    .map(pullRequestOf)
    .filter((each) => each.repo.toLowerCase() === repo.toLowerCase())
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
    `- [ ] ${told(asked, stepId, longestAsked)}`,
    '',
    'It has no recipe label, so the intake does not order it.',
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
  const issues = new Map<string, { repo: string; title: string; body: string }>();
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
      return followOnsOf(batch).map((found) => {
        const issue = { repo: found.repo, ...issueOf(state, batch, pullRequests, found, brewery) };
        issues.set(effectKey.encode(found.key), issue);
        return found.key;
      });
    },
    target: {
      find: async (key, signal) => {
        const found = await host.findIssue(issueFor(key).repo, effectMarker(key), signal);
        return found === undefined ? undefined : { result: IssueNumber.parse(found) };
      },
      apply: async (key, signal) => {
        const { repo, title, body } = issueFor(key);
        await host.createLabel(repo, FOLLOW_ON, signal);
        const marked = `${body}\n\n${effectMarker(key)}`;
        return IssueNumber.parse(await host.openIssue(repo, title, marked, [FOLLOW_ON], signal));
      },
    },
  };
};
