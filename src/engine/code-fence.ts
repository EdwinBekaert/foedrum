// How long the backticks that open and close code are, so none inside it can end it.

/** The length of the longest run of backticks in `text`; 0 with none. */
export const longestBacktickRun = (text: string): number =>
  // Folded, not spread into `Math.max`: a text can hold more runs than one call takes arguments.
  [...text.matchAll(/`+/g)].reduce((most, [run]) => Math.max(most, run.length), 0);

/** A fence longer than any run of backticks in `text`. */
export const fenceAround = (text: string): string =>
  '`'.repeat(Math.max(3, longestBacktickRun(text) + 1));
