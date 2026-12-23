// A round that started on the Cellarman's code and added a test may change a helper the batch
// holds, or add one in a support folder; it may change no other file the batch does not hold.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { declaresMoreTests, judgeMapped } from '../../src/checks/red-proof.ts';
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

describe('declaresMoreTests: a suite or an option that switches tests off', () => {
  const editing = (removed: string[], added: string[]): DiffFile => ({
    oldPath: 'test/integration/ladder.test.ts',
    newPath: 'test/integration/ladder.test.ts',
    added,
    addedAt: added.map((_, at) => at + 1),
    removed,
  });

  for (const [before, after] of [
    ["describe('ladder', () => {", "describe.skip('ladder', () => {"],
    ["describe('ladder', () => {", "describe.only('ladder', () => {"],
    ["  suite('ladder', () => {", "  suite.skip('ladder', () => {"],
    ["describe('ladder', () => {", "describe('ladder', { skip: true }, () => {"],
  ] as const) {
    it(`counts a suite switched off as one more, from ${before.trim()} to ${after.trim()}`, () => {
      assert.equal(declaresMoreTests(editing([before], [after])), true);
    });
  }

  it('counts a skip option after another option on the opening line as one more', () => {
    assert.equal(
      declaresMoreTests(
        editing(
          ["describe('ladder', { timeout: 5 }, () => {"],
          ["describe('ladder', { timeout: 5, skip: true }, () => {"],
        ),
      ),
      true,
    );
  });

  it('counts an option added on a line of its own as one more', () => {
    assert.equal(
      declaresMoreTests(
        editing(
          ["test('climbs', {", '}, () => {'],
          ["test('climbs', {", '  skip: true,', '}, () => {'],
        ),
      ),
      true,
    );
  });

  it('counts a todo option added on a line of its own as one more', () => {
    assert.equal(declaresMoreTests(editing([], ["  { todo: 'later' },"])), true);
  });

  it('counts a suite that was skipped before and stays skipped as no more', () => {
    assert.equal(
      declaresMoreTests(
        editing(["describe.skip('ladder', () => {"], ["describe.skip('rungs', () => {"]),
      ),
      false,
    );
  });

  it('counts an option line that was there before and stays as no more', () => {
    assert.equal(
      declaresMoreTests(
        editing(['  skip: true,', "  name: 'a',"], ['  skip: true,', "  name: 'b',"]),
      ),
      false,
    );
  });

  it('counts a plain suite renamed as no more', () => {
    assert.equal(
      declaresMoreTests(editing(["describe('ladder', () => {"], ["describe('rungs', () => {"])),
      false,
    );
  });
});

describe('judgeMapped: a helper in a round that added a test on the Cellarman code', () => {
  const addedTest = 'test/unit/clamp.test.ts';
  const helper = 'test/helpers/clock.ts';
  const newFile = (path: string): DiffFile => ({
    newPath: path,
    added: ['added'],
    addedAt: [1],
    removed: [],
  });
  const verdict = (held: string[], helperChange = changed(helper)) => {
    const report = parseTap('ok 1 - clamps\n1..1');
    assert.ok(report.readable);
    return judgeMapped({
      reports: [report.report],
      unreported: [],
      diff: [changed(addedTest), helperChange],
      modules,
      root: '/work',
      foldCase: false,
      round: {
        diff: [changed(addedTest), helperChange],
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

  it('proves a round that added a new helper file, which the batch does not hold', () => {
    assert.equal(verdict([], newFile(helper)).proven, true);
  });

  it('refuses a round that added a file in no area and in no support folder: regression test', () => {
    assert.equal(verdict([], newFile('test/builders/clock.ts')).proven, false);
  });
});
