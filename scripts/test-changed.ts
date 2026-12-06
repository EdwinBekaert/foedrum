// `node scripts/test-changed.ts --base <commit>`: runs the test files closest to the change since
// the commit, not the whole chain npm run check -- --base follows (ADR 0540), with a TAP report in
// .foedrum/tmp/test-report.tap and LCOV in .foedrum/tmp/coverage.lcov: a check step's testChanged
// line (ADR 0513, ADR 0242).
// The choice is planTestChanged's (scripts/test-changed/core.ts); this only wires it. After the run it
// prints the changed lines no test ran (untestedReport, ADR 0541); the exit code is the run's.

import type { Affected, Reach } from './affected-tests/core.ts';
import type { ChangeOptions } from './affected-tests.ts';

/**
 * The test files the change since a commit reaches in the checkout at `cwd`, at the reach
 * planTestChanged asks for; a change that cannot be read runs every test file, as npm run check
 * does.
 */
export const changedTestsIn =
  (cwd: string) =>
  async (base: string, reach: Reach): Promise<Affected> => {
    const { inCheckout } = await import('./affected-tests.ts');
    return changedTestsFrom(inCheckout, cwd, base, reach);
  };

/**
 * changedTestsIn with the git and file reads `checkout` gives for `cwd`, so a test can answer them.
 */
export const changedTestsFrom = async (
  checkout: (cwd: string) => Promise<ChangeOptions>,
  cwd: string,
  base: string,
  reach: Reach,
): Promise<Affected> => {
  const { affectedByChange } = await import('./affected-tests.ts');
  const { affectedOrAll } = await import('./check.ts');
  return affectedOrAll(async () =>
    affectedByChange({ ...(await checkout(cwd)), base }, undefined, reach),
  );
};

if (import.meta.main) {
  const { spawn } = await import('node:child_process');
  const { mkdir, readFile, writeFile } = await import('node:fs/promises');
  const { dirname } = await import('node:path');
  const { LCOV_REPORT, TAP_REPORT, baseOf, planTestChanged, untestedReport } = await import(
    './test-changed/core.ts'
  );
  const { runGit } = await import('../src/workspace/git.ts');
  const argv = process.argv.slice(2);
  const plan = await planTestChanged(argv, changedTestsIn(process.cwd()));
  if (plan.kind === 'empty') {
    await mkdir(dirname(TAP_REPORT), { recursive: true });
    await writeFile(TAP_REPORT, plan.tap);
    await writeFile(LCOV_REPORT, plan.lcov);
    process.stdout.write(plan.says);
  } else {
    process.exitCode = await new Promise<number>((resolve, reject) => {
      const child = spawn(process.execPath, plan.args, { stdio: 'inherit' });
      child.on('error', reject);
      child.on('close', (code) => resolve(code ?? 1));
    });
  }
  // The lines the change added that the run's LCOV shows no test ran (ADR 0541); the exit code stays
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
