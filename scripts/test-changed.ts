// `node scripts/test-changed.ts --base <commit>`: runs the test files the change since the commit
// reaches, as npm run check -- --base picks them, with a TAP report in .foedrum/tmp/test-report.tap
// and LCOV in .foedrum/tmp/coverage.lcov: a check step's testChanged line (ADR 0513, ADR 0242).
// The choice is planTestChanged's (scripts/test-changed/core.ts); this only wires it.

if (import.meta.main) {
  const { spawn } = await import('node:child_process');
  const { mkdir, writeFile } = await import('node:fs/promises');
  const { dirname } = await import('node:path');
  const { affectedInCheckout } = await import('./affected-tests.ts');
  const { affectedOrAll } = await import('./check.ts');
  const { LCOV_REPORT, TAP_REPORT, planTestChanged } = await import('./test-changed/core.ts');
  const cwd = process.cwd();
  // A change that cannot be read runs every test file, as npm run check does.
  const plan = await planTestChanged(process.argv.slice(2), (base, reach) =>
    affectedOrAll(() => affectedInCheckout(cwd, base, reach)),
  );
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
