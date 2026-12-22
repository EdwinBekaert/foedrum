// The Decisions section of the status comment: every decision of the batch and every rewind in the
// order given, with who typed it as the events recorded it (docs/design/humans/github.md).

import { readNote } from '../brewers/attempt-notes.ts';
import { code, longest } from './comment-text.ts';
import type { Batch, Decision } from './fold.ts';
import { plainWithin } from './plain-within.ts';

/** How many entries the section shows, the newest; the older ones are counted. */
const MOST_SHOWN = 20;
/** How long the words of one entry are, after escaping: a longer text ends in `…`. */
const MOST_WORDS = 600;

/** A text of an entry, each line read for a secret as a note is, as one escaped, cut line. */
const wordsOf = (text: string, most = MOST_WORDS): string => plainWithin(readNote(text).text, most);

/** A question takes at most half of the words, so that a long one never hides the answer. */
const answerWords = (q: string, answer: string): string => {
  const asked = wordsOf(q, MOST_WORDS / 2);
  return `Q: ${asked} A: ${wordsOf(answer, MOST_WORDS - asked.length)}`;
};

/** The line of `entry`, which `number` names unless it is a rewind with no note. */
const entryLine = (entry: Decision, number: number): string => {
  const who = plainWithin(entry.by, longest);
  switch (entry.how) {
    case 'answer':
      return `- Decision ${number}, an answer by ${who} to ${code(entry.stepId)} \\#${entry.attempt}: ${answerWords(entry.q, entry.answer)}`;
    case 'answer-note':
      return `- Decision ${number}, an answer's note by ${who}: ${wordsOf(entry.note)}`;
    case 'rewind-note':
      return `- Decision ${number}, a rewind's note by ${who} to ${code(entry.toStepId)}: ${wordsOf(entry.note)}`;
    case 'rewind':
      return `- rewound to ${code(entry.toStepId)} by ${who}`;
  }
};

/**
 * The section's lines, none while the batch has no entry: the newest `MOST_SHOWN` entries after a
 * line that counts the older ones. A rewind with no note takes no number, as it takes none on the
 * decisions list a brewer reads.
 */
export const decisionLines = (batch: Batch): string[] => {
  const entries = batch.decisions ?? [];
  if (entries.length === 0) return [];
  let numbered = 0;
  const lines = entries.map((entry) => {
    if (entry.how !== 'rewind') numbered++;
    return entryLine(entry, numbered);
  });
  const older = Math.max(0, lines.length - MOST_SHOWN);
  return [
    '**Decisions**',
    ...(older === 0 ? [] : [`- and ${older} older entries not shown`]),
    ...lines.slice(older),
  ];
};
