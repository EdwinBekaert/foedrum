// `node scripts/test-changed.ts --base <commit>`: runs the test files closest to the change since
// the commit, not the whole chain npm run check -- --base follows (ADR 0540), with a TAP report in
// .foedrum/tmp/test-report.tap and LCOV in .foedrum/tmp/coverage.lcov: a check step's testChanged
// line (ADR 0513, ADR 0242).
// The choice is planTestChanged's (scripts/test-changed/core.ts); this only wires it.

import type { Affected, Reach } from './affected-tests/core.ts';

/**
 * The test files the change since a commit reaches in the checkout at `cwd`, at the reach
 * planTestChanged asks for; a change that cannot be read runs every test file, as npm run check
 * does.
 */
export const changedTestsIn =
  (cwd: string) =>
  async (base: string, reach: Reach): Promise<Affected> => {
    const { affectedInCheckout } = await import('./affected-tests.ts');
    const { affectedOrAll } = await import('./check.ts');
    return affectedOrAll(() => affectedInCheckout(cwd, base, reach));
  };

if (import.meta.main) {
  const { spawn } = await import('node:child_process');
  const { mkdir, writeFile } = await import('node:fs/promises');
  const { dirname } = await import('node:path');
  const { LCOV_REPORT, TAP_REPORT, planTestChanged } = await import('./test-changed/core.ts');
  const plan = await planTestChanged(process.argv.slice(2), changedTestsIn(process.cwd()));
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
}
