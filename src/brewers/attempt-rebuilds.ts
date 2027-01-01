// A finished attempt's inputs made again from its batch as it stood when it started, and a prove
// attempt's: those inputs with the proposal it proves.

import type { AttemptRef } from '../engine/attempt-key.ts';
import { type Attempt, type Batch, type Proof, type Step, startAt } from '../engine/fold.ts';
import { ranIn } from '../engine/ran-in.ts';
import type { RecipeChoice, StepBrewer } from '../engine/recipe-files.ts';
import {
  commentsReadBefore,
  commentsReadBy,
  highestHeard,
  startedBy,
} from '../engine/session-resume.ts';
import { PathSafeId } from '../schemas/ids.ts';
import type { Lesson } from '../schemas/lesson.ts';
import { RecipeGuidance } from '../schemas/recipe.ts';
import { batchReadBy } from './attempt-held.ts';
import type { createHouseYeastReads } from './attempt-house-yeast.ts';
import type { createInputsFor } from './attempt-input-list.ts';
import { answersOf } from './attempt-notes.ts';
import type { AttemptPlansOptions } from './attempt-plans-options.ts';
import { changeStart } from './attempt-rounds.ts';
import { proposalInput } from './house-yeast.ts';

type StartedAttempt = Exclude<Attempt, { phase: 'scheduled' }>;

/**
 * `batch` as it stood when `original` started: an attempt that finished by then stays as it ended,
 * one that had started and not finished, `original` among them, is a started attempt, and one
 * that started later is gone, so a reader of a step's latest attempt finds what the original did.
 * The commits the batch started at are those of the attempts that are left, as the fold takes them.
 */
const asOfStart = (batch: Batch, original: StartedAttempt): Batch => {
  const { starts: _starts, ...unstarted } = batch;
  const at = Date.parse(original.startedAt);
  const asOf = (attempt: Attempt): Attempt[] => {
    if (attempt.phase === 'scheduled' || Date.parse(attempt.startedAt) > at) return [];
    if (
      attempt.phase === 'started' ||
      (attempt !== original && Date.parse(attempt.finishedAt) <= at)
    ) {
      return [attempt];
    }
    // Its end is not yet: what the phase `started` never holds stays unread behind the phase.
    const { finishedAt: _, outcome: __, ...ran } = attempt;
    return [{ ...ran, phase: 'started' }];
  };
  const steps = new Map<string, Step>(
    [...batch.steps].map(([id, step]) => [
      id,
      {
        ...step,
        attempts: new Map(
          [...step.attempts.values()].flatMap((attempt) =>
            asOf(attempt).map((each) => [each.attempt, each] as const),
          ),
        ),
      },
    ]),
  );
  // A prove attempt starts where its source did: it is no start of the batch.
  const ran = (batch.path ?? []).flatMap(({ stepId, attempt }) => {
    const step = steps.get(stepId);
    const each = step?.attempts.get(attempt);
    return step === undefined || each === undefined || each.proof !== undefined
      ? []
      : [{ step, each }];
  });
  // The first attempt that started in a repository sets its start; the first that succeeded, in
  // the order the finishes came, replaces it.
  const startedAt = (current: Batch, step: Step, each: Attempt, succeeded: boolean) => {
    const worktree = ranIn(step, each)?.worktree;
    return worktree === undefined ? current : startAt(current, worktree, succeeded);
  };
  const started = ran.reduce<Batch>(
    (current, { step, each }) => startedAt(current, step, each, false),
    { ...unstarted, steps },
  );
  return ran
    .flatMap(({ step, each }) =>
      each.phase === 'finished' && each.outcome.kind === 'succeeded' ? [{ step, each }] : [],
    )
    .sort((a, b) => Date.parse(a.each.finishedAt) - Date.parse(b.each.finishedAt))
    .reduce<Batch>((current, { step, each }) => startedAt(current, step, each, true), started);
};

type RuleLesson = Extract<Lesson, { kind: 'rule' }>;
type GuidanceLesson = Extract<Lesson, { kind: 'guidance' }>;

/**
 * `choices` with the line `field` of the recipe `recipe` the guidance change `change` is to said as
 * its text, as the Innkeeper's proof reads it. A recipe the Innkeeper is not offered, or a text no
 * line of a recipe's guidance may hold, fails the plan: the proof would else run the live guidance.
 */
const withGuidance = (
  choices: readonly RecipeChoice[] = [],
  { id, recipe, field, text }: GuidanceLesson,
): RecipeChoice[] => {
  if (!choices.some(({ name }) => name === recipe)) {
    throw new Error(
      `the guidance change "${id}" is for the recipe "${recipe}", which the Innkeeper is not offered`,
    );
  }
  const line = RecipeGuidance.shape[field].safeParse(text);
  if (!line.success) {
    throw new Error(
      `the guidance change "${id}" is no line of a recipe's guidance: ${line.error.issues.map(({ message }) => message).join('; ')}`,
    );
  }
  return choices.map((choice) =>
    choice.name === recipe
      ? { ...choice, guidance: { ...choice.guidance, [field]: text } }
      : choice,
  );
};

export function createRebuilds(
  options: Pick<AttemptPlansOptions, 'state' | 'houseYeast' | 'brewers' | 'repositories'>,
  {
    brewerOf,
    inputsFor,
    stepRulesFor,
  }: { brewerOf: (ref: AttemptRef) => StepBrewer | undefined } & Pick<
    ReturnType<typeof createInputsFor>,
    'inputsFor'
  > &
    ReturnType<typeof createHouseYeastReads>,
) {
  const { state } = options;

  /**
   * The inputs a finished attempt read, made again where something still holds them, with the batch
   * as it stood when it started, the brewer and the worktree they were made for. A resumed attempt is made again from the first
   * attempt of its session, which made or took over its worktree, with the answers and the comments
   * its session was given up to it. `proofTree` is the worktree of a prove attempt, which reads the
   * files the original read at its commit and makes the house-yeast rules a step reads; with none,
   * a step that reads rules is refused. `approvedUpTo` is what a continue approved for that proof.
   */
  const rebuilt = async (
    ref: AttemptRef,
    proofTree?: string,
    change?: GuidanceLesson,
    approvedUpTo?: string,
  ) => {
    const batch = state().batches.get(ref.batchId);
    const step = batch?.steps.get(ref.stepId);
    const first = startedBy(batch, ref);
    const began = step?.attempts.get(first.attempt);
    // A deadline or a stall may have stopped the attempt that began the session before it finished.
    const original =
      began?.phase === 'finished' ||
      (first.attempt !== ref.attempt && began?.phase === 'started' && began.limitStopped === true)
        ? began
        : undefined;
    const found = brewerOf(first);
    const session = original?.session;
    // A Brewery order's attempt ran in a folder of checkouts, of every repository and of none its own.
    const checkouts = original?.checkouts;
    // Its own, or the one it took over.
    const own = original && step ? ranIn(step, original)?.worktree : undefined;
    const worktree =
      own ??
      (checkouts === undefined || session === undefined ? undefined : { path: session.worktree });
    if (
      batch === undefined ||
      original === undefined ||
      found === undefined ||
      worktree === undefined
    ) {
      throw new Error(
        `attempt ${ref.stepId}#${ref.attempt} of batch ${ref.batchId} is no finished attempt of a brewer's step that made its own worktree`,
      );
    }
    // Only a prove attempt makes the rules again.
    if (found.brewer.houseYeast && proofTree === undefined) {
      throw new Error(
        `the brewer "${found.brewer.name}" gets inputs the engine adds to its list (the Brewery's rules), which a rebuild cannot make as they were`,
      );
    }
    const atStart = asOfStart(batch, original);
    const { inputs, expected } = await inputsFor(
      atStart,
      first,
      change === undefined ? found : { ...found, choices: withGuidance(found.choices, change) },
      proofTree === undefined ? worktree : { ...worktree, path: proofTree },
      checkouts,
      {
        startedAt: Date.parse(original.startedAt),
        until: highestHeard(commentsReadBy(batch, ref)),
        heardBefore: commentsReadBefore(batch, ref),
        maps: original.read?.maps ?? [],
        tip: original.phase === 'finished' ? original.tip : undefined,
        approvedUpTo,
      },
    );
    // The answers a person gave before the source are the one engine-added input a rebuild makes
    // again: the notes of a retry or a route are not.
    const readable = batchReadBy(found, state(), batch, options.brewers, options.repositories);
    const answers = answersOf(readable, ref.stepId, 'every', ref.attempt);
    return {
      inputs: answers === undefined ? inputs : [...inputs, answers],
      atStart,
      found,
      own,
      expected,
    };
  };

  /**
   * The inputs of a prove attempt: those the attempt it proves read, made again; the rules that
   * attempt was given, read at the start its batch's change had when it started; and the proposal,
   * as its list's lesson says it, which no person accepted yet and no file holds: a rule as an input
   * of its own, a guidance change as the one line it changes in the recipes input. `approvedUpTo` is
   * what a person's continue approved of the source's issue for this proof alone.
   */
  const proofInputs = async (
    batch: Batch,
    { proposal, source }: Proof,
    worktree: string,
    approvedUpTo: string | undefined,
  ): Promise<Awaited<ReturnType<typeof inputsFor>>> => {
    // The id names the rule's file in the prompt: it must be a path segment.
    const lesson = [...batch.steps.values()]
      .flatMap(({ attempts }) => [...attempts.values()])
      .flatMap((each) =>
        each.phase === 'finished' && each.outcome.kind === 'needs_input'
          ? each.outcome.questions.flatMap(({ lessons = [] }) => lessons)
          : [],
      )
      .findLast(
        (each): each is RuleLesson | GuidanceLesson =>
          (each.kind === 'rule' || each.kind === 'guidance') &&
          each.id === proposal &&
          PathSafeId.safeParse(each.id).success,
      );
    if (lesson === undefined) {
      throw new Error(
        `the proposal "${proposal}" is no rule or guidance change among the lessons of its list, or its id is no path segment`,
      );
    }
    const ran = await rebuilt(
      { batchId: source.batch, stepId: source.step, attempt: source.attempt },
      worktree,
      lesson.kind === 'guidance' ? lesson : undefined,
      approvedUpTo,
    );
    // A brewer with no lens writes the change: it follows every lens's rules.
    const rules = (await stepRulesFor(
      ran.found,
      ran.own,
      ({ repo }) => changeStart(ran.atStart, repo),
      [],
      options.houseYeast,
      ran.expected,
    )) ?? { inputs: [], record: { selected: [], cut: [] } };
    const rule =
      lesson.kind === 'rule'
        ? {
            inputs: [proposalInput(lesson.id, lesson.ruleKind, lesson.text, lesson.because)],
            selected: [lesson.id],
          }
        : { inputs: [], selected: [] };
    return {
      inputs: [...ran.inputs, ...rules.inputs, ...rule.inputs],
      houseYeast: { ...rules.record, selected: [...rules.record.selected, ...rule.selected] },
    };
  };

  return { rebuilt, proofInputs };
}
