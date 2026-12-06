// The test-layer guard's command without the process (#1530), in place of the removed
// test/integration/check-test-layers.test.ts: a clean test/ passes silently, and a probe in a test/
// of the test's own fails naming its file, with its line where there is one. A probe in the tracked
// tree would fail an `npm run check` running beside this test. The matching is tested in
// check-test-layers.test.ts.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  EXCEPTIONS,
  type GuardExceptions,
  REAL_GH_EXCEPTIONS,
  runLayerGuard,
} from '../../scripts/check-test-layers.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const noExceptions: GuardExceptions = { layers: new Map(), realGh: new Map() };

// Built here, so that this file does not import the module it plants in a probe.
const CHILD_PROCESS = ['node', 'child_process'].join(':');
const UNIT_PROBE = `export { spawn } from '${CHILD_PROCESS}';\n`;
const GH_PROBE = '// doctor without a runner\nawait doctorFromCheckout(process.cwd());\n';

describe('runLayerGuard', () => {
  let dir: TempDir;
  beforeEach(() => {
    dir = makeTempDir('check-test-layers-run');
    plant('unit/pure.test.ts', "import assert from 'node:assert/strict';\n");
    plant('integration/plain.test.ts', "import assert from 'node:assert/strict';\n");
  });
  afterEach(() => dir.remove());

  // The file `path` of the test/ folder of the test's own.
  const plant = (path: string, text: string) => {
    mkdirSync(dirname(join(dir.path, path)), { recursive: true });
    writeFileSync(join(dir.path, path), text);
  };

  const guard = (exceptions: GuardExceptions = noExceptions, testDir = dir.path) => {
    const written: string[] = [];
    const code = runLayerGuard(testDir, exceptions, (text) => written.push(text));
    return { code, written };
  };

  it('exits 0 and writes nothing for a test/ with no probe', () => {
    assert.deepEqual(guard(), { code: 0, written: [] });
  });

  it('exits 1 naming a file under unit/ that imports child_process', () => {
    plant('unit/guard-probe.ts', UNIT_PROBE);
    const { code, written } = guard();
    assert.equal(code, 1);
    assert.equal(written.length, 1);
    assert.match(written.join(''), /^test\/unit\/guard-probe\.ts imports child_process[^\n]*\n$/);
  });

  it('exits 1 naming the file and line of an integration test that can start the real gh', () => {
    plant('integration/guard-probe.ts', GH_PROBE);
    const { code, written } = guard();
    assert.equal(code, 1);
    assert.equal(written.length, 1);
    assert.match(
      written.join(''),
      /^test\/integration\/guard-probe\.ts:2 [^\n]*doctorFromCheckout[^\n]*\n$/,
    );
  });

  it('writes the layer problems before the real gh problems, one line each', () => {
    plant('unit/guard-probe.ts', UNIT_PROBE);
    plant('integration/guard-probe.ts', GH_PROBE);
    const { code, written } = guard();
    assert.equal(code, 1);
    assert.deepEqual(
      written.map((line) => line.split(' ')[0]),
      ['test/unit/guard-probe.ts', 'test/integration/guard-probe.ts:2'],
    );
  });

  it('leaves out a file on the exception list of its own check', () => {
    plant('unit/guard-probe.ts', UNIT_PROBE);
    plant('integration/guard-probe.ts', GH_PROBE);
    assert.deepEqual(
      guard({
        layers: new Map([['unit/guard-probe.ts', 'a reason']]),
        realGh: new Map([['integration/guard-probe.ts', 'another reason']]),
      }),
      { code: 0, written: [] },
    );
  });

  it('does not let the exceptions of one check excuse the problems of the other', () => {
    plant('unit/guard-probe.ts', UNIT_PROBE);
    plant('integration/guard-probe.ts', GH_PROBE);
    const { code, written } = guard({
      layers: new Map([['integration/guard-probe.ts', 'a reason']]),
      realGh: new Map([['unit/guard-probe.ts', 'another reason']]),
    });
    assert.equal(code, 1);
    // Each probe is reported, and each exception is stale for the check it is on.
    assert.equal(written.length, 4);
    assert.match(written.join(''), /^test\/unit\/guard-probe\.ts imports child_process/m);
    assert.match(written.join(''), /^test\/integration\/guard-probe\.ts:2 /m);
  });

  it('exits 1 naming an exception that no file needs any more, without a line number', () => {
    const { code, written } = guard({
      layers: new Map([['unit/gone.test.ts', 'a reason']]),
      realGh: new Map(),
    });
    assert.equal(code, 1);
    assert.match(written.join(''), /^test\/unit\/gone\.test\.ts is on the exception list[^\n]*\n$/);
  });

  it("exits 0 and writes nothing for this repository's own test/, with its exception lists", () => {
    const testDir = join(import.meta.dirname, '..');
    assert.deepEqual(guard({ layers: EXCEPTIONS, realGh: REAL_GH_EXCEPTIONS }, testDir), {
      code: 0,
      written: [],
    });
  });
});
