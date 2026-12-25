// What a command that records a person's note says about the lines the brewer will not see.

import { MAX_ROUTE_INPUT_BYTES } from '../formats/input-text.ts';
import { readNote } from './attempt-notes.ts';

/**
 * The warning for `note` as the brewer reads it (lines left out for looking like a secret, the note
 * cut for its length), or none when the brewer sees all of it. It never repeats a left-out line.
 */
export const noteWarning = (note: string): string | undefined => {
  const { text, leftOut, hasWords } = readNote(note);
  const warnings: string[] = [];
  if (leftOut > 0) {
    const [lines, looks, it] =
      leftOut === 1 ? ['1 line', 'looks', 'it'] : [`${leftOut} lines`, 'look', 'them'];
    const none = hasWords ? '' : ' The brewer gets no note at all: reword it to give one.';
    warnings.push(
      `${lines} of the note ${looks} like a secret and ${leftOut === 1 ? 'was' : 'were'} left out, so the brewer will not see ${it}.${none}`,
    );
  }
  if (Buffer.byteLength(text, 'utf8') > MAX_ROUTE_INPUT_BYTES) {
    warnings.push(
      `The note is too long: it was cut at ${MAX_ROUTE_INPUT_BYTES} bytes, so the brewer will not see the rest.`,
    );
  }
  return warnings.length === 0 ? undefined : warnings.join('\n');
};
