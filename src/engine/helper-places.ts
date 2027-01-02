// The places of the helpers that run at once. Each helper is a process of its own, so a place is
// held with `takeFileLock` on its file in the work root, which the operating system releases when
// that process dies.

/** The lock file of place `place` in the work root, counted from 0 up to the limit of helpers. */
export const helperPlacePath = (_workRoot: string, _place: number): string => {
  throw new Error('not implemented');
};
