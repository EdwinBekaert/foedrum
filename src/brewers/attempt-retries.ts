// What a retry is told of the attempt before it: why it failed, what the commit scan named, or
// what the Gauger did after a guard hand-over.

import type { AttemptRef } from '../engine/attempt-key.ts';
import { type Batch, roundRouteOf } from '../engine/fold.ts';
import { refusedByGuard } from '../engine/guard-refusal.ts';
import { lostToStoppedDriver } from '../engine/lost-reason.ts';
import { ranIn } from '../engine/ran-in.ts';
import { ATTRIBUTION_KIND, ATTRIBUTION_ONLY } from '../formats/commit-scan.ts';
import { OutDocSummary } from '../schemas/out-doc.ts';
import { bounded, MAX_ROUTE_INPUT_BYTES, unlessSecret } from './input-text.ts';
import type { PromptInput } from './prompt.ts';

/** The attempt before `ref`, when `ref` is a retry of it and it failed. */
function failedBefore(batch: Batch, ref: AttemptRef) {
  const step = batch.steps.get(ref.stepId);
  if (step?.attempts.get(ref.attempt)?.retry !== true) return undefined;
  const before = step.attempts.get(ref.attempt - 1);
  if (before?.phase !== 'finished' || before.outcome.kind !== 'failed') return undefined;
  return { attempt: before.attempt, outcome: before.outcome, finishedAt: before.finishedAt };
}

const credentialRuleAdvice =
  'A credential assignment is the word password, passwd, token or secret, then an equals sign or a colon, then a quoted value without spaces or a bare value that holds a digit; prose after a colon is not one. Write that line another way, so that no such value follows the word.';

const secretAdvice =
  "Write what the scan named so that it does not look like a secret: build a key-shaped value, such as a test fixture, at run time (['ghp', 'x'].join('_')), never as a literal.";

const attributionAdvice =
  'Leave each tool attribution line out of the commit message: no trailer or footer credits a tool or model as an author.';

/**
 * What a retry is told when the commit scan failed the attempt before it: its reason,
 * and how to write what it named, by kind; none for any other attempt.
 */
export function scanRetryOf(batch: Batch, ref: AttemptRef): PromptInput | undefined {
  const before = failedBefore(batch, ref);
  if (before === undefined) return undefined;
  const { reason, secrets } = before.outcome;
  if (secrets !== true) return undefined;
  // Engine text naming commit, kind and place only, but a path can still look like a secret.
  const said = unlessSecret(reason);
  const name = `${ref.stepId}#${before.attempt}`;
  const attributionOnly = said.startsWith(ATTRIBUTION_ONLY);
  return {
    source: { kind: 'scan', step: ref.stepId, attempt: before.attempt },
    text: [
      `The ${attributionOnly ? 'commit' : 'secret'} scan failed the attempt before this one, ${name}: ${said}`,
      `This attempt starts where that one started, without its commits. ${attributionOnly ? attributionAdvice : secretAdvice}`,
      ...(!attributionOnly && said.includes(ATTRIBUTION_KIND) ? [attributionAdvice] : []),
      ...(said.includes('credential assignment') ? [credentialRuleAdvice] : []),
    ].join('\n\n'),
  };
}

/**
 * What a retry is told when the attempt before it failed: that attempt's reason; none
 * for any other attempt, nor a retry after the secret scan, a turn overrun or a stopped driver,
 * which have their own words or none, as nothing failed.
 */
export function retryInputOf(batch: Batch, ref: AttemptRef): PromptInput | undefined {
  const before = failedBefore(batch, ref);
  if (before === undefined) return undefined;
  const { reason, secrets, overran } = before.outcome;
  if (secrets === true || overran !== undefined || lostToStoppedDriver(before.outcome)) {
    return undefined;
  }
  // The engine's text, which can quote what the brewer wrote.
  const said = unlessSecret(reason);
  const text =
    handBackInputOf(batch, ref) !== undefined
      ? `The attempt before this one, ${ref.stepId}#${before.attempt}, was handed over to the Gauger. This is the reason for the hand-over, not a list of lines to restore: ${said}`
      : `The attempt before this one, ${ref.stepId}#${before.attempt}, failed: ${said}`;
  return {
    name: 'retry',
    source: { kind: 'retry', step: ref.stepId, attempt: before.attempt },
    text: bounded(text, MAX_ROUTE_INPUT_BYTES, 'retry input'),
  };
}

/**
 * What the retry of a guard hand-over is told of the Gauger's round in between: its step and
 * attempt, its commit and its out doc's summary, and that the lines the refusal named are now the
 * Gauger's to keep; none for any other attempt.
 */
export function handBackInputOf(batch: Batch, ref: AttemptRef): PromptInput | undefined {
  const before = failedBefore(batch, ref);
  if (before === undefined || !refusedByGuard(before.outcome)) return undefined;
  const round = gaugerRoundOf(batch, ref.stepId, before.finishedAt);
  if (round === undefined) return undefined;
  // The Gauger's out doc is model text.
  const text = [
    `The tests guard refused the attempt before this one, ${ref.stepId}#${before.attempt}, and the Gauger's round ${round.step}#${round.attempt} took over: it committed ${round.tip}. Its summary: ${unlessSecret(round.summary)}`,
    "The lines of the tests the refusal named are now the Gauger's. Keep them as they are at the start of this attempt; do not put the old lines back.",
  ].join('\n\n');
  return {
    source: { kind: 'hand-back', step: ref.stepId, gauger: round.step, attempt: round.attempt },
    text: bounded(text, MAX_ROUTE_INPUT_BYTES, 'hand-back input'),
  };
}

/**
 * The latest round that succeeded on a commit after a failed route from `refused` sent it, started
 * once the attempt of `refused` that ended at `refusedAt` was over: the Gauger's round of that
 * attempt's guard hand-over, never one an attempt before it had.
 */
function gaugerRoundOf(batch: Batch, refused: string, refusedAt: string) {
  let latest: { step: string; attempt: number; tip: string; summary: string } | undefined;
  for (const step of batch.steps.values()) {
    for (const each of step.attempts.values()) {
      if (each.phase !== 'finished' || each.outcome.kind !== 'succeeded') continue;
      const route = roundRouteOf(step, each.attempt);
      const out = OutDocSummary.safeParse(each.outcome.output);
      if (
        route?.from === refused &&
        route.why === 'failed' &&
        each.startedAt >= refusedAt &&
        each.tip !== undefined &&
        // A success records its tip even when it made no commit.
        each.tip !== ranIn(step, each)?.worktree.commit &&
        out.success
      ) {
        latest = { step: step.id, attempt: each.attempt, tip: each.tip, summary: out.data.summary };
      }
    }
  }
  return latest;
}
