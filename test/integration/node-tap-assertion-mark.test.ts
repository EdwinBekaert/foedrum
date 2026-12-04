// parseTap under the real node:test runner (ADR 0535): the unit tests feed it TAP written by hand,
// so this test checks that node still writes a failed assertion's `code: 'ERR_ASSERTION'` as a key of
// the test's own diagnostic block, and that a failure of another code, or of a file that fails to
// load, is not marked.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { parseTap } from '../../src/formats/tap.ts';
import type { TestReport } from '../../src/formats/test-report.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

describe('parseTap on the TAP node writes', () => {
  let dir: TempDir;
  let report: TestReport;
  before(() => {
    dir = makeTempDir('node-tap-assertion');
    writeFileSync(
      join(dir.path, 'a.test.mjs'),
      [
        "import assert from 'node:assert/strict';",
        "import { it } from 'node:test';",
        "it('matches', () => assert.match('x', /y/, 'a missing file, import or compile error'));",
        "it('equals', () => assert.equal('x', 'Cannot find module'));",
        "it('imports', async () => { await import('./absent.mjs'); });",
        "it('throws', () => { throw new Error('boom'); });",
        "it('passes', () => {});",
        '',
      ].join('\n'),
    );
    writeFileSync(join(dir.path, 'b.test.mjs'), "import './absent.mjs';\n");
    const run = spawnSync(
      process.execPath,
      [
        '--test',
        '--test-reporter=tap',
        '--test-reporter-destination=stdout',
        'a.test.mjs',
        'b.test.mjs',
      ],
      // Without NODE_TEST_CONTEXT, which would make the child skip its files as a nested run.
      {
        cwd: dir.path,
        encoding: 'utf8',
        timeout: 60_000,
        env: { ...process.env, NODE_TEST_CONTEXT: undefined },
      },
    );
    assert.equal(run.error, undefined);
    const parsed = parseTap(run.stdout);
    assert.ok(parsed.readable, parsed.readable ? '' : parsed.reason);
    report = parsed.report;
  });
  after(() => dir.remove());

  const test = (name: string) => report.tests.find((reported) => reported.name === name);

  it('marks a failed assert.match and a failed assert.equal as assertions', () => {
    assert.equal(test('matches')?.result, 'failed');
    assert.equal(test('matches')?.assertion, true);
    assert.equal(test('equals')?.result, 'failed');
    assert.equal(test('equals')?.assertion, true);
  });

  it('marks no test that fails on an import it runs, on a thrown error or on a file that fails to load', () => {
    for (const name of ['imports', 'throws', 'b.test.mjs']) {
      assert.equal(test(name)?.result, 'failed', name);
      assert.equal(test(name)?.assertion, undefined, name);
    }
  });

  it('marks no test that passes', () => {
    assert.equal(test('passes')?.result, 'passed');
    assert.equal(test('passes')?.assertion, undefined);
  });
});
