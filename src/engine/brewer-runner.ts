// The brewer runner: starts an attempt, reports its progress to the supervisor, and ends it with a
// typed outcome (docs/design/recipes/how-a-brewer-runs.md). The real runner drives the `claude`
// CLI; tests use a fake. Both settle through settleAttempt, so the rules are shared.

import { ATTRIBUTION_KIND, ATTRIBUTION_ONLY } from '../formats/commit-scan.ts';
import { cannotReachGitHub } from '../github/unreachable.ts';
import type {
  AttemptReads,
  BaselineRecord,
  CoverageListing,
  GravityReading,
  HeardComments,
  MutantPlace,
  MutantRecord,
  OutOfTokens,
  Receipt,
  StaleMap,
  UnreportedTests,
  Usage,
} from '../schemas/events.ts';
import type { HouseYeastSelection } from '../schemas/house-yeast.ts';
import type { ModelLevel } from '../schemas/models.ts';
import {
  auditFindingsOf,
  type Disposition,
  dispositionsOf,
  MOST_DISPOSITIONS,
  type OutDocFrontmatter,
  type ReadOutDoc,
  readOutDoc,
  tastingOf,
} from '../schemas/out-doc.ts';
import { unreadableBody } from '../schemas/plan.ts';
import type { ScanFinding } from '../schemas/store.ts';
import type { z } from '../schemas/zod.ts';
import type { AttemptRef } from './attempt-key.ts';
import type { Ending } from './decide.ts';
import { ASKS_CHANGES } from './fold.ts';
import type { MissingCapability } from './handover.ts';
import { withoutSecrets } from './out-doc-text.ts';
import type { ProgressSource } from './supervisor.ts';
import type { SurvivorAnswer } from './survivors.ts';

/** A finding of a findings route's input at its place, and the step that found it when not the routing one. */
interface RouteFinding {
  step?: string;
  file?: string;
  line?: number;
}

/** What the runner enforces for one attempt and where the brewer reports its outcome. */
export interface AttemptLimits {
  /** The out doc the brewer must write (`output.doc`), and the schema of its frontmatter. */
  outDoc: { file: string; schema: z.ZodType<ReadOutDoc> };
  /**
   * Claude Code's `--max-turns`: the only turn limit, counted and enforced by claude, which stops
   * the session and says so. The runner compares no count of its own with it.
   */
  maxTurns?: number;
  /** Permission denials before the runner stops the brewer: it is blocked by its environment. */
  maxDenials?: number;
  /**
   * For a brewer that produces commits: the commit its worktree started at. A `done` out doc then
   * needs a commit after it.
   */
  commitsSince?: string;
  /**
   * For a brewer a findings route brought back: the step whose route it was and the findings of its
   * route input, each at its place and, when another step of the group found it, that step. A
   * `done` with no commit then succeeds when its out doc dismisses or marks pre-existing every one.
   */
  findingsRoute?: { from: string; findings: readonly RouteFinding[] };
  /**
   * For a brewer a findings route brought back: the dispositions that answer one of its findings
   * with no commit, `not-this-changes` for the one finding of a failing check, `dismissed` and
   * `pre-existing` for a Taster's finding or a review's remark, and `fixed` too for a survivor,
   * when it names the test that catches it. Without it, any but `fixed` answers.
   */
  answers?: readonly Disposition['disposition'][];
  /**
   * For the Cellarman, in his round right after a Gauger round that committed, after a round of his
   * that succeeded and with no findings route: a `done` with no commit succeeds, since the Gauger's
   * test passes on the code already and no check has run on the Gauger's tree yet.
   */
  afterCommittedRound?: true;
  /**
   * For the Gauger and the Cellarman in a round no route brought back: a `done` with no commit
   * succeeds, since the red proof, the Taster of the tests and the batch's check step judge what
   * the round left. A `fixed` disposition with no commit contradicts itself and stops. A round
   * a route brought back answers each finding or commits, except a Gauger's a failed check brought
   * back. The docs step may commit nothing too, when it finds nothing stale.
   */
  mayCommitNothing?: true;
  /**
   * For a plan: a `done` out doc's body must hold its summary and assumptions, so the out doc the
   * comments link reads on GitHub.
   */
  readableBody?: true;
  /**
   * For a brewer whose file declares `output.fields`: its out doc's schema holds them to the
   * declaration. A brewer without it has no `fields`, so an out doc that has any is invalid.
   */
  declaresFields?: true;
  /**
   * For a blocking step: a Taster's `done` with the verdict `changes` is blocked by findings, as
   * its step has a findings route, and a Brett attempt with a surviving mutant is.
   */
  blocking?: boolean;
  /**
   * The driver can resume the attempt's session: a claude step with a worktree manager that
   * recreates worktrees. A run claude stopped at `maxTurns` after its init then fails retryably.
   */
  resumable?: boolean;
}

export interface AttemptStart {
  ref: AttemptRef;
  limits: AttemptLimits;
  /**
   * Records the session's id for an agent that picks its own, whose attempt started with none: the
   * runner calls it once, as soon as it knows the id.
   */
  recordSession?: (sessionId: string) => void;
}

/** How an attempt ended, with the tokens it used when the stream reported them. */
export interface AttemptEnd {
  ending: Ending;
  /** A success's findings that name a docs file, by their number from 0 (`markDocsFindings`). */
  ofDocs?: readonly number[];
  usage?: Usage;
  /** What the attempt took, when the runner read its stream. */
  receipt?: Receipt;
  /**
   * What a check step read, one per check; a brewer's attempt, its repository's setup's when it
   * has one.
   */
  readings?: readonly GravityReading[];
  /** A check step's: the test map it found stale without failing for it. */
  staleMap?: StaleMap;
  /** What a check step's uncovered-line check did not measure. */
  coverage?: CoverageListing;
  /** A check step's: the tests the Gauger named that its run's reports hold under no name. */
  unreported?: UnreportedTests;
  /** A Brett attempt's mutants, with what the engine's runs found. */
  mutants?: readonly MutantRecord[];
  /** The mutants of the round before whose verdict it dropped, their line gone. */
  droppedMutants?: readonly MutantPlace[];
  /** A red proof's: the survivors no test killed in a round it proved by the round's own red test. */
  survivorsLeft?: readonly MutantRecord[];
  /** The claims of a brewer's out doc that a test file catches a survivor, with what the engine found. */
  survivorAnswers?: readonly SurvivorAnswer[];
  /** A Brett attempt's unmutated runs, in the order they ran. */
  baselines?: readonly BaselineRecord[];
  /** The house-yeast rules the attempt's plan gave it. */
  houseYeast?: HouseYeastSelection;
  /** The highest comment id per issue the attempt's plan told it. */
  commentsHeard?: readonly HeardComments[];
  /** The digests of what the attempt's plan had it read. */
  read?: AttemptReads;
  /** What its out doc handed over, read as the text comes off the end. */
  handover?: readonly string[];
  /** The capabilities its out doc reported missing, read with the handover. */
  missing?: readonly MissingCapability[];
  /** The session claude set up, when its init matched what was asked. */
  session?: { sessionId: string; model: string; claudeVersion: string };
  /**
   * The out doc's text as the runner read it, valid or not; model output, which the state branch
   * keeps and nothing follows.
   */
  outDoc?: string;
  /** The runner read an out doc: set by `markOutDocs`, since `keepOutDocs` takes the text off. */
  wroteOutDoc?: true;
}

/**
 * Whether `ending` is one that leaves the code its attempt committed to the Gauger's next round: a
 * success, or an end blocked on findings. The tests guard reads such an end, and the
 * driver records its branch tip.
 */
export const leavesCode = (ending: Ending): boolean =>
  ending.kind === 'succeeded' || (ending.kind === 'blocked' && ending.blockerKind === 'findings');

export interface RunningAttempt {
  /** Settles once with how the attempt ended. */
  readonly ended: Promise<AttemptEnd>;
  /**
   * Stops the brewer's process tree (deadline, stall, cancel, or an attempt abandoned when its
   * batch got Stuck); `ended` then settles as cancelled. Does nothing once the attempt ended.
   */
  stop(): void;
}

/** Runs brewer attempts; `progress` reports each running one to the supervisor. */
export interface BrewerRunner extends ProgressSource {
  start(attempt: AttemptStart): RunningAttempt;
}

/** How the brewer's process ended. */
export type ProcessExit =
  | { kind: 'exited'; code: number }
  /** Ended by a signal the runner did not send. */
  | { kind: 'killed'; signal: string }
  /** The runner stopped it: a limit was reached, or the engine stopped the attempt. */
  | { kind: 'stopped' }
  /** The process could not be started at all (the CLI is missing, the settings could not be written). */
  | { kind: 'unstartable'; reason: string }
  /** The runner stopped it because its output passed a limit: a stream line, or stderr. */
  | { kind: 'overflowed'; what: string };

/** What git said of the commits an attempt made after its worktree's start. */
export type CommitsSeen =
  | { kind: 'counted'; count: number }
  /** The start commit is no ancestor of HEAD: the brewer rewrote it. */
  | { kind: 'rewritten' }
  /** git could not answer. */
  | { kind: 'uncounted'; reason: string };

/** What the secret scan found in an attempt's commits after its start: none when they may go on. */
export type CommitsScanned =
  | { kind: 'scanned'; findings: readonly ScanFinding[] }
  /** git could not answer. */
  | { kind: 'unscanned'; reason: string };

/** How much of an agent's text a reason or a record quotes. */
export const AGENT_TEXT = 200;

const LINE_BREAKS = /[\r\n\v\f\u0085\u2028\u2029]+/g;

/** What an agent wrote is untrusted and may be huge: what a reason quotes of it is cut short. */
export const cut = (text: string): string =>
  text.length > AGENT_TEXT ? `${text.slice(0, AGENT_TEXT)}…` : text;

/**
 * What an agent wrote, as a reason or a record may quote it: on one line and short. It is read for
 * a secret before it is cut, since a cut would leave a part of one that no later reading knows.
 */
export const agentText = (text: string): string => {
  // A secret that starts within the cut is known from far less than what is read here.
  const read = text.replace(LINE_BREAKS, ' ').slice(0, 4 * AGENT_TEXT);
  return cut(withoutSecrets(read, '', () => false));
};

/** One input of a prompt and its size in characters. */
export interface InputSize {
  name: string;
  chars: number;
}

/**
 * The API refused the prompt before the model replied, for being too long: the step it was for and
 * how long it was, in all and by input.
 */
export interface PromptTooLong {
  step: string;
  chars: number;
  inputs: readonly InputSize[];
}

const unresumedReason = (program: string): string => `${program} could not resume the session: `;

/** How the failure of an attempt that claude could not resume begins. */
export const UNRESUMED_REASON = unresumedReason('claude');

/** What the runner saw of one attempt. */
export interface AttemptFacts {
  /** The name of the agent's program, which a reason says; claude's when none is named. */
  program?: string | undefined;
  /**
   * Why claude did not set up the session the runner asked for: its init event (tools, permission
   * mode, MCP servers, skills; the runner stops the attempt when it sees it), a result before
   * init, a lasting error before the first model reply, or refused arguments.
   */
  environment?: string | undefined;
  /**
   * Why the session the runner asked the agent to resume is lost: a result before its start, as
   * when the transcript is gone. The next attempt starts fresh.
   */
  unresumed?: string | undefined;
  exit: ProcessExit;
  /** The out doc's text, or `undefined` when the brewer did not write it. */
  outDoc: string | undefined;
  /** Why the result event reported an error (`is_error`), when it did. */
  streamError?: string | undefined;
  /** The limit or balance that refused the run, as its agent's reader typed it. */
  outOfTokens?: OutOfTokens | undefined;
  /** The provider refused the agent's login key. */
  refusedKey?: true | undefined;
  /** The provider refused the model asked for. */
  refusedModel?: true | undefined;
  /** A main-thread message named another model than the one asked for. */
  switchedModel?: { ran: string } | undefined;
  /** The agent stopped the run at its turn limit. */
  outOfTurns?: true | undefined;
  /** The model the run asked for, its level and the name of the agent that names it. */
  asked?: { model: string; level: ModelLevel; agent: string } | undefined;
  /** Why the runner did not read the out doc it found (larger than its limit, not a file). */
  outDocUnread?: string | undefined;
  /** The first line of the event stream that was not a stream-json event. */
  garbage?: string;
  /** Permission denials in the event stream, every one counted. */
  denials: number;
  /** The tools denied, each once, in the order they were first denied. */
  deniedTools: readonly string[];
  /** Turns the brewer took. */
  turns: number;
  /** Set when the API refused the prompt before the model replied, for being too long. */
  promptTooLong?: PromptTooLong | undefined;
  /** Whether claude's init report came, so the session it set up can be resumed. */
  sessionStarted?: boolean;
  /** The commits since the limits' `commitsSince`, when they name one. */
  commits?: CommitsSeen;
}

/** The permission denials of an attempt so far. */
export type Denials = Pick<AttemptFacts, 'denials' | 'deniedTools'>;

/** The denials after one more of `tool`: counted always, its name kept once. */
export function noteDenial(seen: Denials, tool: string): Denials {
  // Each name once, so a storm of the same denial cannot grow the list.
  const deniedTools = seen.deniedTools.includes(tool)
    ? seen.deniedTools
    : [...seen.deniedTools, tool];
  return { denials: seen.denials + 1, deniedTools };
}

/** How much of a garbage line a reason quotes: the stream is untrusted and may be huge. */
const quoted = 120;

const failed = (retryable: boolean, reason: string): Ending => ({
  kind: 'failed',
  retryable,
  reason,
});

/**
 * Whether `output` answers each finding of `route` with its own disposition of `answers` (any but
 * `fixed` without it) at its place, in the step that found it; a route with no finding is
 * answered by none. A `fixed` answers it only when it names the `test` that catches the survivor.
 * An out doc holds at most MOST_DISPOSITIONS, so only that many findings of the
 * route, the first in the order its prompt names them, need one.
 */
function dismissesEvery(
  output: OutDocFrontmatter,
  route: AttemptLimits['findingsRoute'],
  answers: AttemptLimits['answers'],
): boolean {
  if (route === undefined || route.findings.length === 0) return false;
  const left = dispositionsOf(output).filter((each) =>
    each.disposition === 'fixed'
      ? answers?.includes('fixed') === true && each.test !== undefined
      : answers === undefined || answers.includes(each.disposition),
  );
  return route.findings.slice(0, MOST_DISPOSITIONS).every((found) => {
    const at = left.findIndex(
      ({ step, file, line }) =>
        (step ?? route.from) === (found.step ?? route.from) &&
        file === found.file &&
        line === found.line,
    );
    if (at < 0) return false;
    left.splice(at, 1);
    return true;
  });
}

/** The failure of an out doc that says `said` while its brewer made `count` commits since `since`. */
function madeCommits(said: string, count: number, since: string): string {
  return `the out doc says ${said}, but the brewer made ${count} commit${count === 1 ? '' : 's'} since ${since.slice(0, 7)}`;
}

/** The stop of a `done` that made no commit since `since`: not retried, a human sees why. */
function noCommitStop(since: string, summary: string): Ending {
  return {
    kind: 'blocked',
    blockerKind: 'divergence',
    summary: `the out doc says done, but the brewer made no commit since ${since.slice(0, 7)}: ${summary}`,
  };
}

/**
 * A `done` of a brewer that produces commits, by what git said of its commits after `since`:
 * without one its work never reached the task tree, so a human sees why. No commit is due when a
 * Finer says there was nothing to simplify, when a findings route brought it back and it dismissed
 * every finding, or when it may commit nothing: a round of the Gauger's or the Cellarman's that no
 * route brought back, a guard hand-over's retry too.
 */
function doneWithCommits(
  seen: CommitsSeen = { kind: 'uncounted', reason: 'the runner did not count them' },
  since: string,
  output: OutDocFrontmatter,
  route: AttemptLimits['findingsRoute'],
  answers: AttemptLimits['answers'],
  mayCommitNothing: boolean,
): Ending {
  const start = since.slice(0, 7);
  const unchanged = 'unchanged' in output && output.unchanged !== undefined;
  switch (seen.kind) {
    case 'counted':
      if (unchanged && seen.count > 0) {
        return failed(true, madeCommits('nothing was simplified', seen.count, since));
      }
      if (
        unchanged ||
        seen.count > 0 ||
        mayCommitNothing ||
        dismissesEvery(output, route, answers)
      ) {
        return { kind: 'succeeded', output };
      }
      // Not retried: a brewer that found nothing to change would find it again.
      return noCommitStop(since, output.summary);
    case 'rewritten':
      return failed(true, `the brewer rewrote ${start}, the commit its worktree started at`);
    case 'uncounted': {
      const summary = `the commits since ${start} were not counted: ${seen.reason}`;
      return { kind: 'blocked', blockerKind: 'environment', summary };
    }
    default: {
      const unhandled: never = seen;
      throw new Error(`Unhandled commits ${JSON.stringify(unhandled)}`);
    }
  }
}

/** `spent` with its agent's texts fit to show and record. */
function shownLimit(spent: OutOfTokens): OutOfTokens {
  const models = spent.models === undefined ? {} : { models: agentText(spent.models) };
  if (spent.kind === 'credit') return { ...spent, ...models };
  const limit = agentText(spent.limit);
  if (spent.kind === 'spend') return { ...spent, limit, ...models };
  return { ...spent, limit, resets: agentText(spent.resets), ...models };
}

/** Why no request goes through, and what a human does before a retry. */
function limitSummary(program: string, spent: OutOfTokens): string {
  // No default: the return type makes a kind with no case a compile error.
  switch (spent.kind) {
    case 'window':
      return `${program} hit its ${spent.limit} limit, which resets ${spent.resets}: no request goes through until then, so switch the agent or wait, then retry the step`;
    case 'spend':
      return `${program} hit its ${spent.limit}: no request goes through until the limit is raised, then retry the step`;
    case 'credit':
      return `${program}'s credit balance is too low: no request goes through until credits are added, then retry the step`;
  }
}

/** Why the model stops the step: the provider refused the one asked for, or another one ran. */
function modelStop({ refusedModel, switchedModel, asked }: AttemptFacts): string | undefined {
  if (refusedModel === true) {
    const model =
      asked === undefined
        ? 'asked for'
        : `${asked.model}, which ${asked.level} of ${asked.agent} names`;
    return `the provider refused the model ${model}: name another in models.jsonc or give the agent access to it, then retry the step`;
  }
  if (switchedModel === undefined) return undefined;
  const wanted =
    asked === undefined
      ? 'the step asks for another model'
      : `${asked.level} of ${asked.agent} asks for ${asked.model}`;
  return `${wanted}, but ${agentText(switchedModel.ran)} ran: see why the model changed, or name one the agent runs in models.jsonc, then retry the step`;
}

/**
 * The outcome of an attempt from what the runner saw, the first rule that applies winning: a
 * limit the runner enforced, then how the process ended, then the stream, then the out doc
 * (docs/design/engine/step-outcome.md). A missing or invalid out doc is a failure, never success.
 */
export function settleAttempt(facts: AttemptFacts, limits: AttemptLimits): Ending {
  const { exit, denials, program = 'claude' } = facts;
  const { maxDenials, outDoc } = limits;
  // First, with words of its own only: what the agent said of the key may quote a part of it.
  if (facts.refusedKey === true) {
    const summary = `${program}'s login key was refused by its provider: give the agent a key that works or log in again, then retry the step`;
    return { kind: 'blocked', blockerKind: 'environment', summary, refusedKey: true };
  }
  // Another attempt would meet the same environment; a human must fix it.
  if (facts.environment !== undefined) {
    const summary = `${program} did not set up the session the runner asked for: ${agentText(facts.environment)}`;
    return { kind: 'blocked', blockerKind: 'environment', summary };
  }
  // The same prompt is refused again, so a retry fails the same way: a human shortens an input.
  if (facts.promptTooLong !== undefined) {
    const { step, chars, inputs } = facts.promptTooLong;
    const sizes = inputs.map((input) => `${input.name} ${input.chars}`).join(', ');
    const summary = `the API refused the prompt of step ${step} as too long: ${chars} characters${sizes === '' ? '' : ` (${sizes})`}; shorten the longest input, then retry the step`;
    return { kind: 'blocked', blockerKind: 'environment', summary };
  }
  // The level's model is what the engineer chose: a run on another is not the run asked for.
  const model = modelStop(facts);
  if (model !== undefined) return { kind: 'blocked', blockerKind: 'environment', summary: model };
  // Every request is refused until the window resets or a person acts: another attempt now would
  // be refused too, so the engineer decides.
  if (facts.outOfTokens !== undefined) {
    const outOfTokens = shownLimit(facts.outOfTokens);
    const summary = limitSummary(program, outOfTokens);
    return { kind: 'blocked', blockerKind: 'environment', summary, outOfTokens };
  }
  // The session it resumes is gone: the next attempt starts a fresh one. After the limits, which
  // a fresh attempt would meet too.
  if (facts.unresumed !== undefined) {
    const reason = `${unresumedReason(program)}${agentText(facts.unresumed)}`;
    return { kind: 'failed', retryable: true, reason, lostSession: true };
  }
  if (exit.kind === 'unstartable') {
    const reason = `the brewer could not start: ${exit.reason}`;
    return cannotReachGitHub(exit.reason)
      ? { kind: 'failed', retryable: true, reason, unreachable: true }
      : failed(false, reason);
  }
  // Another attempt would hit the same wall.
  if (maxDenials !== undefined && denials >= maxDenials) {
    // The human needs to know what to allow.
    const tools =
      facts.deniedTools.length > 0
        ? `; denied: ${facts.deniedTools.map(agentText).join(', ')}`
        : '';
    const summary = `${denials} permission denials, maxDenials is ${maxDenials}${tools}`;
    return { kind: 'blocked', blockerKind: 'environment', summary };
  }
  switch (exit.kind) {
    case 'stopped':
      return { kind: 'cancelled' };
    case 'killed':
      return failed(true, `the brewer process was killed by ${exit.signal}`);
    case 'overflowed':
      return failed(true, `the brewer's output passed a limit: ${exit.what}`);
    case 'exited':
      // is_error decides, not the exit code: an API error can end with a clean exit.
      if (facts.streamError !== undefined) {
        const reason = `${program} reported an error: ${agentText(facts.streamError)}`;
        // A fresh attempt would meet the turn limit again; one that resumes the session starts
        // with the work done, so the stop is retryable when the session can be resumed.
        if (facts.outOfTurns !== true) return failed(true, reason);
        return limits.resumable === true && facts.sessionStarted === true
          ? { kind: 'failed', retryable: true, reason, overran: 'turns' }
          : failed(false, reason);
      }
      if (exit.code !== 0) return failed(true, `the brewer process exited with code ${exit.code}`);
      break;
    default: {
      const unhandled: never = exit;
      throw new Error(`Unhandled exit ${JSON.stringify(unhandled)}`);
    }
  }
  if (facts.garbage !== undefined) {
    const line = JSON.stringify(facts.garbage.slice(0, quoted));
    return failed(true, `the event stream is not stream-json: ${line}`);
  }
  if (facts.outDocUnread !== undefined) {
    return failed(true, `the out doc ${outDoc.file} was not read: ${facts.outDocUnread}`);
  }
  if (facts.outDoc === undefined) return failed(true, `the out doc ${outDoc.file} is missing`);
  const read = readOutDoc(facts.outDoc, outDoc.schema);
  if (!read.valid) return failed(true, `the out doc ${outDoc.file} is invalid: ${read.reason}`);
  const frontmatter = read.frontmatter;
  if (frontmatter.fields !== undefined && limits.declaresFields !== true) {
    return failed(
      true,
      `the out doc ${outDoc.file} is invalid: fields: its brewer declares no fields (output.fields)`,
    );
  }
  switch (frontmatter.status) {
    case 'done':
      // The engine reads the verdict; the Taster does not choose to block. One that approves goes
      // on, and its findings stay with the attempt for the pull request.
      if (
        limits.blocking === true &&
        'verdict' in frontmatter &&
        frontmatter.verdict === 'changes'
      ) {
        // The findings stay open on the Stuck reason when the route has no rounds left.
        const findings = tastingOf(frontmatter)?.findings ?? [];
        const summary = `${ASKS_CHANGES}: ${frontmatter.summary}`;
        return { kind: 'blocked', blockerKind: 'findings', summary, findings };
      }
      if (limits.readableBody === true) {
        const unread = unreadableBody(read.body, frontmatter);
        if (unread !== undefined)
          return failed(true, `the out doc ${outDoc.file} is invalid: ${unread}`);
      }
      if (limits.commitsSince === undefined) return { kind: 'succeeded', output: frontmatter };
      return doneWithCommits(
        facts.commits,
        limits.commitsSince,
        frontmatter,
        limits.findingsRoute,
        limits.answers,
        limits.afterCommittedRound === true ||
          (limits.mayCommitNothing === true &&
            !dispositionsOf(frontmatter).some(({ disposition }) => disposition === 'fixed')),
      );
    case 'needs_input':
      return { kind: 'needs_input', questions: frontmatter.questions };
    case 'blocked': {
      // A brewer that made commits has changed something, so it did not end with nothing to change.
      if (
        frontmatter.blockerKind === 'unchanged' &&
        limits.commitsSince !== undefined &&
        facts.commits?.kind === 'counted' &&
        facts.commits.count > 0
      ) {
        return failed(
          true,
          madeCommits('nothing to change', facts.commits.count, limits.commitsSince),
        );
      }
      const findings = auditFindingsOf(frontmatter);
      return {
        kind: 'blocked',
        blockerKind: frontmatter.blockerKind,
        summary: frontmatter.summary,
        ...(findings === undefined ? {} : { findings }),
        ...(frontmatter.needsBase === true ? { needsBase: true } : {}),
      };
    }
    case 'failed':
      return failed(true, `the brewer failed: ${frontmatter.summary}`);
    default: {
      const unhandled: never = frontmatter;
      throw new Error(`Unhandled out-doc status ${JSON.stringify(unhandled)}`);
    }
  }
}

/** The findings a failed scan names; it counts the rest, as the refused push does. */
const NAMED_FINDINGS = 3;

/**
 * A commit as a failed scan names it: no state knows a failed attempt's commits, so a full hash
 * would read as a key, and the status comment would leave the whole reason out.
 */
const SHORT_COMMIT = 12;

/**
 * A succeeded attempt of a brewer that produces commits, once the commits after `since` were
 * scanned for secrets and attribution lines: a finding fails it retryably, naming each commit, place
 * and kind, never the matched text, which may be the secret.
 */
export function scannedEnding(ending: Ending, scanned: CommitsScanned, since: string): Ending {
  if (ending.kind !== 'succeeded') return ending;
  switch (scanned.kind) {
    case 'scanned': {
      const { findings } = scanned;
      if (findings.length === 0) return ending;
      // An attribution line is named first: the retry is told of it only when the reason names it.
      const byAttribution = findings.toSorted(
        (a, b) => Number(b.kind === ATTRIBUTION_KIND) - Number(a.kind === ATTRIBUTION_KIND),
      );
      // The place comes last, so a file named `token` never reads as an assignment.
      const named = byAttribution
        .slice(0, NAMED_FINDINGS)
        .map(
          ({ commit, place, kind }) =>
            `commit ${commit.slice(0, SHORT_COMMIT)}, ${kind} in ${place}`,
        );
      const more = findings.length - named.length;
      const places = [...named, ...(more > 0 ? [`and ${more} more`] : [])].join('; ');
      // A tool's attribution is no secret, so alone it never reads as one.
      const what = findings.every(({ kind }) => kind === ATTRIBUTION_KIND)
        ? ATTRIBUTION_ONLY
        : "the attempt's commits hold what looks like a secret, or what the scan cannot read";
      // The mark tells its retry's plan why it runs.
      const reason = `${what}: ${places}`;
      return { kind: 'failed', retryable: true, reason, secrets: true };
    }
    case 'unscanned': {
      const summary = `the commits since ${since.slice(0, 7)} were not scanned for secrets: ${scanned.reason}`;
      return { kind: 'blocked', blockerKind: 'environment', summary };
    }
    default: {
      const unhandled: never = scanned;
      throw new Error(`Unhandled scan ${JSON.stringify(unhandled)}`);
    }
  }
}
