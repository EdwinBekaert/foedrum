// `foedrum group`, `file`, `label` and `close`: the Brewery's writes on issues
// (docs/design/humans/commands.md). Each asks whether it may be given before it reaches GitHub, and
// keeps what it did in the ledger. A marker on what it writes finds that again when it stopped
// before the ledger had it, so a run again writes nothing twice.

import { givenName } from '../schemas/commands.ts';
import type { OrderRef, Surface } from '../schemas/events.ts';
import type { BatchEffectKey } from '../schemas/store.ts';
import type { z } from '../schemas/zod.ts';
import { effectMarker, type IssueMarks, markedComment } from './claim-effects.ts';
import { breweryOf, namesOf } from './claim-order-of.ts';
import { batchReached } from './claim-orders.ts';
import type { FoldingCommandLog } from './command-log.ts';
import type { IssueCommand } from './decide.ts';
import { effectKey, numberedEffects } from './effect-key.ts';
import { batchEnded, orderKey } from './fold.ts';
import { groupedLabel, same } from './issue-claims.ts';
import { issueKey, OnIssue, OpenedTicket, openedTickets } from './issue-ledger.ts';
import type { LaneLabelHost } from './lane-labels.ts';
import type { MutantsIssueHost } from './mutants-cap.ts';
import { withoutSecretLines } from './out-doc-text.ts';
import { MAX_BODY } from './pull-request.ts';
import { recipeLabels } from './recipe-labels.ts';
import { mayHold, mayName, type Visibility } from './sibling-pull-requests.ts';
import { talkKey } from './talk-comment.ts';
import { sameRepo } from './task-tree.ts';

/** What the commands read and write of a repository's issues. */
export type Desk = IssueMarks &
  Pick<LaneLabelHost, 'createLabel'> &
  Pick<MutantsIssueHost, 'issueBody'> & {
    /** Who can read `repo`. */
    visibility: (repo: string) => Promise<Visibility>;
  };

/** A repository a command names. */
export interface Place {
  /** `owner/name`. */
  host: string;
  /** As an order names it: none for the Brewery's own. */
  repo?: string;
  /** Its alias; none for the Brewery's own. */
  alias?: string;
  /** The labels its intake orders an issue by. */
  intake: readonly string[];
}

export interface IssueContext {
  log: FoldingCommandLog;
  /** Reaches GitHub, so it is called only once a command may be given. */
  desk: () => Promise<Desk>;
  isPullRequest: (repo: string, issue: number) => Promise<boolean>;
  now: () => Date;
  by: string;
  via: Surface;
  /** Why, in the Barkeeper's words, which is posted; a person gives none. */
  reason: string | undefined;
  /** Every repository of the Brewery and its own, `owner/name`. */
  repositories: readonly string[];
}

export type IssueOutcome = { said: string } | { refused: string };

const LEFT_OUT = '[left out: a line that looks like a secret]';

/**
 * `text` as it is posted: without its lines that look like a secret, and with no marker Foedrum
 * would later take for its own.
 */
const posted = (text: string): string =>
  withoutSecretLines(text, LEFT_OUT, () => true).replaceAll(
    '<!-- foedrum:',
    '<!-- foedrum-quoted:',
  );

const named = (place: Place, issue: number): string => givenName({ ...place, issue });

export const orderIn = ({ repo }: { repo?: string | undefined }, issue: number): OrderRef => ({
  issue,
  ...(repo === undefined ? {} : { repo }),
});

/** The issue by each name an order of it may have. */
const names = (place: Place, issue: number): OrderRef[] => {
  const order = orderIn(place, issue);
  return namesOf(order, breweryOf(order, place.host).brewery);
};

const list = (words: readonly string[]): string => words.join(', ');

/** Why, as it is posted; none for a person, who gives no reason. */
const because = ({ reason }: IssueContext, did: string): string[] =>
  reason === undefined ? [] : [`${did} because: ${posted(reason)}`];

/** Why `command` may not be given now; a want of a right is recorded. */
export const barred = (
  context: Pick<IssueContext, 'log' | 'now'>,
  command: IssueCommand,
): string | undefined => {
  const at = context.now();
  const preview = context.log.preview(command, at);
  if (preview.kind === 'accepted') return undefined;
  context.log.issue(command, at);
  return preview.reason;
};

/** Keeps what `command` did in the ledger, and says `said`. */
export const kept = (
  context: Pick<IssueContext, 'log' | 'now'>,
  command: IssueCommand,
  effect: NonNullable<IssueCommand['effect']>,
  said: string,
): IssueOutcome => {
  const decision = context.log.issue({ ...command, effect }, context.now());
  return decision.kind === 'refused' ? { refused: decision.reason } : { said };
};

/**
 * The key of the next run of the command `base` names, after those the ledger holds, and what the
 * latest of them did: a run again must not repeat it while that still stands.
 */
const nextKey = <T>(
  { log }: IssueContext,
  base: BatchEffectKey,
  did: z.ZodType<T>,
): { key: BatchEffectKey; last: T | undefined } => {
  const keyOf = (n: number) => ({ ...base, effect: `${base.effect}.${n}` });
  const before = numberedEffects(log.state(), keyOf, did, 'a command on an issue');
  return { key: keyOf(before.length + 1), last: before.at(-1) };
};

const isOpen = async (desk: Desk, place: Place, { issue }: OrderRef): Promise<boolean> =>
  (await desk.issueState(place.host, issue)) === 'open';

const isGrouped = async (desk: Desk, place: Place, issue: number): Promise<boolean> =>
  (await desk.labels(place.host, issue)).some((label) => same(label, groupedLabel));

const markerOf = (key: BatchEffectKey): string => effectMarker(effectKey.encode(key));

/** The state of the issue, or why it is none a command may work with. */
export const issueThere = async (
  context: Pick<IssueContext, 'isPullRequest'>,
  desk: Pick<Desk, 'issueState'>,
  place: Place,
  issue: number,
): Promise<{ state: 'open' | 'closed' } | { refused: string }> => {
  const state = await desk.issueState(place.host, issue);
  if (state === 'gone') return { refused: `${named(place, issue)} was deleted` };
  if (await context.isPullRequest(place.host, issue)) {
    return { refused: `${named(place, issue)} is a pull request, not an issue` };
  }
  return { state };
};

/** Opens the issue `key` names once, or finds the one a run before opened. */
const openOnce = async (
  desk: Desk,
  place: Place,
  key: BatchEffectKey,
  title: string,
  body: () => Promise<string | { refused: string }>,
): Promise<number | { refused: string }> => {
  const found = await desk.findIssue(place.host, markerOf(key));
  if (found !== undefined) return found;
  const text = await body();
  if (typeof text !== 'string') return text;
  const whole = `${text}\n\n${markerOf(key)}`;
  if (whole.length > MAX_BODY) {
    return {
      refused: `the issue would be ${whole.length} characters, too long for GitHub, which takes ${MAX_BODY}; nothing is cut`,
    };
  }
  return desk.openIssue(place.host, posted(title), whole, []);
};

/** Why the original `issue` cannot go into a ticket, or its part of the ticket's body. */
const originalPart = async (
  context: IssueContext,
  desk: Desk,
  place: Place,
  issue: number,
): Promise<string | { refused: string }> => {
  const found = await issueThere(context, desk, place, issue);
  if ('refused' in found) return found;
  const name = named(place, issue);
  if (found.state === 'closed') return { refused: `${name} is closed` };
  if (await isGrouped(desk, place, issue)) {
    return { refused: `${name} is labelled ${groupedLabel}: another ticket holds it` };
  }
  const batch = names(place, issue)
    .map((each) => batchReached(context.log.state(), each))
    .find((each) => each !== undefined && !batchEnded(each));
  if (batch !== undefined) {
    return { refused: `${name} has the batch ${batch.id}, which has not ended: cancel it first` };
  }
  const title = posted(await desk.title(place.host, issue));
  const text = posted(await desk.issueBody(place.host, issue));
  return `## #${issue}: ${title}\n\n${text}`;
};

/** One new ticket from `originals`, issues of `place`, which are labelled and stay open. */
export const groupIssues = async (
  context: IssueContext,
  place: Place,
  title: string,
  originals: readonly number[],
): Promise<IssueOutcome> => {
  const { by, via } = context;
  const orders = originals.map((issue) => orderIn(place, issue));
  const command = { kind: 'group', orders, by, via } as const;
  const why = barred(context, command);
  if (why !== undefined) return { refused: why };
  const base = issueKey('group', place.host, originals, title);
  const { key, last } = nextKey(context, base, OpenedTicket);
  const all = list(originals.map((issue) => named(place, issue)));
  const desk = await context.desk();
  // A person frees an original by taking its label off, and it may be grouped again. A run of that
  // which stopped before its record left a ticket under this run's marker, which comes first.
  if (
    last !== undefined &&
    (await desk.findIssue(place.host, markerOf(key))) === undefined &&
    (await isOpen(desk, place, last.ticket))
  ) {
    const holds = openedTickets(context.log.state()).get(orderKey(last.ticket));
    const held = await Promise.all(originals.map((issue) => isGrouped(desk, place, issue)));
    if (held.every(Boolean) && originals.every((issue) => holds?.includes(issue))) {
      return { said: `${all} are in ${named(place, last.ticket.issue)} already` };
    }
  }
  const hidden = await unheld(context, desk, place.host, [title]);
  if (hidden !== undefined) return { refused: hidden };
  const number = await openOnce(desk, place, key, title, async () => {
    const parts: string[] = [];
    for (const issue of originals) {
      const part = await originalPart(context, desk, place, issue);
      if (typeof part !== 'string') return part;
      parts.push(part);
    }
    const head = `This issue takes over ${list(originals.map((issue) => `#${issue}`))}. Each stays open until the work here merged, and Foedrum closes it then.`;
    return [head, ...because(context, 'Grouped'), ...parts].join('\n\n');
  });
  if (typeof number !== 'number') return number;
  await desk.createLabel(place.host, groupedLabel);
  for (const issue of originals) await desk.addLabel(place.host, issue, groupedLabel);
  const ticket = orderIn(place, number);
  const effect = { key, result: { ticket, originals, ...breweryOf(ticket, place.host) } };
  return kept(context, { ...command, ticket }, effect, `${named(place, number)} takes over ${all}`);
};

/** The pull request `number` of `repo`, `owner/name`, whose review missed a problem. */
export interface Missed {
  repo: string;
  number: number;
}

/** Why an issue of `host` may not name the repository `repo`, if not all its readers may know it. */
const unnamed = async (
  desk: Pick<Desk, 'visibility'>,
  host: string,
  repo: string,
  instead: string,
): Promise<string | undefined> => {
  if (sameRepo(host, repo)) return undefined;
  const at = await desk.visibility(host);
  const named = await desk.visibility(repo);
  return mayName((each) => (each === host ? at : named), host, repo)
    ? undefined
    : `not everyone who reads ${host} can read ${repo}, as far as GitHub says, so an issue there does not name it: ${instead}`;
};

const ELSEWHERE = ', or file it in a repository whose readers can';

/**
 * Why an issue of `host` may not hold `typed` and the reason, by the repositories of the Brewery
 * they name.
 */
export const unheld = async (
  { repositories, reason = '' }: Pick<IssueContext, 'repositories' | 'reason'>,
  desk: Pick<Desk, 'visibility'>,
  host: string,
  typed: readonly string[],
  orElse = '',
): Promise<string | undefined> => {
  const text = [...typed, reason].join('\n');
  for (const repo of repositories) {
    // As if nobody could read it: what passes so does not name it, and needs no read of GitHub.
    if (mayHold(() => 'unknown', host, [repo], text)) continue;
    const why = await unnamed(desk, host, repo, `say it without the name${orElse}`);
    if (why !== undefined) return why;
  }
  return undefined;
};

/**
 * One new issue of `place`, with no label, so nothing orders it. `miss`: the pull request whose
 * review missed what the issue tells of.
 */
export const fileIssue = async (
  context: IssueContext,
  place: Place,
  title: string,
  text: string,
  miss?: Missed,
): Promise<IssueOutcome> => {
  const { by, via } = context;
  const command = { kind: 'file', by, via } as const;
  const why = barred(context, command);
  if (why !== undefined) return { refused: why };
  const missed = miss && `${miss.repo}#${miss.number}`;
  // The same words about another pull request are another ticket.
  const about = missed === undefined ? [] : [missed];
  const base = issueKey('file', place.host, title, text, ...about);
  const { key, last } = nextKey(context, base, OpenedTicket);
  const desk = await context.desk();
  if (last !== undefined && (await isOpen(desk, place, last.ticket))) {
    return { said: `filed already as ${named(place, last.ticket.issue)}` };
  }
  const hidden =
    (miss && (await unnamed(desk, place.host, miss.repo, `leave --missed-in out${ELSEWHERE}`))) ??
    (await unheld(context, desk, place.host, [title, text], ELSEWHERE));
  if (hidden !== undefined) return { refused: hidden };
  const line = missed === undefined ? [] : [`Missed in ${missed}`];
  const number = await openOnce(desk, place, key, title, async () =>
    [posted(text), ...line, ...because(context, 'Filed')].join('\n\n'),
  );
  if (typeof number !== 'number') return number;
  const order = orderIn(place, number);
  const counts = missed && { miss: { ticket: `${place.host}#${number}`, missed } };
  const effect = {
    key,
    result: { ticket: order, originals: [], ...counts, ...breweryOf(order, place.host) },
  };
  return kept(context, { ...command, order }, effect, `filed ${named(place, number)}`);
};

/** Posts why once, under `key`'s marker; a person gives no reason to post. */
const postReason = async (
  context: IssueContext,
  desk: Desk,
  place: Place,
  issue: number,
  key: BatchEffectKey,
  did: string,
): Promise<void> => {
  const [text] = because(context, did);
  if (text === undefined) return;
  if ((await desk.findComment(place.host, issue, markerOf(key))) !== undefined) return;
  await desk.comment(place.host, issue, markedComment(text, effectKey.encode(key)));
};

/** Posts what a discussion says on its ticket, marked so that no brewer reads it as a person's. */
export const postTalkComment = (
  desk: Pick<IssueMarks, 'comment'>,
  repo: string,
  issue: number,
  text: string,
): ReturnType<IssueMarks['comment']> => desk.comment(repo, issue, markedComment(text, talkKey()));

/** Adds the labels `typed` to the issue and posts why; none that would order it. */
export const labelIssue = async (
  context: IssueContext,
  place: Place,
  issue: number,
  typed: readonly string[],
): Promise<IssueOutcome> => {
  const { by, via } = context;
  // GitHub trims the name of a label it makes, so the guard reads the name that arrives.
  const labels = typed.map((label) => label.trim());
  const order = orderIn(place, issue);
  const command = { kind: 'label', order, labels, by, via } as const;
  const why = barred(context, command);
  if (why !== undefined) return { refused: why };
  if (labels.some((label) => posted(label) !== label)) {
    return { refused: 'a label looks like a secret' };
  }
  const ordering = labels.filter(
    (label) => recipeLabels([label]).length > 0 || place.intake.some((each) => same(each, label)),
  );
  if (ordering.length > 0) {
    return {
      refused: `${list(ordering)} would order the issue: a recipe's label and an intake label are a person's to give`,
    };
  }
  const desk = await context.desk();
  const found = await issueThere(context, desk, place, issue);
  if ('refused' in found) return found;
  const name = named(place, issue);
  const base = issueKey('label', place.host, issue, labels.toSorted());
  const { key, last } = nextKey(context, base, OnIssue);
  // A reason posted under this run's marker is a run of it that stopped before its record.
  if (
    last !== undefined &&
    (await desk.findComment(place.host, issue, markerOf(key))) === undefined
  ) {
    const on = await desk.labels(place.host, issue);
    if (labels.every((label) => on.some((each) => same(each, label)))) {
      return { said: `${name} carries ${list(labels)} already` };
    }
  }
  const hidden = await unheld(context, desk, place.host, labels);
  if (hidden !== undefined) return { refused: hidden };
  await postReason(context, desk, place, issue, key, `Labelled ${list(labels)}`);
  for (const label of labels) await desk.addLabel(place.host, issue, label);
  const effect = { key, result: { order } };
  return kept(context, command, effect, `labelled ${name} ${list(labels)}`);
};

/** Posts why and closes the issue. */
export const closeIssue = async (
  context: IssueContext,
  place: Place,
  issue: number,
): Promise<IssueOutcome> => {
  const { by, via } = context;
  const order = orderIn(place, issue);
  const command = { kind: 'close', order, by, via } as const;
  const why = barred(context, command);
  if (why !== undefined) return { refused: why };
  const desk = await context.desk();
  const found = await issueThere(context, desk, place, issue);
  if ('refused' in found) return found;
  const name = named(place, issue);
  const { key } = nextKey(context, issueKey('close', place.host, issue), OnIssue);
  // Closed with this command's reason on it is a run of it that stopped before its record.
  if (
    found.state === 'closed' &&
    (await desk.findComment(place.host, issue, markerOf(key))) === undefined
  ) {
    return { refused: `${name} is closed already` };
  }
  const hidden = await unheld(context, desk, place.host, []);
  if (hidden !== undefined) return { refused: hidden };
  await postReason(context, desk, place, issue, key, 'Closed');
  await desk.setIssueState(place.host, issue, 'closed');
  return kept(context, command, { key, result: { order } }, `closed ${name}`);
};
