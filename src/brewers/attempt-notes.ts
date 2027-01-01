// What a person or the Barkeeper gave the batch, as inputs of an attempt: the answers to its
// questions, the notes of an answer or a rewind, and the decisions those answers and notes make.

import type { AttemptRef } from '../engine/attempt-key.ts';
import {
  type Batch,
  type Decision,
  type Fixing,
  inFixRound,
  inRewindRound,
  sinceRewind,
} from '../engine/fold.ts';
import { followsAnswer, followsResumedAnswer } from '../engine/session-resume.ts';
import { barkeepersVia, promptDecider, typedByBarkeeper } from '../engine/typed-by.ts';
import { bounded, MAX_ROUTE_INPUT_BYTES } from '../formats/input-text.ts';
import { findSecrets } from '../formats/secrets.ts';
import type { Surface } from '../schemas/events.ts';
import type { PromptInput } from './prompt.ts';

/**
 * What an attempt that starts a new session after an answer is told, before the answers: the
 * session that asked could not be got back, whether the answered attempt found none or a retry of
 * it starts fresh, so it starts again from the task tree's commit, without the asking run's commits
 * and changes; a fresh retry of an answered attempt that did resume it and failed says that
 * instead; none for an attempt no answer led to, and none for an interactive step, whose session
 * opens anew with the whole prompt.
 */
export function startsAgainOf(batch: Batch, ref: AttemptRef): PromptInput | undefined {
  const attempt = batch.steps.get(ref.stepId)?.attempts.get(ref.attempt);
  if (attempt?.phase === 'scheduled' || attempt?.interactiveSince !== undefined) return undefined;
  // One that took over the worktree has the asking run's commits and changes.
  if (attempt?.session?.workingCopyOf !== undefined) return undefined;
  if (!followsAnswer(batch, ref)) return undefined;
  const why = followsResumedAnswer(batch, ref)
    ? 'The run that asked the questions answered below was continued, and that attempt failed'
    : 'The run that asked the questions answered below could not be continued';
  return {
    source: { kind: 'starts-again', step: ref.stepId },
    text: `${why}: this attempt starts again from the task tree's commit, and the asking run's commits and changes are not there. Do again what its work needs, as the answers say.`,
  };
}

/**
 * The answers given to the questions of `stepId`, every round in order, as the in-doc of
 * an attempt that starts a new session; or only the latest round's, for an attempt that resumes
 * the session that holds the rounds before. None when nobody answered. A round's note follows its
 * answers. With `before`, only the rounds that answered an attempt earlier than it. A round a
 * `foedrum mash --override` cut is given to no attempt after the cut.
 */
export function answersOf(
  batch: Batch,
  stepId: string,
  rounds: 'every' | 'latest' = 'every',
  before = Infinity,
): PromptInput | undefined {
  const inputs = (batch.steps.get(stepId)?.inputs ?? []).filter(
    ({ attempt, cutAt }) => attempt < before && (cutAt === undefined || cutAt >= before),
  );
  const taken = rounds === 'every' ? inputs : inputs.slice(-1);
  const blocks = taken.flatMap(({ answers, note, via }) => {
    const barkeepers = typedByBarkeeper(via);
    return [
      ...answers.map(
        ({ q, answer }) => `Q: ${q}\nA: ${barkeepers ? brewersWords(answer) : answer}`,
      ),
      ...(note === undefined
        ? []
        : [`${noteHead(via)}:\n${noteText(barkeepers ? modelLines(note) : note, 'answer note')}`]),
    ];
  });
  if (blocks.length === 0) return undefined;
  return { name: 'answers', source: { kind: 'answers', step: stepId }, text: blocks.join('\n\n') };
}

/** What heads the note given with the answers of one round. */
const noteHead = (via: Surface): string => {
  if (via === 'barkeeper') return "The Barkeeper's note with these answers";
  return via === 'once'
    ? "The Barkeeper's note with these answers, typed on the engineer's word"
    : "A person's note with these answers";
};

/**
 * A person's note read line by line for what looks like a secret, a commit hash being none in
 * them as in a review's: its text with each such line left out, how many lines that was, and
 * whether a line with words is kept.
 */
export function readNote(note: string): { text: string; leftOut: number; hasWords: boolean } {
  let leftOut = 0;
  let hasWords = false;
  const lines = note.split(/\r?\n/).map((line) => {
    if (findSecrets(line, () => true).length > 0) {
      leftOut++;
      return leftOutLine;
    }
    hasWords ||= line.trim() !== '';
    return line;
  });
  return { text: lines.join('\n'), leftOut, hasWords };
}

/** A person's note as prompt text: its lines read as `readNote` does, cut to the route's limit. */
const noteText = (note: string, what: string): string =>
  bounded(readNote(note).text, MAX_ROUTE_INPUT_BYTES, what);

/**
 * What a person's fix answer to a findings stop sent attempt `ref` back for, when it scheduled the
 * round the attempt is in, a retry or answer of it included, and so is the attempt a resume
 * schedules in its place; none for another.
 */
export const fixedFor = (batch: Batch, ref: AttemptRef): Fixing | undefined => {
  return inFixRound(batch, ref.stepId, ref.attempt) ? batch.fixing : undefined;
};

/**
 * The note of the fix answer that scheduled the round attempt `ref` is in, else the note of the
 * latest rewind when `ref` is its attempt or a later one of its step, as one input of its own,
 * after the route's; none for another step, or when that rewind gave no note. A rewind's note
 * reaches every later attempt of its step until a later rewind.
 */
export function rewindNoteOf(batch: Batch, ref: AttemptRef): PromptInput | undefined {
  const { stepId, attempt } = ref;
  const answered = fixedFor(batch, ref)?.note;
  const rewind = sinceRewind(batch, stepId, attempt) ? batch.rewinds.at(-1) : undefined;
  const note = answered ?? rewind?.note;
  if (note === undefined) return undefined;
  const later = answered === undefined && !inRewindRound(batch, stepId, attempt);
  const via = answered === undefined ? rewind?.via : batch.fixing?.via;
  return {
    name: 'rewind',
    source: {
      kind: 'rewind',
      step: stepId,
      ...(later ? { later: true } : {}),
      ...barkeepersVia(via),
    },
    text: noteText(note, 'rewind note'),
  };
}

/**
 * A model's words in an input, read as `readNote` reads them: every line break a line feed, and a
 * further line that reads as the head or a part of an entry or of a note quoted, so that they
 * forge no person's words.
 */
const brewersWords = (text: string): string =>
  readNote(text.replace(/\r\n?|[\u2028\u2029]/g, '\n')).text.replace(
    /(?<=\n)(?=[^\S\n]*(?:Decision \d|Q:|Why it blocked:|A:|(?:A person|The Barkeeper)['’]s note))/g,
    '> ',
  );

/** As `brewersWords`, for words that start on a line of their own: the first line is quoted too. */
const modelLines = (text: string): string => brewersWords(`\n${text}`).slice(1);

/** An entry of the decisions list that takes a number: every one but a rewind with no note. */
type Numbered = Exclude<Decision, { how: 'rewind' }>;

export const isNumbered = (entry: Decision): entry is Numbered => entry.how !== 'rewind';

/**
 * How `entry` came, as its head says it, with who typed it, each step and the sign before an
 * attempt's number as the reader of the head shows them.
 */
export const cameAs = (
  entry: Numbered,
  who: string,
  step: (stepId: string) => string,
  numberSign: string,
): string => {
  switch (entry.how) {
    case 'answer':
      return `an answer by ${who} to ${step(entry.stepId)} ${numberSign}${entry.attempt}`;
    case 'answer-note':
      return `an answer's note by ${who}`;
    case 'rewind-note':
      return `a rewind's note by ${who} to ${step(entry.toStepId)}`;
  }
};

/**
 * What an entry of the decisions list says, each line read as `readNote` does; what the Barkeeper
 * typed is a model's, so it forges nothing either.
 */
const saidIn = (entry: Numbered): string => {
  const barkeepers = typedByBarkeeper(entry.via);
  if (entry.how !== 'answer') {
    return barkeepers ? modelLines(entry.note) : readNote(entry.note).text;
  }
  const answer = barkeepers ? brewersWords(entry.answer) : readNote(entry.answer).text;
  return `Q: ${brewersWords(entry.q)}\nWhy it blocked: ${brewersWords(entry.whyBlocking)}\nA: ${answer}`;
};

/**
 * Every decision a person gave the batch, in the order given and numbered, the newest marked, with
 * who typed it and how it came, as one input of its own after theirs: an answer to a brewer's
 * question with the question and why it blocked, the note of an answer, the note of a rewind. It
 * holds what the attempt also reads in another input, so that a newer decision never sits apart from
 * the older one it replaces. Past `MAX_ROUTE_INPUT_BYTES` the oldest whole decisions are left out and
 * counted.
 */
export function decisionsOf(batch: Batch): PromptInput | undefined {
  // A rewind with no note says nothing to a brewer and takes no number.
  const decisions = (batch.decisions ?? []).filter(isNumbered);
  const blocks = decisions.map((entry, at) => {
    const newest = at === decisions.length - 1 ? ', the newest' : '';
    const how = cameAs(entry, promptDecider(entry.by, entry.via), (stepId) => stepId, '#');
    return `Decision ${at + 1}${newest}, ${how}:\n${saidIn(entry)}`;
  });
  if (blocks.length === 0) return undefined;
  // The newest always stays, cut when it is past the limit alone; room is kept for the count.
  const room = MAX_ROUTE_INPUT_BYTES - DECISIONS_COUNT_BYTES;
  let kept = 1;
  let bytes = Buffer.byteLength(blocks.at(-1) ?? '', 'utf8');
  for (const block of blocks.slice(0, -1).reverse()) {
    bytes += Buffer.byteLength(block, 'utf8') + 2;
    if (bytes > room) break;
    kept++;
  }
  const left = blocks.length - kept;
  const shown = blocks.slice(left);
  const text = [
    ...(left === 0
      ? []
      : [
          `[left out: the ${left} oldest decisions, past the decisions' limit of ${MAX_ROUTE_INPUT_BYTES} bytes]`,
        ]),
    ...shown,
  ].join('\n\n');
  const barkeepers = decisions.some(({ via }) => via === 'barkeeper');
  return {
    name: 'decisions',
    source: { kind: 'decisions', ...(barkeepers ? { barkeeper: true } : {}) },
    text: bounded(text, MAX_ROUTE_INPUT_BYTES, 'decisions'),
  };
}

/** The most the line that counts the decisions left out takes, with the break after it. */
const DECISIONS_COUNT_BYTES = 120;

/**
 * The note a person gave the answer that chose proposals, as one input of its own for
 * the attempt of the step after the choice, and its retries and answered attempts; none for another
 * attempt, or when the answer had no note.
 */
export function answerNoteOf(batch: Batch, ref: AttemptRef): PromptInput | undefined {
  const { note, via, for: after } = batch.answerNote ?? {};
  if (note === undefined || after?.stepId !== ref.stepId || after.attempt !== ref.attempt) {
    return undefined;
  }
  return {
    name: 'answer-note',
    source: { kind: 'answer-note', step: ref.stepId, ...barkeepersVia(via) },
    text: noteText(note, 'answer note'),
  };
}

const leftOutLine = '[left out: a line that looks like a secret]';
