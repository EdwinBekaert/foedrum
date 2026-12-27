// The version a tool's command prints, and whether it comes before the one Foedrum needs.

/** The first dotted number a version command printed; `undefined` when it failed. */
export const printedVersion = (
  run: { exitCode: number | null; output: string } | undefined,
): string | undefined => (run?.exitCode === 0 ? /\d+(?:\.\d+)+/.exec(run.output)?.[0] : undefined);

/** Whether the dotted version `version` comes before `least`. */
export const isBefore = (version: string, least: readonly number[]): boolean => {
  const parts = version.split('.').map(Number);
  for (const [i, want] of least.entries()) {
    const have = parts[i] ?? 0;
    if (have !== want) return have < want;
  }
  return false;
};
