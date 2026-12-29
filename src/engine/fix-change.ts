// What of its change keeps a small fix from being pushed: text a model reads, which is measured
// before it merges, or more changed lines than the limit (docs/design/humans/commands.md).

/** A file of the change and the lines it changes there. */
export interface ChangedFile {
  path: string;
  lines: number;
}

/** Why the change of a fix is not pushed, or undefined when nothing in it keeps it. */
export const fixChangeRefusal = (
  _changed: readonly ChangedFile[],
  _limit: number,
): string | undefined => {
  throw new Error('not implemented');
};
