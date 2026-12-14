// `node scripts/test-changed.ts --base <commit> [--merged <commit>]`: runs the test files closest
// to the change since the commit, the files only main changed since then left out when --merged
// names the base the tip holds, not the whole chain npm run check -- --base follows, with a TAP
// report in .foedrum/tmp/test-report.tap and LCOV in .foedrum/tmp/coverage.lcov: a check step's
// testChanged line (docs/design/checks/check-steps.md).
// The choice is planTestChanged's (scripts/test-changed/core.ts); this only wires it. After the run
// it prints the changed lines no test ran (untestedReport); the exit code is the run's. In a brewer's
// session the run waits for a check slot first (src/cli/test-run-gate.ts).

import type { Affected, Reach } from './affected-tests/core.ts';
import type { ChangeOptions } from './affected-tests.ts';
import { affectedOrAll, realCheckout } from './check.ts';

/**
 * The test files the change since a commit reaches in the checkout at `cwd`, at the reach
 * planTestChanged asks for; a change that cannot be read runs every test file, as npm run check
 * does. `checkout` gives the git and file reads, so a test can answer them.
 */
export const changedTestsFrom = async (
  checkout: (cwd: string) => Promise<ChangeOptions>,
  cwd: string,
  base: string,
  reach: Reach,
  merged?: string,
): Promise<Affected> => {
  const { affectedByChange } = await import('./affected-tests.ts');
  return affectedOrAll(async () =>
    affectedByChange({ ...(await checkout(cwd)), base, ...(merged && { merged }) }, reach),
  );
};

/** `changedTestsFrom` for the checkout at `cwd`, in the shape planTestChanged takes. */
export const changedTestsIn =
  (cwd: string, checkout = realCheckout) =>
  (base: string, reach: Reach, merged?: string): Promise<Affected> =>
    changedTestsFrom(checkout, cwd, base, reach, merged);

if (import.meta.main) {
  const { spawn } = await import('node:child_process');
  const { mkdir, readFile, writeFile } = await import('node:fs/promises');
  const { dirname } = await import('node:path');
  const { LCOV_REPORT, TAP_REPORT, baseOf, planTestChanged, untestedReport } = await import(
    './test-changed/core.ts'
  );
  const { runGit } = await import('../src/workspace/git.ts');
  const { gateTestRun, realTestRunGate } = await import('../src/cli/test-run-gate.ts');
  const argv = process.argv.slice(2);
  const plan = await planTestChanged(argv, changedTestsIn(process.cwd()));
  if (plan.kind === 'empty') {
    await mkdir(dirname(TAP_REPORT), { recursive: true });
    await writeFile(TAP_REPORT, plan.tap);
    await writeFile(LCOV_REPORT, plan.lcov);
    process.stdout.write(plan.says);
  } else {
    process.stdout.write(plan.says);
    // A brewer's session holds a check slot while it runs the tests (ADR 1788).
    const release = await gateTestRun(process.env, realTestRunGate);
    try {
      process.exitCode = await new Promise<number>((resolve, reject) => {
        const child = spawn(process.execPath, plan.args, { stdio: 'inherit' });
        child.on('error', reject);
        child.on('close', (code) => resolve(code ?? 1));
      });
    } finally {
      release();
    }
  }
  // The lines the change added that the run's LCOV shows no test ran; the exit code stays
  // the run's, and green is the gate.
  process.stdout.write(
    await untestedReport({
      base: baseOf(argv),
      root: process.cwd(),
      git: (args) => runGit(process.cwd(), args),
      readLcov: () => readFile(LCOV_REPORT, 'utf8'),
    }),
  );
}
