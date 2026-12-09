// What a command that records a person's note says about the lines the brewer will not see.

import { MAX_ROUTE_INPUT_BYTES, readNote } from './attempt-plan.ts';

const plural = (count: number): string => (count === 1 ? '1 line' : `${count} lines`);

/**
 * The warning for `note` as the brewer reads it (lines left out for looking like a secret, the note
 * cut for its length), or none when the brewer sees all of it. It never repeats a line it leaves out.
 */
export const noteWarning = (note: string): string | undefined => {
  const { text, leftOut, seen } = readNote(note);
  const warnings: string[] = [];
  if (leftOut > 0) {
    warnings.push(
      `${plural(leftOut)} of the note ${leftOut === 1 ? 'was' : 'were'} left out, because each looks like a secret (for example a long hexadecimal string): the brewer will not see ${leftOut === 1 ? 'it' : 'them'}.`,
    );
  }
  if (leftOut > 0 && !seen) {
    warnings.push('The brewer gets no note at all: reword it and give it again.');
  }
  if (Buffer.byteLength(text, 'utf8') > MAX_ROUTE_INPUT_BYTES) {
    warnings.push(
      `The note is too long (past ${MAX_ROUTE_INPUT_BYTES} bytes): it was cut, and the brewer will not see the rest.`,
    );
  }
  return warnings.length === 0 ? undefined : warnings.join('\n');
};
