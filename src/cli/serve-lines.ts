// The lasting lines `foedrum serve` prints for what a person must know: what a batch did
// between two ticks, the cleanup of a batch and a read of GitHub that failed, in a person's words.

import { attemptKey } from '../engine/attempt-key.ts';
import { calledAs, latestBatch, orderName, orderSaid } from '../engine/claim-orders.ts';
import type { DriverNotice } from '../engine/driver.ts';
import { effectKey } from '../engine/effect-key.ts';
import { type Batch, fold, foldedBatch, type State } from '../engine/fold.ts';
import type { IntakeNotice } from '../engine/intake.ts';
import { MilestoneClose, OnIssue, OpenedTicket, TicketChange } from '../engine/issue-ledger.ts';
import { atGate } from '../engine/plan-applied.ts';
import { claimedPullRequestOf } from '../engine/pull-request-claims.ts';
import { counted, testRunsOf, timeOf } from '../engine/receipt.ts';
import { reviewedAt } from '../engine/scope-review.ts';
import { issueNumbers } from '../engine/status-comment.ts';
import { notedSurvivors } from '../engine/survivors.ts';
import { Rewrite } from '../engine/talk-rewrites.ts';
import { decider, typedByBarkeeper } from '../engine/typed-by.ts';
import { messageOf } from '../platform/errors.ts';
import {
  type Event,
  type OrderRef,
  pullRequestOf,
  type StuckReason,
  type Surface,
} from '../schemas/events.ts';
import type { StepOutcome } from '../schemas/step-outcome.ts';
import { openTaskTreeReason } from '../workspace/attempt-worktrees.ts';
import { number } from './brewer-report.ts';
import { numberedFindings } from './finding-lines.ts';
import { elapsed, runningAttempts } from './live-line.ts';
import type { ServeSetup } from './serve-config.ts';
import { byName, cutOneLine, markNewKind, stuckOn, stuckOneLine } from './status.ts';

/**
 * A line about one batch, what leads it kept apart from what it says: the screen says the lead
 * once for the lines of a batch that follow each other (docs/design/humans/commands.md).
 */
interface BatchLine {
  batch: Batch;
  lead: string;
  text: string;
}

/** A line of serve's history: about one batch, or a plain one about none. */
export type ServeLine = BatchLine | string;

/** The whole of `line`, its lead included. */
export const lineText = (line: ServeLine): string =>
  typeof line === 'string' ? line : `${line.lead}${line.text}`;

/**
 * What leads a line about a batch: its name, then its recipe (`-` before one is chosen), each
 * padded to the widest of `state`'s batches and followed by two spaces, so the text after them
 * starts in one place on the lines of one tick.
 */
const leadingCells = (state: State, batch: Batch): string => {
  const batches = [...state.batches.values()];
  const named = (each: Batch): string => orderName(state, each);
  const recipeOf = (each: Batch): string => each.recipe?.name ?? '-';
  const wide = (said: (each: Batch) => string): number =>
    Math.max(...batches.map((each) => said(each).length));
  return `${named(batch).padEnd(wide(named))}  ${recipeOf(batch).padEnd(wide(recipeOf))}  `;
};

/** The line that says `text` of `batch`, led as the batches of `state` are. */
export const batchLine = (state: State, batch: Batch, text: string): BatchLine => ({
  batch,
  lead: leadingCells(state, batch),
  text,
});

/** The attempts of `batch`, each named `<step> #<n>`; none for a batch the other tick did not know. */
const attemptNames = (batch: Batch | undefined): Set<string> =>
  new Set(
    [...(batch?.steps.values() ?? [])].flatMap(({ id, attempts }) =>
      [...attempts.keys()].map((attempt) => `${id} #${attempt}`),
    ),
  );

/** The pull requests of `batch` while it is on tap; none in another lane, or for a batch not known. */
const onTap = (batch: Batch | undefined): readonly string[] =>
  batch?.lane.kind === 'on_tap' ? batch.lane.pullRequests : [];

/** How a step's attempt ended, in words: a new outcome kind is a compile error until it has them. */
const OUTCOME_WORDS: Record<StepOutcome['kind'], string> = {
  succeeded: 'succeeded',
  failed: 'failed',
  needs_input: 'needs input',
  cancelled: 'cancelled',
};

/** What is said of the attempts of `batch` that ended since `before`, in the order of its steps. */
const endedTexts = (batch: Batch, before: Batch | undefined): string[] =>
  [...batch.steps.values()].flatMap(({ id, attempts }) =>
    [...attempts.values()].flatMap((attempt) => {
      if (attempt.phase !== 'finished') return [];
      if (before?.steps.get(id)?.attempts.get(attempt.attempt)?.phase === 'finished') return [];
      const { usage, receipt } = attempt;
      // The engine's test runs are named beside the brewer's time, which they would hide.
      const runs = testRunsOf(attempt);
      const brewerMs = receipt?.durationMs;
      const took = [
        ...(brewerMs === undefined
          ? []
          : [elapsed(brewerMs) + (runs.length === 0 ? '' : ' brewer')]),
        ...(runs.length === 0
          ? []
          : [`${elapsed(timeOf(runs))} in ${counted(runs.length, 'test run')}`]),
        ...(usage === undefined
          ? []
          : [`${number(usage.inputTokens)} input, ${number(usage.outputTokens)} output tokens`]),
      ];
      const how = notedSurvivors(attempt) ?? OUTCOME_WORDS[attempt.outcome.kind];
      const said = `${id} #${attempt.attempt} ${how}`;
      return [took.length === 0 ? said : `${said} (${took.join(', ')})`];
    }),
  );

const announcedKey = (batchId: string, url: string): string => `${batchId} ${url}`;

/**
 * The pull requests the stored `events` put on tap: an earlier serve said them opened, so the
 * `announced` of the serve that starts from them holds them. The ledger's record of an opened pull
 * request would not do: its effect runs before the batch goes on tap, and a serve stopped between
 * has said nothing yet.
 */
export const announcedIn = (events: readonly Event[]): Set<string> =>
  new Set(
    events.flatMap((event) =>
      event.type === 'batch.on_tap'
        ? event.pullRequests.map((url) => announcedKey(event.batchId, url))
        : [],
    ),
  );

/** What follows `is stuck: ` for `batch`, which `state` holds Stuck for `reason`. */
const stuckText = (state: State, batch: Batch, reason: StuckReason): string =>
  [
    markNewKind(state, batch, stuckOneLine(stuckOn(reason, calledAs(state, batch), batch))),
    ...numberedFindings(state, batch),
  ].join('; ');

/**
 * The `events` folded onto `state`, and what each batch got Stuck for among them, in order, as
 * `lastingLines` takes it: a stop is told from its event, so a batch a command resumed before the
 * events end still has its line. A `batch.stuck` that finds its batch Stuck is a reminder of that
 * stop and tells nothing.
 */
export const stopsIn = (
  state: State,
  events: readonly Event[],
): { state: State; stops: Map<string, string[]> } => {
  const stops = new Map<string, string[]>();
  // One set for the pass, so each map of the state is copied once, not for every event.
  const owned = new WeakSet<ReadonlyMap<unknown, unknown>>();
  let current = state;
  for (const event of events) {
    const reminder =
      event.type === 'batch.stuck' && current.batches.get(event.batchId)?.lane.kind === 'stuck';
    current = fold([event], current, 0, owned);
    if (event.type !== 'batch.stuck' || reminder) continue;
    const batch = foldedBatch(current, event.batchId);
    stops.set(batch.id, [...(stops.get(batch.id) ?? []), stuckText(current, batch, event.reason)]);
  }
  return { state: current, stops };
};

/**
 * Whether `batch` is the one to say that `url` ended as `end`. Each round of a claimed pull request
 * records its end, so one line says it: on the latest round on tap that has it, or on the latest one
 * when none is on tap, and none when a round of `before` had it.
 */
const saysEnd = (
  before: State,
  after: State,
  batch: Batch,
  [url, end]: [string, string],
): boolean => {
  if (claimedPullRequestOf(batch)?.url !== url) return true;
  const roundsWithIt = (state: State): Batch[] =>
    [...state.batches.values()].filter(
      (each) => claimedPullRequestOf(each)?.url === url && each.pullRequestEnds?.[url] === end,
    );
  if (roundsWithIt(before).length > 0) return false;
  const rounds = roundsWithIt(after);
  return (rounds.findLast(({ lane }) => lane.kind === 'on_tap') ?? rounds.at(-1)) === batch;
};

/**
 * The lines for what changed in each batch from `before` to `after`, the folded states of two ticks:
 * a step that ended, a batch that got Stuck, a pull request that opened, merged or closed. No line
 * for a batch that stays as it was. `announced` is the memory of the pull requests said opened,
 * which the caller keeps from tick to tick. A caller that has the `stops` between the two ticks
 * (`stopsIn`) gets a line for each; without them a batch is Stuck when `after` has it so.
 */
export const lastingBatchLines = (
  before: State,
  after: State,
  announced: Set<string> = new Set(),
  stops?: ReadonlyMap<string, readonly string[]>,
): BatchLine[] =>
  [...after.batches.values()].flatMap((batch) => {
    const earlier = before.batches.get(batch.id);
    const { lane } = batch;
    // A batch that was Stuck, moved on and got Stuck again for the same reason started an attempt
    // between the two ticks; a reminder of the same stop started none.
    const known = attemptNames(earlier);
    const movedOn = [...attemptNames(batch)].some((attempt) => !known.has(attempt));
    const stuck =
      stops !== undefined
        ? (stops.get(batch.id) ?? []).map((text) => `is stuck: ${text}`)
        : lane.kind !== 'stuck' || (earlier?.lane.kind === 'stuck' && !movedOn)
          ? []
          : [`is stuck: ${stuckText(after, batch, lane.reason)}`];
    // A batch sent back to brew a fix, or skipped back from Stuck, goes on tap again with the pull
    // request it had: `announced` holds each one a tick has shown on tap, so it opens once.
    for (const url of onTap(earlier)) announced.add(announcedKey(batch.id, url));
    const opened = onTap(batch)
      .filter((url) => !announced.has(announcedKey(batch.id, url)))
      .map((url) => {
        announced.add(announcedKey(batch.id, url));
        return `opened pull request ${url}`;
      });
    const ended = Object.entries(batch.pullRequestEnds ?? {})
      .filter(([url]) => earlier?.pullRequestEnds?.[url] === undefined)
      .filter((entry) => saysEnd(before, after, batch, entry))
      .map(
        ([url, end]) =>
          `pull request ${url} was ${end === 'merged' ? 'merged' : 'closed without merging'}`,
      );
    return [...endedTexts(batch, earlier), ...stuck, ...opened, ...ended].map((text) =>
      batchLine(after, batch, text),
    );
  });

/** `lastingBatchLines`, each line whole. */
export const lastingLines = (...ticks: Parameters<typeof lastingBatchLines>): string[] =>
  lastingBatchLines(...ticks).map(lineText);

/**
 * The lines for the commands a person typed, from the `events` they wrote, in the order they were
 * written: one line for each command, naming its batch from `state`, what was done and by whom and
 * from where. A line about one batch leads as its step lines do. Nothing for an event that no person
 * caused, such as one serve wrote.
 */
export const commandServeLines = (state: State, events: readonly Event[]): ServeLine[] =>
  events.flatMap((event, i) => commandLine(state, event, events[i - 1]) ?? []);

/** `commandServeLines`, each line whole. */
export const commandLines = (state: State, events: readonly Event[]): string[] =>
  commandServeLines(state, events).map(lineText);

/** A person's text on a line: on one line and cut, in quotes or as it is. */
const quoted = (text: string | undefined): string | undefined =>
  text === undefined ? undefined : `"${cutOneLine(text)}"`;
const plain = (text: string | undefined): string | undefined =>
  text === undefined ? undefined : cutOneLine(text);

/** What follows the colon of a line: the texts that are there, or no colon. */
const after = (...texts: (string | undefined)[]): string => {
  const told = texts.filter(Boolean);
  return told.length === 0 ? '' : `: ${told.join(' ')}`;
};

/** The numbers of a list, after what they are: nothing for an empty list. */
const numbered = (what: string, list: readonly number[]): string | undefined =>
  list.length === 0 ? undefined : `${what} ${list.join(',')}`;

/** Who typed it, as a command line ends: the by-line `foedrum status` and the replies share. */
const who = ({ by, via }: { by: string; via?: Surface | undefined }): string => byName(by, via);

/** `what` with who typed it and `more`: the Barkeeper's ends the line, so it comes last. */
const byWhom = (
  event: { by: string; via?: Surface | undefined },
  what: string,
  more: string,
): string =>
  typedByBarkeeper(event.via) ? `${what}${more}${who(event)}` : `${what}${who(event)}${more}`;

/** An answer to a Stuck batch says what it answered by the event of its command before it. */
const resumedText = (
  event: Extract<Event, { type: 'batch.resumed' }>,
  lead: Event | undefined,
): string | undefined => {
  switch (event.action) {
    case 'retry':
      return `retried${who(event)}`;
    case 'skip':
      return `skipped${who(event)}`;
    case 'lauter':
      return `lauter's correction of the plan applied${who(event)}`;
    case 'recipe':
      return undefined;
    case 'answer': {
      const { findings, accepted, note } = event;
      if (findings !== undefined) {
        const { fix, ignore } = findings;
        const told = after(numbered('fix', fix), numbered('ignore', ignore), quoted(note));
        return byWhom(event, 'findings answered', told);
      }
      if (lead?.type === 'input.received') {
        const count = lead.answers.length;
        const answers = `(${count} answer${count === 1 ? '' : 's'})`;
        const more = ` ${answers}${after(numbered('accepted', accepted ?? []))}`;
        return byWhom(event, 'answered', more);
      }
      const resumes = ['order.approved', 'order.kept', 'push.allowed', 'batch.recipe_chosen'];
      return lead !== undefined && resumes.includes(lead.type)
        ? undefined
        : `answered${who(event)}`;
    }
    default: {
      const unhandled: never = event.action;
      throw new Error(`Unhandled action ${JSON.stringify(unhandled)}`);
    }
  }
};

/**
 * The line of one event, or undefined when no person caused it or its line comes from another
 * event of the same command: the events of a command are written together, so `lead`, the event
 * before this one, tells which of them speaks. The questions' answer and a recipe's choice are
 * said once, by the last event that tells what they did.
 */
const commandLine = (
  state: State,
  event: Event,
  lead: Event | undefined,
): ServeLine | undefined => {
  const ofBatch = (batchId: string, text: string): BatchLine =>
    batchLine(state, foldedBatch(state, batchId), text);
  // A number means its issue's latest batch; an order with none, or all of them, is about no batch.
  const ofOrder = (verb: string, order: OrderRef | undefined, rest: string): ServeLine => {
    if (order === undefined) return `${verb} all${rest}`;
    const batch = latestBatch(state.batches.values(), order.issue, order.repo);
    return batch === undefined
      ? `${orderSaid(state, order)} ${verb}${rest}`
      : batchLine(state, batch, `${verb}${rest}`);
  };
  switch (event.type) {
    case 'batch.ordered':
      return event.by === undefined || event.via === undefined
        ? undefined
        : ofBatch(event.batchId, `ordered${who({ by: event.by })}`);
    case 'batch.recipe_chosen':
      return event.source === 'human'
        ? ofBatch(event.batchId, `recipe set to ${event.recipe}${who(event)}`)
        : undefined;
    case 'batch.resumed': {
      const text = resumedText(event, lead);
      return text === undefined ? undefined : ofBatch(event.batchId, text);
    }
    case 'batch.approved': {
      const batch = foldedBatch(state, event.batchId);
      const approved = atGate(batch, event)
        ? `go given at ${event.stepId}`
        : `${reviewedAt(batch, event)} approved`;
      return ofBatch(event.batchId, `${approved}${who(event)}`);
    }
    case 'order.ranked': {
      const { place } = event;
      const where = place.kind === 'first' ? 'first' : `to position ${place.position}`;
      return ofOrder('ranked', event.order, ` ${where}${who(event)}${after(plain(event.why))}`);
    }
    case 'batch.rewound':
      return ofBatch(
        event.batchId,
        byWhom(event, `rewound to ${event.toStepId}`, after(quoted(event.note))),
      );
    case 'batch.cancelled':
      return ofBatch(event.batchId, `cancelled${who(event)}`);
    case 'order.approved':
      return ofBatch(event.batchId, `changes to its issue approved${who(event)}`);
    case 'order.kept':
      return ofBatch(
        event.batchId,
        `what the scan found in its issue kept as no secret${who(event)}`,
      );
    case 'proof.approved':
      return ofBatch(
        event.batchId,
        `changes to the source issue of proof ${event.stepId} #${event.attempt} approved${who(event)}`,
      );
    case 'push.allowed':
      return ofBatch(event.batchId, `refused push allowed${who(event)}${after(plain(event.why))}`);
    case 'batch.taken_over':
      return ofBatch(event.batchId, `taken over from ${event.from} to ${event.to}${who(event)}`);
    case 'sub_order.merged':
      return ofBatch(event.batchId, `sub-order #${event.issue} recorded as merged${who(event)}`);
    case 'sub_order.dropped':
      return ofBatch(
        event.batchId,
        `sub-order #${event.issue} dropped${who(event)}${after(plain(event.reason))}`,
      );
    case 'order.paused':
      return ofOrder('paused', event.order, byWhom(event, '', after(plain(event.why))));
    case 'order.continued':
      return ofOrder('continued', event.order, who(event));
    case 'wind_down.started':
      return `wind-down started${who(event)}`;
    case 'right.granted':
      return `the Barkeeper was granted ${event.kind}${who(event)}`;
    case 'right.revoked':
      return `the Barkeeper's ${event.kind} was revoked${who(event)}`;
    case 'barkeeper.decided':
      return ofOrder(
        `the Barkeeper's ${event.command}`,
        event.order === 'all' ? undefined : event.order,
        // The record says `barkeeper` of a command through `once` too.
        `${after(plain(event.reason))}${who(event.engineerAsked ? { by: event.by, via: 'once' } : event)}`,
      );
    case 'barkeeper.noted':
      return `the Barkeeper's note${after(plain(event.text))}${who(event)}`;
    case 'hand_step.added':
      return `hand step ${event.number} added${after(plain(event.text))}${who(event)}`;
    case 'hand_step.done':
      return `hand step ${event.number} done${who(event)}`;
    case 'helper.ran':
      return `a helper ran${who(event)}`;
    case 'barkeeper.picked':
      return ofBatch(
        event.batchId,
        `the Barkeeper's pick ${plain([event.command, ...event.answer].join(' '))}${after(plain(event.reason))}`,
      );
    case 'pull_request.verdict_given':
      return ofBatch(
        event.batchId,
        `verdict that the pull request is ready to merge, as ${plain(event.name)}, given by ${plain(event.by)}`,
      );
    case 'pull_request.review_asked':
      return ofBatch(event.batchId, `review of the pull request asked for by ${plain(event.by)}`);
    case 'pull_request.merge_after_set':
      return ofBatch(
        event.batchId,
        `the pull request waits for ${event.other} to merge, set by ${plain(event.by)}`,
      );
    case 'pull_request.merge_after_cleared':
      return ofBatch(
        event.batchId,
        `the pull request's wait for ${event.other} taken back by ${plain(event.by)}`,
      );
    case 'pull_request.problem_decided': {
      // Named with no --as too, as the lines of a verdict and a review are.
      const marked = `problem ${event.number} of the pull request marked ${event.outcome}`;
      const by = plain(decider(event.by, event.via));
      return ofBatch(event.batchId, `${marked} by ${by}${after(plain(event.why))}`);
    }
    case 'effect.applied': {
      // Only a command's record names a giver, and the Barkeeper's is said by its decision.
      const { by, via, key, result } = event;
      if (by === undefined || typedByBarkeeper(via)) return undefined;
      const opened = OpenedTicket.safeParse(result);
      if (opened.success) {
        const { ticket, originals } = opened.data;
        const took = issueNumbers(originals);
        return ofOrder(took === '' ? 'filed' : `takes over ${took}`, ticket, who({ by, via }));
      }
      // The key names the command. A record of any other has no line: a read of it as one of these
      // would throw, and end serve.
      const { effect } = effectKey.decode(key);
      const of = (command: string): boolean => effect.startsWith(`${command}.`);
      const said = (verb: string, order: OrderRef) => ofOrder(verb, order, who({ by, via }));
      if (of('label')) return said('labelled', OnIssue.parse(result).order);
      if (of('close')) return said('closed', OnIssue.parse(result).order);
      if (of('ticket.size')) return said('sized', TicketChange.parse(result).order);
      if (of('ticket.milestone')) {
        const { order, now } = TicketChange.parse(result);
        return said(`put in the milestone ${cutOneLine(now)}`, order);
      }
      if (of('ticket.rewrite')) return said('rewritten', Rewrite.parse(result).order);
      if (of('milestone.close')) {
        const { close } = MilestoneClose.parse(result);
        return `milestone ${cutOneLine(close)} closed${who({ by, via })}`;
      }
      return undefined;
    }
    // What the engine, serve or a brewer wrote, a refused command, which did nothing, or what a
    // command's other event already said, as a pick's comparison does.
    case 'barkeeper.compared':
    case 'command.refused':
    case 'order.ended':
    case 'bottle.opened':
    case 'release.observed':
    case 'system.mapped':
    case 'wind_down.ended':
    case 'step.scheduled':
    case 'step.skipped':
    case 'step.started':
    case 'step.finished':
    case 'attempt.session':
    case 'attempt.read':
    case 'proof.chosen':
    case 'step.rescheduled':
    case 'input.received':
    case 'batch.stuck':
    case 'order.decomposed':
    case 'order.checked':
    case 'batch.waiting':
    case 'batch.on_tap':
    case 'batch.failing':
    case 'batch.recovered':
    case 'pull_request.ended':
    case 'pull_request.base_checked':
    case 'pull_request.base_check_slot':
    case 'pull_request.pair_checked':
    case 'pull_request.checks_pending':
    case 'pull_request.checks_finished':
    case 'pull_request.reviews_read':
    case 'pull_request.checks_rerun':
    case 'pull_request.review_started':
    case 'pull_request.review_ended':
    case 'pull_request.awaited_read':
    case 'pull_request.missed':
      return undefined;
    default: {
      const unhandled: never = event;
      throw new Error(`Unhandled event ${JSON.stringify(unhandled)}`);
    }
  }
};

/**
 * The issues the intake holds, said on one line for each reason: `hold` takes
 * an issue into its reason's set, `release` and `keep` take them out, and `lines` gives the line
 * of each reason whose set or words changed since it last said them.
 */
export const heldIssues = () => {
  const holds = new Map<string, string[]>();
  const said = new Map<string, string>();
  const retain = (stays: (name: string) => boolean): void => {
    for (const [reason, names] of holds) {
      const left = names.filter(stays);
      if (left.length > 0) {
        holds.set(reason, left);
      } else {
        holds.delete(reason);
        said.delete(reason);
      }
    }
  };
  const release = (name: string): void => retain((each) => each !== name);
  return {
    hold: ({ repo, issue, reason }: Extract<IntakeNotice, { kind: 'held' }>): void => {
      const name = `${repo}#${issue}`;
      release(name);
      holds.set(reason, [...(holds.get(reason) ?? []), name]);
    },
    release: ({
      repo,
      issue,
    }: Pick<Extract<IntakeNotice, { kind: 'ordered' }>, 'repo' | 'issue'>) =>
      release(`${repo}#${issue}`),
    /** Drops the issues the latest pass did not find in its queue: one closed or unlabelled is held no more. */
    keep: (queued: readonly { repo: string; issue: number }[]): void => {
      const names = new Set(queued.map(({ repo, issue }) => `${repo}#${issue}`));
      retain((each) => names.has(each));
    },
    lines: (): string[] =>
      [...holds].flatMap(([reason, names]) => {
        const waits = names.length === 1 ? 'issue waits' : 'issues wait';
        const line = `${names.length} ${waits}: ${reason} (${names.join(', ')})`;
        if (said.get(reason) === line) return [];
        said.set(reason, line);
        return [line];
      }),
  };
};

/**
 * The line that says which attempts the next ticks start again: the running ones whose lease the
 * driver's start expired, so the last serve cut them off. Undefined when there are none.
 */
export const cutOffLine = (state: State, expired: readonly string[]): string | undefined => {
  const cutOff = new Set(expired);
  const names = [...state.batches.values()].flatMap((batch) =>
    runningAttempts(batch)
      .filter(({ ref }) => cutOff.has(attemptKey.encode(ref)))
      .map(({ label }) => `${orderName(state, batch)} ${label}`),
  );
  return names.length === 0
    ? undefined
    : `starting again what the last serve cut off: ${names.join(', ')}`;
};

/** A pull request's link as `#<n>`. */
const shortLink = (url: string): string => `#${pullRequestOf(url).number}`;

/** A batch's cleanup in a person's words, with the pull request `state` holds for the batch. */
export const cleanedLine = (
  notice: Extract<DriverNotice, { kind: 'cleaned' }>,
  state: State,
): string => {
  const batch = foldedBatch(state, notice.batchId);
  const { done, kept, failed } = notice.report;
  const copies = done.filter((line) => line.startsWith('removed worktree ')).length;
  // The branch the cleanup keeps for a check that fails on an open pull request.
  const lastBranch = kept.filter((line) => line.endsWith(`: ${openTaskTreeReason(batch.id)}`));
  const rest = [...kept.filter((line) => !lastBranch.includes(line)), ...failed];
  // The pull request is named as the reason there was something to clean: a cleanup that found no
  // working copy does not repeat the line of the pull request's opening.
  const pullRequests = onTap(batch);
  const opened =
    copies > 0 && pullRequests.length > 0
      ? `opened pull request ${pullRequests.map(shortLink).join(', ')}; `
      : '';
  const cleaned =
    copies === 0
      ? 'cleaned nothing'
      : `cleaned its ${copies} working cop${copies === 1 ? 'y' : 'ies'}`;
  const keeping =
    lastBranch.length === 0
      ? ''
      : ', keeping its last branch in case a check on the pull request fails';
  const more = rest.length === 0 ? '' : `; ${rest.join('; ')}`;
  return `${leadingCells(state, batch)}${opened}${cleaned}${keeping}${more}`;
};

/** What a line says after the batch of its wait for the evaluation issue `issue`. */
export const waitWords = (issue: number): string => `waits for its evaluation issue #${issue}`;

/** The line of a wait for an evaluation issue, led like the other lines about a batch. */
export const waitingLine = (
  notice: Extract<DriverNotice, { kind: 'waiting_for_evaluation' }>,
  state: State,
): string => `${leadingCells(state, foldedBatch(state, notice.batchId))}${waitWords(notice.issue)}`;

/**
 * An intake read that failed, in one line that says what failed and that the next pass tries
 * again; the raw error follows it only where no live line is drawn, and the serve log always
 * keeps that form.
 */
export const readFailureLine = (
  notice: Extract<IntakeNotice, { kind: 'failed' }>,
  live: boolean,
): string =>
  live
    ? `the intake failed ${notice.what}; the next pass tries again`
    : `the intake failed ${notice.what}: ${messageOf(notice.error)}; the next pass tries again`;

/**
 * What of `setup` runs with no OS sandbox, a line each: on native Windows only, since elsewhere a
 * check step, a setup and afterRules run in one of their own.
 */
export const outsideSandboxLines = ({
  unsandboxedChecks,
  checks,
  repositories,
}: Pick<ServeSetup, 'unsandboxedChecks' | 'checks' | 'repositories'>): string[] => {
  if (!unsandboxedChecks) return [];
  const where = 'outside an OS sandbox on native Windows';
  const access = 'with network and home-folder access';
  return [
    ...(checks.any()
      ? [`check steps run ${where}: their commands can run code a brewer wrote, ${access}`]
      : []),
    // A setup runs before brewer attempts too, so also where no recipe has a check step.
    ...repositories
      .filter(({ setup }) => setup !== undefined)
      .map(
        ({ repo }) =>
          `${repo}'s setup runs ${where}, before brewer attempts and check steps: it can run code a brewer wrote, ${access}`,
      ),
    // Where the setup runs, with the same network.
    ...repositories
      .filter(({ afterRules }) => afterRules !== undefined)
      .map(
        ({ repo }) =>
          `${repo}'s afterRules runs ${where}, after the accepted learnings are written to its clone: it can run code of the repository's, ${access}`,
      ),
  ];
};
