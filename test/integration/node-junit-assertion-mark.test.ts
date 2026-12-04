// parseJunit under node's own JUnit reporter (ADR 0535): node types a failure by its kind, not by the
// error's name, so no failed test of its report is marked as an assertion and the red proof searches
// its text. This test fails when node starts to write the error's name, so that the ADR's table and
// the reader are looked at again.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { parseJunit } from '../../src/formats/junit.ts';
import type { TestReport } from '../../src/formats/test-report.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

describe('parseJunit on the JUnit node writes', () => {
  let dir: TempDir;
  let report: TestReport;
  before(() => {
    dir = makeTempDir('node-junit-assertion');
    writeFileSync(
      join(dir.path, 'a.test.mjs'),
      [
        "import assert from 'node:assert/strict';",
        "import { it } from 'node:test';",
        "it('matches', () => assert.match('x', /y/));",
        '',
      ].join('\n'),
    );
    const run = spawnSync(
      process.execPath,
      ['--test', '--test-reporter=junit', '--test-reporter-destination=stdout', 'a.test.mjs'],
      // Without NODE_TEST_CONTEXT, which would make the child skip its files as a nested run.
      {
        cwd: dir.path,
        encoding: 'utf8',
        timeout: 60_000,
        env: { ...process.env, NODE_TEST_CONTEXT: undefined },
      },
    );
    assert.equal(run.error, undefined);
    const parsed = parseJunit(run.stdout);
    assert.ok(parsed.readable, parsed.readable ? '' : parsed.reason);
    report = parsed.report;
  });
  after(() => dir.remove());

  it('marks no failed assertion, whose text the red proof then searches', () => {
    const failed = report.tests.find(({ name }) => name === 'matches');
    assert.equal(failed?.result, 'failed');
    assert.equal(failed?.assertion, undefined);
  });
});
