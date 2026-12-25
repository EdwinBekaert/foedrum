// The openPullRequest action (docs/design/recipes/open-pull-request.md), the pure core: the keys of
// its two effects, the bottle branch it pushes, the pull request the ledger recorded, and the pull
// request's text from the order and the brewers' out docs.

import { createHash } from 'node:crypto';
import type { IsCommit } from '../formats/secrets.ts';
import { findingInClaudeFolder } from '../schemas/claude-folder.ts';
import type { MutantRecord, Surface } from '../schemas/events.ts';
import {
  type Disposition,
  dispositionsOf,
  type FiningChange,
  type FiningReport,
  finingOf,
  type GaugeReport,
  gaugeOf,
  type KeptFinding,
  lensFirst,
  measurementOf,
  missingNote,
  OutDocEnvelope,
  type PullRequestSections,
  placeOf,
  type RemovedCheck,
  removedChecksOf,
  type TastingReport,
  tastingOf,
  type UnfixedFinding,
  unfixedOf,
} from '../schemas/out-doc.ts';
import {
  type BatchEffectKey,
  BodyResult,
  OpenedPullRequest,
  PushResult,
} from '../schemas/store.ts';
import { z } from '../schemas/zod.ts';
import { repoFolder } from '../workspace/attempt-worktrees.ts';
import { latestSections } from './earlier-sections.ts';
import { effectKey, numberedEffects } from './effect-key.ts';
import { type Attempt, type Batch, latestAttempt, type State, type Step } from './fold.ts';
import { answeredAt, keptRound, lensRounds } from './lens-rounds.ts';
import { withoutSecrets } from './out-doc-text.ts';
import { KEYWORD } from './plain-within.ts';
import { type Brewed, brewedText } from './receipt.ts';
import {
  dispositionKey,
  type StepLenses,
  securityDispositions,
  withheldFinding,
  withheldOfStep,
} from './security-findings.ts';
import {
  blockedByFindings,
  endedText,
  leftOpenBy,
  type PastBySkip,
  pastBySkip,
  pastLine,
} from './skip-past.ts';
import { barkeepersVia, decider } from './typed-by.ts';

/**
 * The effect that pushes the batch's task tree to its bottle branch in `round` of its pull request:
 * `push` in the first, then `push.<n>`.
 */
export const pushKey = (batchId: string, round = 1): BatchEffectKey => ({
  batchId,
  effect: round === 1 ? 'push' : `push.${round}`,
});

/**
 * The round of the batch's pull request: 1, and one more each time a failure on it sent the batch
 * back.
 */
export const pullRequestRound = (batch: Batch): number => {
  let round = 1;
  for (const step of batch.steps.values()) {
    for (const attempt of step.attempts.values()) {
      if (attempt.route?.why === 'pull_request') round++;
    }
  }
  return round;
};

/**
 * The effect that pushes the batch's task tree in `round` after a person allowed its refused push:
 * `push.allowed`, then `push.<n>.allowed`.
 */
export const allowedPushKey = (batchId: string, round = 1): BatchEffectKey => ({
  batchId,
  effect: `${pushKey(batchId, round).effect}.allowed`,
});

/**
 * The effect that pushes `round` once more at a person's `n`th retry of a push the remote refused or
 * a branch another pull request holds: `push.again.<n>`, then `push.<round>.again.<n>`.
 */
export const againPushKey = (batchId: string, round: number, n: number): BatchEffectKey => ({
  batchId,
  effect: `${pushKey(batchId, round).effect}.again.${n}`,
});

/** The number of the latest retry whose push of `round` the ledger recorded, 0 while none is. */
export const retriedPush = (state: State, batchId: string, round: number): number => {
  for (let n = state.batches.get(batchId)?.pushRetries ?? 0; n > 0; n--) {
    if (state.effects.has(effectKey.encode(againPushKey(batchId, round, n)))) return n;
  }
  return 0;
};

/**
 * The number of the latest retry whose push any round up to `round` recorded, 0 while none is: the
 * retries are counted over the batch's life, so a retry is still to push only when it is past this.
 */
export const retriesPushed = (state: State, batchId: string, round: number): number => {
  let latest = 0;
  for (let at = 1; at <= round; at++) latest = Math.max(latest, retriedPush(state, batchId, at));
  return latest;
};

/**
 * What the ledger recorded for each push of `batchId`, round by round from the first, as far as
 * they go: a round pushes only after the one before, a round's push after an allowance stands for
 * its refused one, and its latest push after a retry stands for the one the remote refused or a held
 * branch stopped. Unread
 * here: each reader passes over a result that is no push.
 */
export const recordedPushes = (state: State, batchId: string): unknown[] =>
  numberedEffects(state, (round) => pushKey(batchId, round), z.unknown(), 'a push').map(
    (refusedOrNot, at) => {
      const again = retriedPush(state, batchId, at + 1);
      const stands =
        again === 0 ? allowedPushKey(batchId, at + 1) : againPushKey(batchId, at + 1, again);
      return state.effects.get(effectKey.encode(stands)) ?? refusedOrNot;
    },
  );

/** The latest push the ledger recorded for `batchId`, when it is one the engine records. */
export const latestPush = (state: State, batchId: string): PushResult | undefined => {
  const parsed = PushResult.safeParse(recordedPushes(state, batchId).at(-1));
  return parsed.success ? parsed.data : undefined;
};

/** The effect that opens the batch's pull request, once per batch. */
export const pullRequestKey = (batchId: string): BatchEffectKey => ({
  batchId,
  effect: 'pull_request',
});

/**
 * The effect that writes the batch's pull request body in `round`: the open's in the first, then
 * `body.<n>`, which renders it again.
 */
export const bodyKey = (batchId: string, round: number): BatchEffectKey =>
  round === 1 ? pullRequestKey(batchId) : { batchId, effect: `body.${round}` };

/** The text a body marker's digest is of: its line endings made `\n`, its end trimmed. */
const normalized = (text: string): string => text.replace(/\r\n?/g, '\n').trimEnd();

/** The first 16 hex digits of the SHA-256 of `text`, as a status comment's revision has. */
export const digestOf = (text: string): string =>
  createHash('sha256').update(text).digest('hex').slice(0, 16);

/** The marker line that ends a body Foedrum wrote: its key, and the digest of `text` above it. */
const bodyMarker = (key: BatchEffectKey, text: string): string =>
  `<!-- foedrum:${effectKey.encode(key)} sha256:${digestOf(normalized(text))} -->`;

const MARKER_LINE = /^<!-- foedrum:(\[.*\]) sha256:([0-9a-f]{16}) -->$/;

/** The key and digest of `line` when it is a body marker of `batchId`. */
const markerOf = (batchId: string, line: string): { key: string; digest: string } | undefined => {
  const [, key = '', digest = ''] = MARKER_LINE.exec(line) ?? [];
  try {
    return effectKey.decode(key).batchId === batchId ? { key, digest } : undefined;
  } catch {
    return undefined;
  }
};

/** Whose a pull request's body is: Foedrum's own, with its marker, or left alone. */
export type BodyOwner =
  { kind: 'own'; key: string; digest: string } | { kind: 'left'; left: 'edited' | 'unmarked' };

/**
 * Whose the body of `batchId`'s pull request is: Foedrum's own when its last line is a
 * marker of the batch and the digest of the text above it matches, line endings made `\n`: only the
 * last line, so a marker a brewer wrote into how it works never passes for it.
 */
export const bodyOwner = (batchId: string, body: string): BodyOwner => {
  const text = normalized(body);
  const at = text.lastIndexOf('\n');
  const last = markerOf(batchId, text.slice(at + 1));
  if (last !== undefined && digestOf(text.slice(0, Math.max(0, at)).trimEnd()) === last.digest) {
    return { kind: 'own', ...last };
  }
  // A marker of the batch on another line: the text after it changed, or it moved.
  const marked = text.split('\n').some((line) => markerOf(batchId, line.trim()) !== undefined);
  return { kind: 'left', left: marked ? 'edited' : 'unmarked' };
};

/** The text above a body's last line, its marker's when it is Foedrum's own (`bodyOwner`). */
export const textAboveMarker = (body: string): string => {
  const text = normalized(body);
  return text.slice(0, Math.max(0, text.lastIndexOf('\n'))).trimEnd();
};

/** `text`, ending with the marker of `key`. */
export const markedBody = (key: BatchEffectKey, text: string): string =>
  `${text}\n\n${bodyMarker(key, text)}`;

/** What the latest round's body effect recorded, for a round after the first. */
export const latestBody = (state: State, batchId: string): BodyResult | undefined => {
  const round = recordedPushes(state, batchId).length;
  if (round < 2) return undefined;
  const parsed = BodyResult.safeParse(state.effects.get(effectKey.encode(bodyKey(batchId, round))));
  return parsed.success ? parsed.data : undefined;
};

/** The local name of the batch's bottle branch in `repo`: `foedrum/<batch>/<owner>.<name>`. */
export const bottleBranch = (batchId: string, repo: string): string =>
  `foedrum/${batchId}/${repoFolder(repo)}`;

const openedResult = (state: State, batchId: string): OpenedPullRequest | undefined =>
  OpenedPullRequest.safeParse(state.effects.get(effectKey.encode(pullRequestKey(batchId)))).data;

/** The pull request the ledger recorded for `batchId`, by its URL, or `undefined`. */
export const openedPullRequest = (state: State, batchId: string): string | undefined => {
  const result = openedResult(state, batchId);
  return typeof result === 'object' ? result.url : result;
};

/** Whether the ledger recorded that the pull request of `batchId` opened ready, not as a draft. */
export const openedDraftless = (state: State, batchId: string): boolean =>
  typeof openedResult(state, batchId) === 'object';

/**
 * The pull request of `batch` that its ledger opened, while the batch brews or is on tap with it,
 * whatever its latest push did; `undefined` once it ended or someone else pushed to its branch.
 */
export const ownPullRequestOf = (state: State, batch: Batch): string | undefined => {
  const { lane } = batch;
  const url = openedPullRequest(state, batch.id);
  if (url === undefined) return undefined;
  const waits = lane.kind === 'on_tap' && lane.pullRequests.includes(url);
  if (!waits && lane.kind !== 'brewing') return undefined;
  if (batch.pullRequestEnds?.[url] !== undefined) return undefined;
  return someoneElsePushed(state, batch, url) ? undefined : url;
};

/**
 * The open pull request of `batch` that its ledger opened, with the commit and the bottle branch
 * its push recorded; `undefined` also once someone else pushed to that branch.
 */
export const openOf = (
  state: State,
  batch: Batch,
): { url: string; head: string; branch: string } | undefined =>
  batch.lane.kind === 'on_tap' ? pushedTo(state, batch) : undefined;

/**
 * The pull request of `batch` that its ledger opened while the batch brews, as `openOf` gives it
 * on tap, for the intake to read its reviews; `undefined` for a batch that does not
 * brew or has opened none.
 */
export const brewingOf = (
  state: State,
  batch: Batch,
): { url: string; head: string; branch: string } | undefined =>
  batch.lane.kind === 'brewing' ? pushedTo(state, batch) : undefined;

/** Whether `push`, empty or refused, pushed nothing, so it gave the pull request no head. */
export const pushedNothing = (push: PushResult | undefined): boolean =>
  push?.empty === true || push?.refused !== undefined;

/** `ownPullRequestOf` with its latest push; `undefined` when that push is no head. */
const pushedTo = (
  state: State,
  batch: Batch,
): { url: string; head: string; branch: string } | undefined => {
  const url = ownPullRequestOf(state, batch);
  if (url === undefined) return undefined;
  const pushed = latestPush(state, batch.id);
  if (pushed === undefined || pushedNothing(pushed)) return undefined;
  return { url, head: pushed.commit, branch: pushed.branch };
};

/**
 * Whether someone else pushed to the branch of `url`, the pull request of `batch`: a base check
 * found it at another commit, or a round found it moved or gone and pushed nothing.
 */
export const someoneElsePushed = (state: State, batch: Batch, url: string): boolean => {
  const moved = batch.baseChecks?.some(
    (check) => check.pullRequest === url && check.branchMoved !== undefined,
  );
  const pushed = latestPush(state, batch.id);
  return moved === true || pushed?.moved !== undefined || pushed?.gone === true;
};

/**
 * Whether the latest checks read on `url` were of a head no push of `batch` made: someone else
 * pushed it, though no base check or round may have found that yet. An earlier round's head is the
 * batch's own, and stays on record until a newer head's checks are read.
 */
export const headNotPushed = (state: State, batch: Batch, url: string): boolean => {
  const head = batch.pullRequestChecks?.[url]?.head;
  return !recordedPushes(state, batch.id).some(
    (recorded) => PushResult.safeParse(recorded).data?.commit === head,
  );
};

/**
 * The commits the state records for `batchId`, which a 40-character hexadecimal word may name
 * without being a key: where its attempts' worktrees started, its rewinds' commits, and
 * the commit each push recorded, the commits it refused, the commit it found the branch moved to,
 * and the tip it found held by a pull request or replaced. Read from the folded state, never from
 * git.
 */
export const knownCommits = (state: State, batchId: string): IsCommit => {
  const batch = state.batches.get(batchId);
  const commits = new Set<string>();
  for (const step of batch?.steps.values() ?? []) {
    for (const attempt of step.attempts.values()) {
      if (attempt.phase !== 'scheduled' && attempt.worktree !== undefined) {
        commits.add(attempt.worktree.commit);
      }
    }
  }
  for (const rewind of batch?.rewinds ?? []) {
    for (const sha of Object.values(rewind.shas)) commits.add(sha);
  }
  for (const recorded of recordedPushes(state, batchId)) {
    const pushed = PushResult.safeParse(recorded);
    if (!pushed.success) continue;
    commits.add(pushed.data.commit);
    for (const { commit } of pushed.data.refused ?? []) commits.add(commit);
    if (pushed.data.moved !== undefined) commits.add(pushed.data.moved);
    if (pushed.data.held !== undefined) commits.add(pushed.data.held.tip);
    if (pushed.data.replaced !== undefined) commits.add(pushed.data.replaced);
  }
  return (word) => commits.has(word);
};

/** A finding left as there before the change. */
type PreExisting = Extract<Disposition, { disposition: 'pre-existing' }>;

/** A finding a brewer dismissed as not a defect. */
type Dismissed = Extract<Disposition, { disposition: 'dismissed' }>;

/** What a step reported in the out doc of its latest attempt that succeeded. */
export interface StepReport {
  stepId: string;
  summary: string;
  assumptions: readonly string[];
  /** A Taster's verdict and findings. */
  tasting?: TastingReport;
  /** The places among `tasting.findings` that a brewer's disposition answered. */
  answered?: readonly number[];
  /** The places among `tasting.findings` of those the body may not name (`withheldFinding`). */
  withheld?: readonly number[];
  /** The round of a Taster's approval its group did not run again after a round back. */
  round?: number;
  /** The pull request's sections a `pullRequest` brewer wrote in its latest attempt that wrote any. */
  sections?: PullRequestSections;
  /** A Finer's changes, or why there was nothing to simplify. */
  fining?: FiningReport;
  /** The checks a polish took away, each with the test that holds it now. */
  removed?: readonly RemovedCheck[];
  /** The review findings a nip's brewer did not fix in its latest attempt, each with its why. */
  unfixed?: readonly UnfixedFinding[];
  /** The new tests and the regression tests a Gauger named. */
  gauge?: GaugeReport;
  /** The findings its attempts marked pre-existing, for a person to file. */
  toFile?: readonly PreExisting[];
  /** The findings its attempts dismissed, each with its why. */
  dismissed?: readonly Dismissed[];
  /** A Brett step's mutants with the engine's verdicts, its survivors listed. */
  mutants?: readonly MutantRecord[];
  /** A text measuring's report: the defects found per version, lowest and highest run. */
  measurement?: string;
  /** What a skip went past of this step, and its findings when they blocked it. */
  past?: {
    line: string;
    via?: Surface;
    findings: readonly KeptFinding[];
    more: number;
    open: boolean;
  };
  /** The findings ignored in an answer to this step's findings stop, and who ignored each. */
  ignored?: readonly { by: string; via?: Surface; finding: KeptFinding }[];
}

const MENTION = /(^|[^A-Za-z0-9])@(?=[A-Za-z0-9])/gu;
// Every character reference GitHub would decode, named or numeric: `&commat;` is an `@`.
const REFERENCE = /&(?!amp;)(?=[#\p{L}])/gu;

/** A line break as CommonMark reads one, kept by `split`: `\r\n`, `\r` or `\n`. */
const BREAK = /(\r\n|\r|\n)/;
/** A blank line, which ends every paragraph, and so every span and HTML tag in one. */
const BLANK = /^[ \t]*$/;
/**
 * What GitHub may read before a span, taking a backtick from it: an HTML tag or an autolink (`<`),
 * a link's destination or title (`]`), and its math (`$`).
 */
const BEFORE_SPANS = /[<\]$]/;

/**
 * Where `text`'s code spans start and end, paired as CommonMark pairs them but within one line:
 * a run of backticks no backslash escapes, and the next run as long. Where GitHub could
 * read a span as text, there is none: after a span that holds a `|`, which a table splits first,
 * on a line with what GitHub may read before a span, and on the lines after a run left open, such
 * a line or a `|` until a blank line, since a span or a tag can go on over them.
 */
const codeSpans = (text: string): [start: number, end: number][] => {
  const spans: [number, number][] = [];
  let index = 0;
  let open = false;
  for (const [part, line] of text.split(BREAK).entries()) {
    const start = index;
    index += line.length;
    if (part % 2 === 1) continue;
    if (BLANK.test(line)) open = false;
    if (open) continue;
    if (BEFORE_SPANS.test(line)) {
      open = true;
      continue;
    }
    for (let at = 0; at < line.length; ) {
      // A backslash escapes the character after it, a backtick too, outside a span.
      if (line[at] === '\\') {
        at += 2;
        continue;
      }
      if (line[at] !== '`') {
        at += 1;
        continue;
      }
      const opener = /`+/y;
      opener.lastIndex = at;
      const run = opener.exec(line)?.[0] ?? '`';
      const closer = new RegExp(`(?<!\`)${run}(?!\`)`, 'g');
      closer.lastIndex = at + run.length;
      const close = closer.exec(line);
      // A run with no partner on its line may have one on the next: the line goes on pairing.
      if (close === null) {
        open = true;
        at += run.length;
        continue;
      }
      const end = close.index + run.length;
      if (line.slice(at, end).includes('|')) {
        open = true;
        break;
      }
      spans.push([start + at, start + end]);
      at = end;
    }
  }
  return spans;
};

/** `text` with `edit` applied to what lies outside its code spans. */
const outsideSpans = (text: string, edit: (part: string) => string): string => {
  let out = '';
  let from = 0;
  for (const [start, end] of codeSpans(text)) {
    out += edit(text.slice(from, start)) + text.slice(start, end);
    from = end;
  }
  return out + edit(text.slice(from));
};

/**
 * Model text without what GitHub would act on outside a fence: the `@` of a mention, a closing
 * keyword before an issue reference, and the `&` of a character reference, except inside a code
 * span, where GitHub acts on none of them.
 */
export const unlinked = (text: string): string => {
  // A removal can make what it removes again: `closes closes #3`, `@@ann`, `&@ann`. The spans are
  // paired again each time, in case a removal changes how a line pairs.
  let out = text;
  for (let before = ''; before !== out; ) {
    before = out;
    out = outsideSpans(out, (part) =>
      part.replace(REFERENCE, '&amp;').replace(MENTION, '$1').replace(KEYWORD, ''),
    );
  }
  return out;
};

/**
 * What a report says of `one`, a step a skip went past; a finding `withheld` takes is only
 * counted.
 */
const pastOf = (
  one: PastBySkip,
  withheld: (stepId: string, finding: KeptFinding) => boolean,
): NonNullable<StepReport['past']> => {
  const open = blockedByFindings(one.attempt);
  const { kept = [], more = 0 } =
    (open && one.attempt?.phase === 'finished' && one.attempt.findings) || {};
  const findings = kept.filter((finding) => !withheld(one.stepId, finding));
  return {
    line: pastLine(one),
    ...barkeepersVia(one.via),
    findings,
    more: more + kept.length - findings.length,
    open,
  };
};

/** Why `attempt`, the latest of a step a skip went past, did not pass: its reason may quote a model. */
const notPassed = (attempt: Attempt | undefined): string => {
  if (attempt === undefined) return 'did not run';
  return attempt.phase === 'finished' && attempt.outcome.kind === 'failed'
    ? attempt.outcome.reason
    : endedText(attempt);
};

/**
 * The reports of `batch`'s steps, in the order they were first scheduled, then the steps a skip went
 * past that never ran. A step left open by its findings keeps what an earlier round wrote, a
 * Cellarman's How it works too, but not its summary, verdict or mutants: they were not current. One
 * the rounds stopped keeps the report it had, beside what happened since. `lensesOf` says which
 * steps are security ones.
 */
export const stepReports = (batch: Batch, lensesOf: StepLenses = () => []): StepReport[] => {
  const secret = securityDispositions(batch, lensesOf);
  const isWithheld = withheldFinding(batch, lensesOf);
  const isUnnamed = withheldOfStep(batch, lensesOf);
  const skipped = new Map(pastBySkip(batch).map((one) => [one.stepId, one]));
  const instead = (one: PastBySkip): StepReport => ({
    stepId: one.stepId,
    summary: notPassed(one.attempt),
    assumptions: [],
    past: pastOf(one, isUnnamed),
  });
  const reports = [...batch.steps.values()].flatMap((step) => {
    const one = skipped.get(step.id);
    const none = one === undefined ? [] : [instead(one)];
    const latest = [...step.attempts.values()]
      .filter((attempt) => attempt.phase === 'finished' && attempt.outcome.kind === 'succeeded')
      .at(-1);
    if (latest?.phase !== 'finished' || latest.outcome.kind !== 'succeeded') return none;
    // A check's success has no out doc. The report reads the envelope; what a Taster, a Finer, a
    // polish, a nip, a Gauger or Brett add to it is read below by its own reader.
    const { output } = latest.outcome;
    const { mutants = [] } = latest;
    const doc = OutDocEnvelope.safeParse(output);
    if (!doc.success) return none;
    const { summary, assumptions } = doc.data;
    const leftOpen = blockedByFindings(one?.attempt);
    const tasting = leftOpen ? undefined : tastingOf(output);
    const round = tasting === undefined ? undefined : keptRound(batch, step.id);
    const answered = lensRounds(batch, step.id)
      .filter((one) => one.attempt === latest.attempt)
      .flatMap(answeredAt);
    // A round that wrote no sections leaves those of the latest one that wrote some.
    const sections = latestSections(batch, step.id)?.sections;
    const fining = finingOf(output);
    const removed = removedChecksOf(output);
    const unfixed = unfixedOf(output);
    const gauge = gaugeOf(output);
    const toFile = keptDispositions(step, 'pre-existing').filter(
      (found) => !secret.has(dispositionKey(found)),
    );
    const withheld = (tasting?.findings ?? []).flatMap((found, at) =>
      isWithheld(step.id, latest.attempt, found) ? [at] : [],
    );
    const dismissed = keptDispositions(step, 'dismissed');
    const measurement = measurementOf(output);
    return [
      {
        stepId: step.id,
        summary: leftOpen ? notPassed(one?.attempt) : summary,
        assumptions,
        ...(tasting === undefined ? {} : { tasting }),
        ...(answered.length === 0 ? {} : { answered }),
        ...(withheld.length === 0 ? {} : { withheld }),
        ...(round === undefined ? {} : { round }),
        ...(sections === undefined ? {} : { sections }),
        ...(fining === undefined ? {} : { fining }),
        ...(removed.length === 0 ? {} : { removed }),
        ...(unfixed.length === 0 ? {} : { unfixed }),
        ...(gauge === undefined ? {} : { gauge }),
        ...(toFile.length === 0 ? {} : { toFile }),
        ...(dismissed.length === 0 ? {} : { dismissed }),
        ...(mutants.length === 0 || leftOpen ? {} : { mutants }),
        ...(measurement === undefined ? {} : { measurement }),
        ...(one === undefined ? {} : { past: pastOf(one, isUnnamed) }),
      },
    ];
  });
  const never = [...skipped.values()].filter(({ stepId }) => !batch.steps.has(stepId));
  // What a person ignored of a step's findings goes in the step's own report when it has one, as a
  // fix round that then passed leaves; a step that passed no attempt gets the blocked one's.
  const answered = batch.ignored ?? [];
  const ignoredAt = (stepId: string) =>
    answered.filter((each) => each.stepId === stepId && !isUnnamed(stepId, each.finding));
  const reported = new Set(reports.map(({ stepId }) => stepId));
  const ignoring = [...new Set(answered.map(({ stepId }) => stepId))]
    .filter((stepId) => !reported.has(stepId))
    .map((stepId): StepReport => {
      const step = batch.steps.get(stepId);
      return {
        stepId,
        summary: notPassed(step && latestAttempt(step)),
        assumptions: [],
        ignored: ignoredAt(stepId),
      };
    });
  return [
    ...reports.map((report) =>
      ignoredAt(report.stepId).length === 0
        ? report
        : { ...report, ignored: ignoredAt(report.stepId) },
    ),
    ...never.map(instead),
    ...ignoring,
  ];
};

/** Why a sub-order's batch brewed without its recipe's test-first steps, as the merge brief says it. */
export const testFirstOffText = (reason: string): string =>
  `test-first is off in the approved plan: ${reason}`;

/**
 * The line that says the approved plan turned test-first off and which steps did not run for it:
 * the reason is model text on one line, taken out of what GitHub links.
 */
const testFirstOffLine = (
  { reason, stepId, skipped }: NonNullable<PullRequestTextInput['testFirstOff']>,
  isCommit: IsCommit,
): string => {
  const shown = unlinked(withoutSecrets(reason.replace(/\s+/g, ' ').trim(), stepId, isCommit));
  const steps = skipped.map((id) => `\`${id}\``).join(', ');
  return `Test-first was off, as the approved plan says: ${shown}. Not run: ${steps}.`;
};

/**
 * The findings the succeeded attempts of `step` marked `kind`, in order, each place and why once:
 * every round's, since a later round never raises one again.
 */
const keptDispositions = <Kind extends Disposition['disposition']>(
  step: Step,
  kind: Kind,
): Extract<Disposition, { disposition: Kind }>[] => {
  const seen = new Set<string>();
  return [...step.attempts.values()].flatMap((attempt) => {
    if (attempt.phase !== 'finished' || attempt.outcome.kind !== 'succeeded') return [];
    return dispositionsOf(attempt.outcome.output).filter(
      (found): found is Extract<Disposition, { disposition: Kind }> => {
        const key = dispositionKey(found);
        if (found.disposition !== kind || seen.has(key)) return false;
        seen.add(key);
        return true;
      },
    );
  });
};

/**
 * Where a finding is, how bad, and whether it was there before the change, on one line, after its
 * lens when it names one.
 */
export const findingText = (finding: KeptFinding): string => {
  const { file, severity, introduced } = finding;
  const where = file === undefined ? '' : ` in ${placeOf(finding)}${missingNote(finding)}`;
  // The lens it was found through, on a step of several lenses together.
  return `${lensFirst(finding)}${severity}${where}${introduced ? '' : ', there before the change'}`;
};

/**
 * Who answered, as public text names them: the GitHub login gh uses, else "a person", never the
 * terminal's user name an answer records.
 */
export const answerer = (login: string | undefined): string => login ?? 'a person';

/**
 * The findings the round of a step a skip went past recorded, at most `most`, and how many more:
 * for the merge brief and the status comment alike, each text through `told`, their filter; none
 * unless they blocked it. One `withheld` takes is only counted.
 */
export const leftOpenLines = (
  { stepId, attempt, via }: PastBySkip,
  told: (text: string, stepId: string) => string,
  most: number,
  withheld: (stepId: string, finding: KeptFinding) => boolean = () => false,
): string[] => {
  const left = `- \`${stepId}\`: ${leftOpenBy(via)}`;
  const { kept = [], more = 0 } =
    (blockedByFindings(attempt) && attempt?.phase === 'finished' && attempt.findings) || {};
  const shown = kept.filter((finding) => !withheld(stepId, finding)).slice(0, most);
  const rest = kept.length + more - shown.length;
  return [
    ...shown.map(
      (finding) => `${left}: ${told(findingText(finding), stepId)}: ${told(finding.why, stepId)}`,
    ),
    ...(rest > 0 ? [`${left}: and ${rest} more`] : []),
  ];
};

/** Where a Finer's change is: its file, and its line when it has one. */
export const changeText = ({ file, line }: FiningChange): string =>
  line === undefined ? file : `${file}:${line}`;

export interface PullRequestTextInput {
  /** The title of the order's issue: untrusted. */
  title: string;
  /**
   * The claimed target issue, which the pull request closes; absent for a Brewery issue, which a
   * target repository's pull request never names.
   */
  closes?: { repo: string; issue: number };
  /**
   * The claimed target issue a sub-order's pull request is part of: named, never closed, and never
   * through its Brewery issue.
   */
  partOf?: { repo: string; issue: number };
  /** Model output: untrusted. */
  reports: readonly StepReport[];
  /** Whether a 40-character hexadecimal word is a commit, not a key; none is when absent. */
  isCommit?: IsCommit;
  /** The recipe the batch brewed with. */
  recipe?: string;
  /**
   * The brewer the batch's recipe has write How it works, as the line of a body without it names
   * it after "the" (`Cellarman`, `Finer`); none when the recipe cannot tell.
   */
  writer?: string;
  /** What the batch took, for the one line of how it was brewed. */
  brewed?: Brewed;
  /** The effect that writes the body, which its last line names with a marker. */
  key?: BatchEffectKey;
  /** The section that names the order's other pull requests and the merge order. */
  siblings?: string;
  /**
   * The approved plan's reason for turning test-first off, model text written by the plan step
   * `stepId`, and the steps the batch skipped for it, at least one.
   */
  testFirstOff?: { reason: string; stepId: string; skipped: readonly string[] };
  /** The GitHub login gh uses, which the body names for who answered; none says "a person". */
  login?: string;
  /** The changed files of text a model reads that split-batch cannot measure, as git writes them. */
  unmeasuredText?: readonly string[];
}

export interface PullRequestText {
  title: string;
  body: string;
  /** Opened as a draft, always: its merge brief marks it ready. */
  draft: boolean;
}

/** GitHub's longest title of a pull request. */
const MAX_TITLE = 256;
/** GitHub's longest body of a pull request or an issue. */
export const MAX_BODY = 65_536;
/** The longest what the review left is, when the sections leave room. */
const MAX_LEFTOVERS = 25_000;
/** Room for the lines around the leftovers: the heading, the fences and the cut. */
const FRAME = 200;
const CUT = '(cut short)';
/** The longest sibling section, which every body keeps room for. */
export const MAX_SIBLINGS = 8_000;
/** How far past the cut a text is read for secrets: room for a match that starts before it. */
const SCAN_PAST = 1_000;
/** The longest a cell of the before and after table is. */
const MAX_CELL = 200;

const NEWLINE = String.fromCodePoint(0x0a);

/** A fence line at the top level: three or more backticks or tildes, and its info string. */
const OPENER = /^(`{3,}|~{3,})([\s\S]*)$/;
/** A closing fence: up to three spaces, the run, and only spaces and tabs after it. */
const CLOSER = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
/** A run of fence characters after an indent or a list or quote marker: inside a container. */
const CONTAINED = /^(?:[ \t]|[>*+-]|\d+[.)])[ \t>*+\-\d.)]*(?:`{3,}|~{3,})/;

/** The run and the info string of the fence `line` opens at the top level, or `undefined`. */
const fenceOpened = (line: string): { run: string; info: string } | undefined => {
  const [, run = '', info = ''] = OPENER.exec(line) ?? [];
  return run === '' || (run.startsWith('`') && info.includes('`')) ? undefined : { run, info };
};

/** Whether `line` closes the fence `run` opened: the same character, as long or longer. */
const fenceCloses = (run: string, line: string): boolean => {
  const closer = CLOSER.exec(line)?.[1] ?? '';
  return closer[0] === run[0] && closer.length >= run.length;
};

/**
 * Markdown that ends where it starts: a fence it leaves open is closed, and a line that
 * would start an HTML block outside a fence starts with `&lt;` instead, since either would run to
 * the end of the body and swallow the engine's lines after it. Line ends are read as CommonMark
 * reads them (`\r\n` and `\r` too). A fence that starts inside a list, a quote or an indent ends
 * with its container, which this does not follow, so such a text is `undefined`: left out.
 */
const closedBlocks = (text: string): string | undefined => {
  let open: string | undefined;
  const lines: string[] = [];
  for (const line of text.replace(/\r\n?/g, NEWLINE).split(NEWLINE)) {
    if (open !== undefined) {
      if (fenceCloses(open, line)) open = undefined;
      lines.push(line);
      continue;
    }
    const opener = fenceOpened(line);
    if (opener !== undefined) {
      open = opener.run;
      lines.push(line);
      continue;
    }
    if (CONTAINED.test(line)) return undefined;
    lines.push(line.replace(/^( {0,3})</, '$1&lt;'));
  }
  return [...lines, ...(open === undefined ? [] : [open])].join(NEWLINE);
};

/** The line in place of a Mermaid block Foedrum cannot read. */
const DIAGRAM_LEFT_OUT = '[left out: a diagram Foedrum could not check]';

/**
 * A label in quotes, which Mermaid accepts whatever it holds once its `"` is `#quot;`, and its `#`
 * is `#35;`: Mermaid reads `#479;` as an entity in a quoted label too.
 */
export const quoted = (text: string): string =>
  `"${text.replaceAll('#', '#35;').replaceAll('"', '#quot;')}"`;
/**
 * An edge's or a title's label, trimmed, in quotes unless it is quoted already, or `undefined` when
 * it is empty: Mermaid reads no empty string, quoted or not.
 */
const label = (text: string): string | undefined => {
  const trimmed = text.trim();
  if (trimmed === '' || trimmed === '""') return undefined;
  return /^"[^"]*"$/.test(trimmed) ? trimmed : quoted(trimmed);
};

/** A flowchart's node id, which may hold a `-` between its words but never before a link. */
const NODE_ID = String.raw`[\p{L}\p{N}_]+(?:-[\p{L}\p{N}_]+)*`;
const FLOWCHART = /^(?:flowchart|graph)(?:[ \t]+(?:TB|TD|BT|RL|LR))?(?:[ \t]*;)?$/;
const DIRECTION = /^direction[ \t]+(?:TB|TD|BT|RL|LR)(?:[ \t]*;)?$/;
const STYLING = /^(?:classDef|class|style|linkStyle)(?=[ \t])[\p{L}\p{N}_ \t,:#%.()-]+;?$/u;
const SUBGRAPH = new RegExp(String.raw`^subgraph[ \t]+(?:"[^"]*"|${NODE_ID})$`, 'u');
const TITLED = new RegExp(String.raw`^subgraph[ \t]+${NODE_ID}[ \t]*\[[^\]]*\]$`, 'u');
const ID = new RegExp(NODE_ID, 'uy');
const CLASS = /:::[\p{L}\p{N}_-]+/uy;
const SPACE = /[ \t]*/y;
/** A link without text: `-->`, `---`, `--o`, `==>`, `-.->`, `<-->`, `~~~` and the longer ones. */
const LINK = /[<ox]?(?:-{2,}[>ox]|-{3,}|={2,}[>ox]|={3,}|-\.+-[>ox]?|~{3,})/y;
/** The start of a link with its text between the dashes: `-- x -->`, `== x ==>`, `-. x .->`. */
const TEXT_LINK = /([<ox]?)(--|==|-\.)[ \t]/y;
const TEXT_LINK_ENDS: Record<string, RegExp> = {
  '--': /-{2,}[>ox]|-{3,}/g,
  '==': /={2,}[>ox]|={3,}/g,
  // Only from the first dot of a run, so a run with no dash after it is read once.
  '-.': /(?<!\.)\.+-[>ox]?/g,
};
/** A node's shapes, the longer openers first, each with its closer. */
const SHAPES: readonly [open: string, close: string][] = [
  ['(((', ')))'],
  ['((', '))'],
  ['([', '])'],
  ['[[', ']]'],
  ['[(', ')]'],
  ['{{', '}}'],
  ['[', ']'],
  ['(', ')'],
  ['{', '}'],
  ['>', ']'],
];

/**
 * The shape of the node whose id ends at `at` in `line`, its label quoted, and where it ends; `none`
 * for a node without one, and `undefined` for a shape it cannot read. An unquoted label ends at the
 * first closer of its shape; `[/x/]` and `[\x\]`, and their mixes, are `[x]` with a slant inside.
 */
const shape = (line: string, at: number): { text: string; end: number } | 'none' | undefined => {
  const found = SHAPES.find(([open]) => line.startsWith(open, at));
  if (found === undefined) return 'none';
  const [open, close] = found;
  const from = at + open.length;
  const slanted = open === '[' && (line[from] === '/' || line[from] === '\\');
  const start = slanted ? from + 1 : from;
  if (line[start] === '"') {
    const quote = line.indexOf('"', start + 1);
    const closer = slanted ? line.slice(quote + 1, quote + 3) : close;
    if (
      quote <= start + 1 ||
      (slanted && !/^[/\\]\]$/.test(closer)) ||
      !line.startsWith(closer, quote + 1)
    ) {
      return undefined;
    }
    const end = quote + 1 + closer.length;
    return { text: line.slice(at, end), end };
  }
  const to = line.indexOf(close, from);
  if (to <= from) return undefined;
  const slant = line[to - 1] ?? '';
  if (slanted && to - 1 > from && (slant === '/' || slant === '\\')) {
    return { text: `[${line[from]}${quoted(line.slice(from + 1, to - 1))}${slant}]`, end: to + 1 };
  }
  return { text: `${open}${quoted(line.slice(from, to))}${close}`, end: to + close.length };
};

/**
 * A flowchart statement with its labels quoted, or `undefined`: nodes joined by links and `&`,
 * each node an id with an optional shape and `:::class`, and a closing `;`. Read once from the
 * left, each label up to its closer, so it is linear in the line.
 */
const statement = (line: string): string | undefined => {
  let out = '';
  let at = 0;
  const take = (text: string, end = at + text.length) => {
    out += text;
    at = end;
  };
  const sticky = (pattern: RegExp) => {
    pattern.lastIndex = at;
    return pattern.exec(line);
  };
  const space = () => take(sticky(SPACE)?.[0] ?? '');
  const node = (): boolean => {
    const id = sticky(ID)?.[0];
    if (id === undefined) return false;
    take(id);
    const shaped = shape(line, at);
    if (shaped === undefined) return false;
    if (shaped !== 'none') take(shaped.text, shaped.end);
    take(sticky(CLASS)?.[0] ?? '');
    return true;
  };
  const nodes = (): boolean => {
    if (!node()) return false;
    for (space(); line[at] === '&'; space()) {
      take('&');
      space();
      if (!node()) return false;
    }
    return true;
  };
  const link = (): boolean => {
    const arrow = sticky(LINK)?.[0];
    if (arrow !== undefined) {
      take(arrow);
      space();
      if (line[at] !== '|') return true;
      const close = line.indexOf('|', at + 1);
      if (close < 0) return false;
      const text = label(line.slice(at + 1, close));
      if (text === undefined) return false;
      take(`|${text}|`, close + 1);
      return true;
    }
    const opened = sticky(TEXT_LINK);
    const [, tail = '', kind = ''] = opened ?? [];
    const ends = TEXT_LINK_ENDS[kind];
    if (opened === null || ends === undefined) return false;
    ends.lastIndex = at + opened[0].length;
    const end = ends.exec(line);
    if (end === null) return false;
    const text = label(line.slice(at + opened[0].length, end.index));
    if (text === undefined) return false;
    // Written with its text between pipes, as `-->|"x"|`: the dotted link keeps its first dash.
    take(`${tail}${kind === '-.' ? '-' : ''}${end[0]}|${text}|`, end.index + end[0].length);
    return true;
  };
  space();
  if (!nodes()) return undefined;
  while (at < line.length && line[at] !== ';') {
    if (!link()) return undefined;
    space();
    if (!nodes()) return undefined;
  }
  const rest = line.slice(at);
  return /^(?:;[ \t]*)?$/.test(rest) ? out + rest : undefined;
};

/** A line of a flowchart with its labels quoted, or `undefined` for one it cannot read. */
const flowchartLine = (line: string): string | undefined => {
  const trimmed = line.trim();
  if (DIRECTION.test(trimmed) || STYLING.test(trimmed) || SUBGRAPH.test(trimmed)) return line;
  if (!TITLED.test(trimmed)) return statement(line);
  const open = line.indexOf('[');
  const close = line.indexOf(']', open);
  const title = label(line.slice(open + 1, close));
  return title === undefined
    ? undefined
    : `${line.slice(0, open)}[${title}]${line.slice(close + 1)}`;
};

const ACTOR = String.raw`[\p{L}\p{N}_]+`;
const SEQUENCE = /^sequenceDiagram$/;
/** A message or a note, up to the `:` its text follows. */
const MESSAGE = new RegExp(
  String.raw`^(?:${ACTOR}[ \t]*(?:<<)?--?(?:>>|>|x|\))[+-]?[ \t]*${ACTOR}|[Nn]ote[ \t]+(?:over|left of|right of)[ \t]+${ACTOR}(?:[ \t]*,[ \t]*${ACTOR})?)[ \t]*:`,
  'u',
);
/** A block's keyword, or a participant up to its alias, which the text follows. */
const TEXT_AFTER = new RegExp(
  String.raw`^(?:(?:loop|alt|else|opt|par|and|critical|option|break)(?![\p{L}\p{N}_])|(?:participant|actor)[ \t]+${ACTOR}[ \t]+as[ \t])`,
  'u',
);
const BARE = new RegExp(
  String.raw`^(?:(?:participant|actor|activate|deactivate)[ \t]+${ACTOR}|autonumber|end)$`,
  'u',
);

/** A line of a sequence diagram, its text's `;` and `#` as entities, or `undefined`. */
const sequenceLine = (line: string): string | undefined => {
  const trimmed = line.trim();
  if (BARE.test(trimmed)) return line;
  const start = line.length - line.trimStart().length;
  const head = MESSAGE.exec(trimmed)?.[0] ?? TEXT_AFTER.exec(trimmed)?.[0];
  if (head === undefined) return undefined;
  const at = start + head.length;
  return `${line.slice(0, at)}${line.slice(at).replace(/[;#]/g, (char) => (char === ';' ? '#59;' : '#35;'))}`;
};

/** A Mermaid block's lines with their labels quoted, or `undefined` for a block it cannot read. */
const quotedDiagram = (lines: readonly string[]): string[] | undefined => {
  let read: ((line: string) => string | undefined) | undefined;
  const out: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    // A blank line or a comment, but not a `%%{` directive.
    if (trimmed === '' || (trimmed.startsWith('%%') && !trimmed.startsWith('%%{'))) {
      out.push(line);
      continue;
    }
    if (read === undefined) {
      if (FLOWCHART.test(trimmed)) read = flowchartLine;
      else if (SEQUENCE.test(trimmed)) read = sequenceLine;
      else return undefined;
      out.push(line);
      continue;
    }
    const written = read(line);
    if (written === undefined) return undefined;
    out.push(written);
  }
  return read === undefined ? undefined : out;
};

/**
 * `text`, whose fences are paired (`closedBlocks`), with every node and edge label of each Mermaid
 * block quoted, and a block of a kind or with a line Foedrum cannot read left out whole, one line
 * in its place. The other fences and the text outside them stay as they are.
 */
export const quotedDiagrams = (text: string): string => {
  const lines = text.split(NEWLINE);
  const out: string[] = [];
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at] ?? '';
    const opener = fenceOpened(line);
    if (opener === undefined) {
      out.push(line);
      continue;
    }
    let end = at + 1;
    while (end < lines.length && !fenceCloses(opener.run, lines[end] ?? '')) end += 1;
    const body = lines.slice(at + 1, end);
    const closer = lines.slice(end, end + 1);
    const diagram = /^[ \t]*mermaid(?:[ \t]|$)/i.test(opener.info) ? quotedDiagram(body) : body;
    out.push(...(diagram === undefined ? [DIAGRAM_LEFT_OUT] : [line, ...diagram, ...closer]));
    at = end;
  }
  return out.join(NEWLINE);
};

/** The longest how it works and See it, once made safe: `unlinked` and the escapes make them grow. */
const MAX_SHOWN_HOW = 12_000;
const MAX_SHOWN_SEE = 1_200;

/**
 * `text` with each run of backticks cut to 16: model output could otherwise make the fence around
 * it, which comes twice, as long as `text`.
 */
export const shortRuns = (text: string): string => text.replace(/`{17,}/g, '`'.repeat(16));

/** A fence longer than any run of backticks in `text`. */
export const fenceAround = (text: string): string => {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map(([run]) => run.length));
  return '`'.repeat(Math.max(3, longest + 1));
};

/**
 * A table cell of model text. Made one line, escaped and cut before `unlinked`, which then pairs
 * the spans GitHub reads, so no cut leaves a kept `@` in a span it opened. `unlinked` can make it
 * longer (`&amp;`), so it is cut shorter until it fits: 20 rows of grown cells would pass GitHub's
 * limit.
 */
const cellOf = (text: string, stepId: string, isCommit: IsCommit): string => {
  const flat = withoutSecrets(text, stepId, isCommit)
    .replace(/\s+/g, ' ')
    .replaceAll('\\', '\\\\')
    .replaceAll('|', '\\|');
  for (let max = MAX_CELL; ; ) {
    const safe = unlinked(flat.slice(0, max));
    if (safe.length <= MAX_CELL) return safe;
    // Shorter by the share it grew, and by one at least, so it ends at the empty text.
    max = Math.min(max - 1, Math.floor((max * MAX_CELL) / safe.length));
  }
};

/** The model's sections, without secrets and with nothing GitHub would act on. */
const howItWorks = (stepId: string, sections: PullRequestSections, isCommit: IsCommit): string => {
  const shown = (text: string) => unlinked(withoutSecrets(text, stepId, isCommit));
  // A section that grew past its room is left out whole: cutting it could break its Markdown.
  const within = (text: string, max: number) =>
    text.length <= max
      ? text
      : `[left out: a text of step ${stepId} that is too long once made safe for GitHub]`;
  // A fence it cannot pair as GitHub would is left out whole too, failing closed; once paired, a
  // Mermaid block has its labels quoted, or is left out.
  const checked = (text: string) => {
    const closed = closedBlocks(text);
    return closed === undefined
      ? `[left out: a text of step ${stepId} with a fence Foedrum cannot check outside its top level]`
      : quotedDiagrams(closed);
  };
  const cell = (text: string) => cellOf(text, stepId, isCommit);
  const table = sections.beforeAfter.map(
    (row) => `| ${cell(row.case)} | ${cell(row.before)} | ${cell(row.after)} |`,
  );
  const { howItWorks: how, seeIt } = sections;
  return [
    '## How it works',
    ...(how === undefined ? [] : [within(checked(shown(how).trim()), MAX_SHOWN_HOW)]),
    ...(table.length === 0 ? [] : [['| | Before | After |', '|---|---|---|', ...table].join('\n')]),
    ...(seeIt === undefined
      ? []
      : // Made one line before `unlinked`, which then pairs the spans of the line GitHub reads.
        [
          `**See it:** ${within(unlinked(withoutSecrets(seeIt, stepId, isCommit).replace(/\s+/g, ' ')), MAX_SHOWN_SEE)}`,
        ]),
  ].join('\n\n');
};

/** The most removed checks a body shows: 100 rows of two cells could pass GitHub's limit. */
const MOST_SHOWN_REMOVED = 20;

/** The checks a polish took away, each beside the test that holds it now. */
const removedChecks = (
  stepId: string,
  removed: readonly RemovedCheck[],
  isCommit: IsCommit,
): string => {
  const cell = (text: string) => cellOf(text, stepId, isCommit);
  const rows = removed
    .slice(0, MOST_SHOWN_REMOVED)
    .map(({ check, heldBy }) => `| ${cell(check)} | ${cell(heldBy)} |`);
  const more = removed.length - rows.length;
  return [
    '## Removed checks',
    ['| Removed check | Held by now |', '|---|---|', ...rows].join('\n'),
    ...(more === 0 ? [] : [`and ${more} more removed checks: the polish's out doc lists them`]),
  ].join('\n\n');
};

/**
 * The most a body shows of the findings a nip did not fix, and of each text of one: 100 findings of
 * 2,000 characters would pass GitHub's limit.
 */
const MAX_SHOWN_UNFIXED = 8_000;
const MAX_UNFIXED_TEXT = 400;

/**
 * The review findings a nip's brewer did not fix, a line each with its place, severity and why, as
 * many as fit. Each text is made one line and cut, then `unlinked` runs once over the whole line,
 * since GitHub pairs backticks across it and a stray one in a text moves the next text's spans; the
 * line follows a marker of its own, so no text starts a heading or a list.
 */
const unfixedSection = (
  stepId: string,
  unfixed: readonly UnfixedFinding[],
  isCommit: IsCommit,
): string => {
  const text = (value: string) =>
    withoutSecrets(value, stepId, isCommit).replace(/\s+/g, ' ').slice(0, MAX_UNFIXED_TEXT);
  const lines: string[] = [];
  let size = 0;
  for (const found of unfixed) {
    const line = `- ${unlinked(`${text(placeOf(found))} (${found.severity}): ${text(found.finding)} Not fixed: ${text(found.why)}`)}`;
    if (size + line.length > MAX_SHOWN_UNFIXED) break;
    lines.push(line);
    size += line.length + 1;
  }
  const more = unfixed.length - lines.length;
  return [
    '## Findings not fixed',
    lines.join('\n'),
    ...(more === 0 ? [] : [`and ${more} more findings not fixed: the brewer's out doc lists them`]),
  ].join('\n\n');
};

/** The most a body shows of a measurement report, which its room for the rest is kept clear of. */
const MAX_SHOWN_MEASUREMENT = 4_000;

/** What a measuring step reported, a line each: secrets left out, then nothing GitHub would act on. */
const measurementSection = (stepId: string, report: string, isCommit: IsCommit): string => {
  const safe = withoutSecrets(report, stepId, isCommit);
  const cut = safe.length > MAX_SHOWN_MEASUREMENT;
  const lines = safe
    .slice(0, MAX_SHOWN_MEASUREMENT)
    .split(/\r\n|\r|\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line) => `- ${unlinked(line)}`);
  return ['## Measurement', lines.join('\n'), ...(cut ? [CUT] : [])].join('\n\n');
};

/** The most files a body names as not measured, and the longest path of one. */
const MOST_SHOWN_UNMEASURED = 20;
const MAX_UNMEASURED_PATH = 200;

/**
 * The changed text nothing measured, each path in a code span, where GitHub acts on nothing: a
 * path is the change's own text.
 */
const unmeasuredSection = (files: readonly string[], isCommit: IsCommit): string => {
  const lines = files.slice(0, MOST_SHOWN_UNMEASURED).map((file) => {
    const path = withoutSecrets(file, '', isCommit)
      .replace(/\s+/g, ' ')
      .slice(0, MAX_UNMEASURED_PATH);
    const mark = fenceAround(path);
    return `- ${mark} ${path} ${mark}`;
  });
  const more = files.length - lines.length;
  return [
    '## Text not measured',
    'The text a model reads in these files of the change was not measured:',
    lines.join('\n'),
    ...(more === 0 ? [] : [`and ${more} more files`]),
  ].join('\n\n');
};

/** The line of a body without how it works, naming the brewer that writes it when it is known. */
const noHow = (writer: string | undefined): string =>
  writer === undefined ? 'No How it works.' : `No How it works: the ${writer} wrote none.`;

/** Why the pull request is a draft: Foedrum marks it ready with its merge brief. */
const DRAFT = 'Opens as a draft: Foedrum marks it ready for review once its merge brief is posted.';

/**
 * What a skip went past, a line each, the Tasters that ask for changes, and why the
 * pull request is a draft. Worded to hold of a ready one too, which a later round renders it on.
 */
const draftLine = (reports: readonly StepReport[]): string => {
  const asking = reports.filter(({ tasting }) => tasting?.verdict === 'changes');
  const pastLines = reports
    .flatMap(({ past }) => (past === undefined ? [] : [past]))
    .map(({ line, open }) => `- ${line}${open ? '; its findings are listed below' : ''}.`)
    .join('\n');
  return [
    pastLines,
    asking.length === 0
      ? ''
      : `A Taster asks for changes (${asking.map(({ stepId }) => stepId).join(', ')}); its findings are listed below.`,
    DRAFT,
  ]
    .filter((part) => part !== '')
    .join('\n\n');
};

/**
 * The pull request's title and body, in one layout for every repository: how it works, before and
 * after and See it from the sections a `pullRequest` brewer wrote, how it was brewed in one line,
 * what the review left, and `Closes` for a claimed target issue. The sections are model text
 * outside a fence, so mentions, closing keywords and numeric character references are taken out of
 * them, outside a code span (`unlinked`). What the review left is quoted in a fenced block, where
 * GitHub links no issue, mentions nobody and reads no closing keyword. A text that looks like a
 * secret is left out.
 */
export const pullRequestText = ({
  title,
  closes,
  partOf,
  reports,
  isCommit = () => false,
  recipe,
  writer,
  brewed,
  key,
  siblings,
  testFirstOff,
  login,
  unmeasuredText = [],
}: PullRequestTextInput): PullRequestText => {
  const order = closes === undefined ? undefined : `${closes.repo}#${closes.issue}`;
  const oneLine = title.replace(/\s+/g, ' ').trim();
  const written = reports.findLast(({ sections }) => sections !== undefined);
  const polish = reports.findLast(({ removed }) => removed !== undefined);
  const nipped = reports.findLast(({ unfixed }) => unfixed !== undefined);
  const measured = reports.findLast(({ measurement }) => measurement !== undefined);
  const head = [
    // First, so a revision of it later finds and replaces it whole.
    ...(siblings === undefined ? [] : [siblings]),
    ...(written?.sections === undefined
      ? []
      : [howItWorks(written.stepId, written.sections, isCommit)]),
    ...(nipped?.unfixed === undefined
      ? []
      : [unfixedSection(nipped.stepId, nipped.unfixed, isCommit)]),
    ...(polish?.removed === undefined
      ? []
      : [removedChecks(polish.stepId, polish.removed, isCommit)]),
    ...(measured?.measurement === undefined
      ? []
      : [measurementSection(measured.stepId, measured.measurement, isCommit)]),
    ...(unmeasuredText.length === 0 ? [] : [unmeasuredSection(unmeasuredText, isCommit)]),
    '## How this was brewed',
    // One line: the rest of how it was brewed stays on the Brewery issue's status comment.
    `Brewed by Foedrum${order === undefined ? '' : ` from ${order}`}${recipe === undefined ? '' : ` with the recipe ${recipe}`}${brewed === undefined ? '' : `: ${brewedText(brewed)}`}.`,
    ...(partOf === undefined ? [] : [`Part of ${partOf.repo}#${partOf.issue}.`]),
    ...(testFirstOff === undefined ? [] : [testFirstOffLine(testFirstOff, isCommit)]),
    // Without how it works, a person reads the change first, whatever the Tasters say.
    ...(written?.sections?.howItWorks === undefined ? [noHow(writer)] : []),
    draftLine(reports),
  ].join('\n\n');
  // A Brewery issue is closed by the engine once its pull requests merged.
  const closing = order === undefined ? [] : [`Closes ${order}`];
  // The marker, when there is one, is as long whatever the text above it.
  const marking = key === undefined ? 0 : bodyMarker(key, '').length + 2;
  // What the review left gets what the sections leave of GitHub's limit, at most MAX_LEFTOVERS, less
  // room for the longest sibling section, which a later revision may write in place of this one.
  const room = Math.max(
    0,
    Math.min(
      MAX_LEFTOVERS,
      MAX_BODY -
        head.length +
        (siblings?.length ?? 0) -
        MAX_SIBLINGS -
        (closing[0]?.length ?? 0) -
        marking -
        FRAME,
    ),
  );
  // Only what can be shown is read: leftovers of 1 MiB would cost a second at every apply.
  let unread = room + SCAN_PAST;
  let cut = false;
  const shown = (text: string, stepId: string): string => {
    const read = text.slice(0, Math.max(0, unread));
    unread -= read.length + 1;
    if (read.length < text.length) cut = true;
    return withoutSecrets(read, stepId, isCommit);
  };
  const flat = (text: string, stepId: string) => shown(text, stepId).replace(/\s+/g, ' ');
  const finding = (stepId: string, what: string, found: KeptFinding) =>
    `${stepId}: ${what}: ${flat(findingText(found), stepId)}: ${flat(found.why, stepId)}`;
  const placed = (stepId: string, what: string, found: Dismissed | PreExisting) =>
    `${stepId}: ${what} at ${flat(placeOf(found), stepId)}: ${flat(found.why, stepId)}`;
  // What was ignored of the findings, and who ignored it, a person by the login: first, so the cut
  // of a long list takes them last. A finding under `.claude/` no brewer could change is left for a
  // person.
  const ignoring = reports.flatMap(({ stepId, ignored = [] }) =>
    ignored.map((each) =>
      finding(
        stepId,
        findingInClaudeFolder(each.finding)
          ? 'left for a person'
          : `ignored by ${decider(flat(answerer(login), stepId), each.via)}`,
        each.finding,
      ),
    ),
  );
  const left = reports.flatMap(
    ({ stepId, dismissed = [], toFile = [], tasting, answered = [], withheld = [], past }) => [
      // What its brewer dismissed as no defect, or left as there before the change.
      ...dismissed.map((found) => placed(stepId, 'dismissed', found)),
      ...toFile.map((found) => placed(stepId, 'pre-existing', found)),
      // A Taster's findings are listed, never acted on, unless its step is blocking. One an
      // approving Taster marked as there before the change, which no disposition answered, sent no
      // round and is filed once the pull request merges.
      ...(tasting?.findings ?? []).flatMap((found, at) =>
        withheld.includes(at)
          ? []
          : [
              finding(
                stepId,
                tasting?.verdict === 'approve' && !found.introduced && !answered.includes(at)
                  ? 'pre-existing'
                  : 'open',
                found,
              ),
            ],
      ),
      // What a skip left open, by the words the merge brief lists it in.
      ...(past?.findings ?? []).map((found) => finding(stepId, leftOpenBy(past?.via), found)),
      ...(past === undefined || past.more === 0
        ? []
        : [`${stepId}: ${leftOpenBy(past.via)}: and ${past.more} more`]),
    ],
  );
  const lines = [...ignoring, ...left];
  let quoted = shortRuns(lines.join('\n'));
  if (cut || quoted.length > room) quoted = `${quoted.slice(0, room)}\n${CUT}`;
  const fence = fenceAround(quoted);
  const leftovers =
    lines.length === 0 ? [] : [`## What the review left\n\n${fence}text\n${quoted}\n${fence}`];
  const body = [head, ...leftovers, ...closing].join('\n\n');
  return {
    title: oneLine === '' ? (order ?? 'Brewed by Foedrum') : oneLine.slice(0, MAX_TITLE),
    body: key === undefined ? body : markedBody(key, body),
    // Marked ready once its merge brief is posted.
    draft: true,
  };
};
