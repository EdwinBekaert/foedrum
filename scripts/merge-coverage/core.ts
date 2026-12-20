// What `node scripts/merge-coverage.ts` does: the step of npm run check that runs once every test
// run has ended. It merges the LCOV reports of the unit shards and of the property and chaos run
// into one report, and in CI's full run holds that report to npm test's coverage thresholds.

export interface MergeCoverageOptions {
  /** The step's arguments after the script's path, as checkSteps gives them. */
  argv: string[];
  /** The checkout, which the reports' paths are relative to. */
  root: string;
  /** Reads a report; it rejects for one that is not there. */
  read: (path: string) => Promise<string>;
  /** Writes the merged LCOV. */
  save: (path: string, text: string) => Promise<void>;
  write: (text: string) => void;
}

/** Resolves to the exit code. */
export const mergeCoverage = async (_options: MergeCoverageOptions): Promise<number> => {
  throw new Error('not implemented');
};
