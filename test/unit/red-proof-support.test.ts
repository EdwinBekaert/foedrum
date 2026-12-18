// A round that started on the Cellarman's code and added a test may change a helper the batch
// holds, never one it does not.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { judgeMapped } from '../../src/checks/red-proof.ts';
import type { EffectiveModule } from '../../src/checks/test-map.ts';
import { parseTap } from '../../src/formats/tap.ts';
import type { DiffFile } from '../../src/formats/unified-diff.ts';
import type { TestMapModule } from '../../src/schemas/test-map.ts';

const unit: TestMapModule = {
  name: 'unit',
  code: ['src/**'],
  tests: { paths: ['test/unit/**'] },
  testReport: { format: 'tap', path: 'test.tap' },
  coverage: { format: 'lcov', path: 'lcov.info' },
};
const modules: EffectiveModule[] = [{ module: unit, added: false }];

const changed = (path: string): DiffFile => ({
  oldPath: path,
  newPath: path,
  added: ['added'],
  addedAt: [1],
  removed: [],
});

describe('judgeMapped: a helper in a round that added a test on the Cellarman code', () => {
  const addedTest = 'test/unit/clamp.test.ts';
  const helper = 'test/helpers/clock.ts';
  const verdict = (held: string[]) => {
    const report = parseTap('ok 1 - clamps\n1..1');
    assert.ok(report.readable);
    return judgeMapped({
      reports: [report.report],
      unreported: [],
      diff: [changed(addedTest), changed(helper)],
      modules,
      root: '/work',
      foldCase: false,
      round: {
        diff: [changed(addedTest), changed(helper)],
        held,
        addsTest: true,
        onCode: true,
        corrects: true,
        redTests: ['clamps'],
      },
    });
  };

  it('proves a round that changed a helper the batch holds', () => {
    assert.equal(verdict([helper]).proven, true);
  });

  it('refuses a round that added a helper the batch does not hold', () => {
    assert.equal(verdict([]).proven, false);
  });
});
