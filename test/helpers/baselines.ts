// The unmutated runs of a Brett attempt (#1816): the engine's baseline run of each set of test
// files, which `step.finished`, the attempt's end and a folded attempt hold as `baselines`, one
// record of how long it took for each. The schemas do not hold the field yet, so a test sets and
// reads it through these, and the typecheck passes before and after they do.

/** One baseline run of a Brett attempt: how long it took, in milliseconds. */
export interface BaselineRecord {
  durationMs: number;
}

/** A baseline run that took `durationMs`. */
export const baselineRecord = (durationMs: number): BaselineRecord => ({ durationMs });

/** `fields` with the baseline runs `baselines` recorded beside them. */
export const withBaselines = <Fields extends object>(
  fields: Fields,
  baselines: readonly BaselineRecord[],
): Fields => ({ ...fields, baselines }) as Fields;

/** The baseline runs `recorded` (an attempt's end, a folded attempt or an event) holds, if any. */
export const baselinesOf = (recorded: object | undefined): readonly BaselineRecord[] | undefined =>
  (recorded as { baselines?: readonly BaselineRecord[] } | undefined)?.baselines;
