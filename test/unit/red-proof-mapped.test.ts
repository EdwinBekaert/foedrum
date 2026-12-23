// The red proof in a repository with a test map: no test names. The run did not bail out,
// shows no load error, the step changed a file in a test area, a test fails, where the report says
// in a test file the step changed, and no skip lies in a line the step added.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  addsToTest,
  judgeMapped,
  type MappedRun,
  type SentBackRound,
  skipsInAddedLines,
} from '../../src/checks/red-proof.ts';
import type { EffectiveModule } from '../../src/checks/test-map.ts';
import { parseJunit } from '../../src/formats/junit.ts';
import { parseTap } from '../../src/formats/tap.ts';
import type { ReadReport, TestReport } from '../../src/formats/test-report.ts';
import { type DiffFile, parseDiff } from '../../src/formats/unified-diff.ts';
import type { TestMapModule } from '../../src/schemas/test-map.ts';

const readable = (parsed: ReadReport): TestReport => {
  assert.ok(parsed.readable, parsed.readable ? '' : parsed.reason);
  return parsed.report;
};
const tap = (...lines: string[]) => readable(parseTap(lines.join('\n')));

// The spike's TypeScript sample (test/fixtures/coverage-spike/ts/), whose paths start at C:\spike\ts.
const root = 'C:\\spike\\ts';
const ts: TestMapModule = {
  name: 'ts',
  code: ['src/**'],
  tests: { paths: ['test/**'] },
  testReport: { format: 'tap', path: 'test.tap' },
  coverage: { format: 'lcov', path: 'lcov.info' },
};
const modules: EffectiveModule[] = [{ module: ts, added: false }];

/** A failing test as node 24's TAP writes it: with its location, backslashes doubled. */
const fails = (n: number, name: string, at: string) => [
  `not ok ${n} - ${name}`,
  '  ---',
  `  location: '${`${root}\\${at}`.replaceAll('\\', '\\\\')}'`,
  "  error: 'not implemented'",
  '  ...',
];

const run = (reports: TestReport[], diff: readonly DiffFile[], more: Partial<MappedRun> = {}) =>
  judgeMapped({ reports, unreported: [], diff, modules, root, foldCase: true, ...more });

const why = (reports: TestReport[], diff: readonly DiffFile[], more: Partial<MappedRun> = {}) => {
  const verdict = run(reports, diff, more);
  assert.equal(verdict.proven, false, 'the red proof should fail');
  return verdict.proven ? '' : verdict.why;
};

// The spike's red step: the multiply stub that throws, two multiply tests, a row in the add table,
// and `clamps above`, a regression test that passes.
const spikeRed = parseDiff(
  readFileSync('test/fixtures/coverage-spike/ts/1-red/step.diff', 'utf8').replaceAll('\r\n', '\n'),
);

/** One file the step changed, with the lines it added at the given line numbers. */
const changed = (path: string, at: number[]): DiffFile => ({
  oldPath: path,
  newPath: path,
  added: at.map((line) => `added at ${line}`),
  addedAt: at,
  removed: [],
});

describe('judgeMapped (ADR 0274)', () => {
  it('proves a red step whose two new tests fail and whose regression test passes, naming no test', () => {
    const report = tap(
      'TAP version 13',
      'ok 1 - add 1 2 3',
      'ok 2 - add -1 1 0',
      ...fails(3, 'add 0.1 0.2 0.3', 'test\\calc.test.ts:11:3'),
      'ok 4 - clamps below',
      'ok 5 - keeps inside',
      'ok 6 - clamps above',
      ...fails(7, 'multiplies', 'test\\calc.test.ts:18:1'),
      ...fails(8, 'multiplies by zero', 'test\\calc.test.ts:19:1'),
      '1..8',
    );
    assert.deepEqual(run([report], spikeRed), { proven: true });
  });

  it('proves a red step that only adds a row to an existing table test', () => {
    // node places the row's test at the `test(` call in the loop, a line the base already had.
    const report = tap(
      'ok 1 - add 1 2 3',
      ...fails(2, 'add 0.1 0.2 0.3', 'test\\calc.test.ts:11:3'),
      '1..2',
    );
    assert.deepEqual(run([report], [changed('test/calc.test.ts', [9])]), { proven: true });
  });

  it('proves a red step that only adds tests against existing code', () => {
    const report = tap(...fails(1, 'percent rounds', 'test\\legacy.test.ts:5:1'), '1..1');
    const added: DiffFile = {
      newPath: 'test/legacy.test.ts',
      added: ['a', 'b'],
      addedAt: [5, 6],
      removed: [],
    };
    assert.deepEqual(run([report], [added]), { proven: true });
  });

  it('refuses a red step that changes no file in a test area', () => {
    const report = tap(...fails(1, 'add 1 2 3', 'test\\calc.test.ts:11:3'), '1..1');
    assert.equal(
      why([report], [changed('src/calc.ts', [12])]),
      'the step changed no file in a test area of the test map, nor in a module whose tests are inline',
    );
  });

  it('refuses a red step whose only failing test lies in a file the step did not change', () => {
    const report = tap(
      'ok 1 - multiplies',
      ...fails(2, 'clamps below', 'test\\clamp.test.ts:4:1'),
      '1..2',
    );
    assert.equal(
      why([report], [changed('test/calc.test.ts', [18])]),
      'no failing test lies in a test file the step changed: test "clamps below" fails in test/clamp.test.ts',
    );
  });

  it('refuses a red step that adds a skip the report places in its added lines', () => {
    const report = readable(
      parseJunit(`<testsuites>
  <testcase name="multiplies" file="test/calc.test.ts" line="18"><failure message="not implemented"/></testcase>
  <testcase name="multiplies by zero" file="test/calc.test.ts" line="19"><skipped/></testcase>
</testsuites>`),
    );
    assert.equal(
      why([report], [changed('test/calc.test.ts', [18, 19])]),
      'test "multiplies by zero" is skipped at test/calc.test.ts:19, a line the step added, so it proves nothing',
    );
  });

  it('proves a red step whose file holds a platform skip from the base', () => {
    const report = readable(
      parseJunit(`<testsuites>
  <testcase name="reads a junction" file="test/calc.test.ts" line="4"><skipped message="not on linux"/></testcase>
  <testcase name="multiplies" file="test/calc.test.ts" line="18"><failure message="not implemented"/></testcase>
</testsuites>`),
    );
    assert.deepEqual(run([report], [changed('test/calc.test.ts', [18])]), { proven: true });
  });

  it('refuses a red step whose run shows a load error text', () => {
    const report = tap(
      ...fails(1, 'multiplies', 'test\\calc.test.ts:18:1'),
      "# SyntaxError: The requested module '../src/power.ts' does not provide an export named 'power'",
      '1..1',
    );
    assert.equal(
      why([report], spikeRed),
      "the run has a load, compile, import or collection error: SyntaxError: The requested module '../src/power.ts' does not provide an export named 'power'",
    );
  });

  it('takes a module the base lists that wrote no report for a load error, in the reason it is given', () => {
    const report = tap(...fails(1, 'multiplies', 'test\\calc.test.ts:18:1'), '1..1');
    assert.equal(
      why([report], spikeRed, {
        unreported: ['module "cs" wrote no test report at cs/*/TestResults'],
      }),
      'the run has a load, compile, import or collection error: module "cs" wrote no test report at cs/*/TestResults',
    );
  });

  it("refuses a run that bailed out, in any module's report, before anything else", () => {
    const bailed = tap('not ok 1 - x', 'Bail out! no database');
    const fine = tap(...fails(1, 'multiplies', 'test\\calc.test.ts:18:1'), '1..1');
    assert.equal(
      why([fine, bailed], spikeRed, { unreported: ['module "cs" wrote no test report at x'] }),
      'the run bailed out: no database',
    );
  });

  it('refuses a run in which no test fails', () => {
    const report = tap('ok 1 - multiplies', 'ok 2 - add 1 2 3', '1..2');
    assert.equal(why([report], spikeRed), 'no test fails, so none shows the behaviour missing');
  });

  it("judges a suite by its tests: a suite's own failure is no failing test", () => {
    const report = tap(
      '    ok 1 - multiplies',
      '    1..1',
      ...fails(1, 'calc', 'test\\calc.test.ts:1:1'),
      '1..1',
    );
    assert.equal(why([report], spikeRed), 'no test fails, so none shows the behaviour missing');
  });

  it("takes a failing test without a location as possibly the step's, beside one placed elsewhere", () => {
    const report = tap(
      ...fails(1, 'clamps below', 'test\\clamp.test.ts:4:1'),
      'not ok 2 - multiplies',
      '1..2',
    );
    assert.deepEqual(run([report], [changed('test/calc.test.ts', [18])]), { proven: true });
  });

  it("reads a failing test in another module's report", () => {
    const first = tap('ok 1 - adds', '1..1');
    const second = tap(...fails(1, 'multiplies', 'test\\calc.test.ts:18:1'), '1..1');
    assert.deepEqual(run([first, second], [changed('test/calc.test.ts', [18])]), { proven: true });
  });

  it('takes a file of a module whose tests are inline as a test area, for both checks', () => {
    const engine: TestMapModule = {
      ...ts,
      name: 'engine',
      code: ['engine/src/**'],
      tests: { inline: true },
    };
    const report = tap(...fails(1, 'tests::multiplies', 'engine\\src\\calc.rs:40:5'), '1..1');
    const diff = [changed('engine/src/calc.rs', [40])];
    assert.deepEqual(run([report], diff, { modules: [{ module: engine, added: false }] }), {
      proven: true,
    });
    // The same file in a module whose tests are separate is code.
    const separate: TestMapModule = { ...engine, tests: { paths: ['engine/tests/**'] } };
    assert.equal(
      why([report], diff, { modules: [{ module: separate, added: false }] }),
      'the step changed no file in a test area of the test map, nor in a module whose tests are inline',
    );
  });

  it("reads a module's test area from the map the batch added", () => {
    const report = tap(...fails(1, 'squares', 'tools\\test\\power.test.ts:3:1'), '1..1');
    const tools: TestMapModule = {
      ...ts,
      name: 'tools',
      code: ['tools/src/**'],
      tests: { paths: ['tools/test/**'] },
    };
    assert.deepEqual(
      run([report], [changed('tools/test/power.test.ts', [3])], {
        modules: [...modules, { module: tools, added: true }],
      }),
      { proven: true },
    );
  });

  it("places a test the runner writes under the worktree's real path, such as macOS's /private/tmp", () => {
    const report = tap(
      'not ok 1 - multiplies',
      '  ---',
      "  location: '/private/tmp/work/test/calc.test.ts:18:1'",
      '  ...',
    );
    const diff = [changed('test/calc.test.ts', [18])];
    const linked = { root: '/tmp/work', realRoot: '/private/tmp/work', foldCase: false };
    assert.deepEqual(run([report], diff, linked), { proven: true });
    // Neither root: placed outside the worktree.
    assert.match(
      why([report], diff, { ...linked, realRoot: '/private/var/work' }),
      /^no failing test lies in a test file the step changed/,
    );
  });

  it("places a test whose report names it relative to its module's folder, as pytest does from its rootdir", () => {
    const junitOf = (file: string) =>
      readable(
        parseJunit(
          `<testsuites><testcase name="test_x" file="${file}" line="12"><failure message="boom"/></testcase></testsuites>`,
        ),
      );
    const diff = [changed('api/tests/test_x.py', [12])];
    const api: TestMapModule = {
      ...ts,
      name: 'api',
      code: ['api/src/**'],
      tests: { paths: ['api/tests/**'] },
    };
    const more = { modules: [{ module: api, added: false }] };
    assert.deepEqual(run([junitOf('tests/test_x.py')], diff, more), { proven: true });
    // A relative path that ends no file the step changed, and one that only ends a name, are elsewhere.
    for (const file of ['tests/other_x.py', 'test_x.py/../s/test_x.py', 'sts/test_x.py']) {
      assert.match(
        why([junitOf(file)], diff, more),
        /^no failing test lies in a test file the step changed/,
        file,
      );
    }
  });

  it('places a relative path only in a changed file of the module whose report names it', () => {
    const junitOf = (module: string, body: string) => ({
      ...readable(parseJunit(`<testsuites>${body}</testsuites>`)),
      module,
    });
    const area = (name: string): EffectiveModule => ({
      module: { ...ts, name, code: [`${name}/src/**`], tests: { paths: [`${name}/tests/**`] } },
      added: false,
    });
    const more = { modules: [area('a'), area('b')] };
    const failing =
      '<testcase name="old" file="tests/test_x.py" line="3"><failure message="boom"/></testcase>';
    // Only b's file changed: an older test of a, named the same from a's folder, is not the step's.
    assert.match(
      why([junitOf('a', failing)], [changed('b/tests/test_x.py', [12])], more),
      /^no failing test lies in a test file the step changed/,
    );
    assert.deepEqual(run([junitOf('b', failing)], [changed('b/tests/test_x.py', [3])], more), {
      proven: true,
    });
    // Both changed, a's first: b's skip is judged against b's added lines.
    const skip = '<testcase name="later" file="tests/test_x.py" line="13"><skipped/></testcase>';
    assert.equal(
      why(
        [junitOf('a', failing), junitOf('b', skip)],
        [changed('a/tests/test_x.py', [3]), changed('b/tests/test_x.py', [13])],
        more,
      ),
      'test "later" is skipped at b/tests/test_x.py:13, a line the step added, so it proves nothing',
    );
  });

  it("finds a skip the report names relative to its module's folder in the lines the step added", () => {
    const report = readable(
      parseJunit(`<testsuites>
  <testcase name="test_x" file="tests/test_x.py" line="12"><failure message="boom"/></testcase>
  <testcase name="test_y" file="tests/test_x.py" line="13"><skipped/></testcase>
</testsuites>`),
    );
    const api: TestMapModule = {
      ...ts,
      name: 'api',
      code: ['api/src/**'],
      tests: { paths: ['api/tests/**'] },
    };
    assert.equal(
      why([report], [changed('api/tests/test_x.py', [12, 13])], {
        modules: [{ module: api, added: false }],
      }),
      'test "test_y" is skipped at api/tests/test_x.py:13, a line the step added, so it proves nothing',
    );
  });

  it('places an absolute path inside the worktree only in that very file, never in one whose path ends with it: regression test', () => {
    const report = tap(...fails(1, 'multiplies', 'test\\calc.test.ts:18:1'), '1..1');
    assert.match(
      why([report], [changed('api/test/calc.test.ts', [18])], {
        modules: [{ module: { ...ts, tests: { paths: ['api/test/**'] } }, added: false }],
      }),
      /^no failing test lies in a test file the step changed/,
    );
  });

  it("compares a report's path with git's in either case only where the file system folds case", () => {
    const report = tap(...fails(1, 'multiplies', 'Test\\Calc.test.ts:18:1'), '1..1');
    const diff = [changed('test/calc.test.ts', [18])];
    assert.deepEqual(run([report], diff), { proven: true });
    assert.equal(
      why([report], diff, { foldCase: false }),
      'no failing test lies in a test file the step changed: test "multiplies" fails in Test/Calc.test.ts',
    );
  });

  it('places a failing test outside the worktree in no file the step changed', () => {
    const report = tap(
      'not ok 1 - multiplies',
      '  ---',
      "  location: 'C:\\\\elsewhere\\\\test\\\\calc.test.ts:18:1'",
      '  ...',
    );
    assert.equal(
      why([report], [changed('test/calc.test.ts', [18])]),
      'no failing test lies in a test file the step changed: test "multiplies" fails in C:/elsewhere/test/calc.test.ts',
    );
  });

  it('places a failing test in a changed file outside every test area in no test file', () => {
    const report = tap(...fails(1, 'multiplies', 'src\\calc.ts:3:1'), '1..1');
    assert.equal(
      why([report], [changed('test/calc.test.ts', [18]), changed('src/calc.ts', [3])]),
      'no failing test lies in a test file the step changed: test "multiplies" fails in src/calc.ts',
    );
  });
});

describe('judgeMapped keeps what the name reading refused (ADR 0274)', () => {
  it("ADR 0269's FileLoadException is still refused", () => {
    // xunit's JUnit report of a run that loads nothing: every test fails, in the files the step changed.
    const report = readable(
      parseJunit(`<testsuites><testsuite name="Calc.Tests">
  <testcase name="Calc.Tests.CalculatorTests.Multiplies" file="test/calc.test.ts" line="18">
    <failure type="System.IO.FileLoadException" message="System.IO.FileLoadException : Could not load file or assembly 'C:\\spike\\cs\\bin\\Calc.dll'. This file is blocked by an application control policy. (0x800711C7)"/>
  </testcase>
</testsuite></testsuites>`),
    );
    assert.match(
      why([report], [changed('test/calc.test.ts', [18])]),
      /^the run has a load, compile, import or collection error: System\.IO\.FileLoadException : Could not load file or assembly/,
    );
  });
});

// A round the Cellarman's findings route sent back updates older tests only: the first round's red
// tests, still failing on the tree without the code, are what shows the behaviour missing, so this
// round is proven by checks 1 to 3 and 5, with no failing test asked for.
describe('judgeMapped: a Gauger round the Cellarman sent back (ADR 0474)', () => {
  const redTests = ['multiplies', 'multiplies by zero'];
  const calc = 'test/calc.test.ts';
  // The whole step, as the proof reads it: the first round's tests and the second round's fix.
  const whole = [changed(calc, [4, 18, 19])];
  const fix: DiffFile = {
    oldPath: calc,
    newPath: calc,
    added: ['assert.equal(clamp(9), 5);'],
    addedAt: [4],
    removed: ['assert.equal(clamp(9), 6);'],
  };
  const round = (more: Partial<SentBackRound> = {}): SentBackRound => ({
    diff: [fix],
    held: [calc],
    addsTest: false,
    onCode: false,
    redTests,
    ...more,
  });
  const green = () => tap('ok 1 - multiplies', 'ok 2 - clamps', '1..2');
  const skippedAt = (line: number) =>
    readable(
      parseJunit(`<testsuites>
  <testcase name="multiplies" file="${calc}" line="18"/>
  <testcase name="reads a junction" file="${calc}" line="${line}"><skipped message="not on linux"/></testcase>
</testsuites>`),
    );
  const noFail = 'no test fails, so none shows the behaviour missing';

  it("proves a round that only updated older tests on a run in which no test fails, naming the first round's red tests", () => {
    assert.deepEqual(run([green()], whole, { round: round() }), {
      proven: true,
      shownBy: redTests,
    });
  });

  it('proves such a round whose older test file holds a skip the base had', () => {
    assert.equal(run([skippedAt(9)], whole, { round: round() }).proven, true);
  });

  it('refuses such a round whose report places a skip in a line the round added', () => {
    assert.equal(
      why([skippedAt(4)], whole, { round: round() }),
      'test "reads a junction" is skipped at test/calc.test.ts:4, a line the step added, so it proves nothing',
    );
  });

  it('refuses a round that added a test, as any other round: regression test', () => {
    assert.equal(why([green()], whole, { round: round({ addsTest: true }) }), noFail);
  });

  it('refuses a round that changed a test file the base does not hold, as any other round: regression test', () => {
    const added = changed('test/clamp.test.ts', [1]);
    assert.equal(why([green()], whole, { round: round({ diff: [fix, added] }) }), noFail);
  });

  it('refuses a round that also changed code, as any other round: regression test', () => {
    const stub = changed('src/calc.ts', [3]);
    const held = [calc, 'src/calc.ts'];
    assert.equal(why([green()], whole, { round: round({ diff: [fix, stub], held }) }), noFail);
  });

  it('refuses a round that changed nothing, as any other round: regression test', () => {
    assert.equal(why([green()], whole, { round: round({ diff: [], held: [] }) }), noFail);
  });

  it('refuses a round whose run shows a load error, as any other round: regression test', () => {
    const report = tap(
      'ok 1 - multiplies',
      "# SyntaxError: The requested module '../src/clamp.ts' does not provide an export named 'clamp'",
      '1..1',
    );
    assert.match(
      why([report], whole, { round: round() }),
      /^the run has a load, compile, import or collection error: SyntaxError/,
    );
  });

  it("still proves a round whose run shows the first round's red tests failing: regression test", () => {
    const report = tap(...fails(1, 'multiplies', 'test\\calc.test.ts:18:1'), '1..1');
    assert.equal(run([report], whole, { round: round() }).proven, true);
  });

  // A round that started on code (a rewind or a findings route put the Gauger there) has nothing to
  // make fail: the code its tests run against is written. It is proven by passing when it changed
  // nothing, updated older tests, or added a test, whose files all lie in a test area.
  describe('a round that started on code', () => {
    const onCode = (more: Partial<SentBackRound> = {}): SentBackRound =>
      round({ onCode: true, ...more });
    const survivor = changed('test/clamp.test.ts', [1]);
    const withSurvivor = [...whole, survivor];

    it("proves a round that changed nothing on a run in which no test fails, naming the first round's red tests", () => {
      assert.deepEqual(run([green()], whole, { round: onCode({ diff: [], held: [] }) }), {
        proven: true,
        shownBy: redTests,
      });
    });

    it('proves a round that updated an older test: regression test', () => {
      assert.deepEqual(run([green()], whole, { round: onCode() }), {
        proven: true,
        shownBy: redTests,
      });
    });

    it('refuses a round that changed code: regression test', () => {
      const stub = changed('src/calc.ts', [3]);
      const held = [calc, 'src/calc.ts'];
      assert.equal(why([green()], whole, { round: onCode({ diff: [fix, stub], held }) }), noFail);
    });

    it("proves a round that added a test to an older test file by passing, naming the first round's red tests", () => {
      assert.deepEqual(run([green()], whole, { round: onCode({ addsTest: true }) }), {
        proven: true,
        shownBy: redTests,
      });
    });

    it("proves a round that added a test in a test file the base does not hold, naming the first round's red tests", () => {
      const sent = onCode({ addsTest: true, diff: [survivor], held: [] });
      assert.deepEqual(run([green()], withSurvivor, { round: sent }), {
        proven: true,
        shownBy: redTests,
      });
    });

    it('refuses a round that added a test and also changed code: regression test', () => {
      const stub = changed('src/calc.ts', [3]);
      const held = [calc, 'src/calc.ts'];
      const sent = onCode({ addsTest: true, diff: [fix, stub], held });
      assert.equal(why([green()], whole, { round: sent }), noFail);
    });

    it('refuses a round that added a test and changed no file in a test area: regression test', () => {
      const stub = changed('src/calc.ts', [3]);
      const sent = onCode({ addsTest: true, diff: [stub], held: ['src/calc.ts'] });
      assert.equal(why([green()], whole, { round: sent }), noFail);
    });

    it('refuses a round that added a test in a line its report places a skip in', () => {
      assert.equal(
        why([skippedAt(4)], whole, { round: onCode({ addsTest: true }) }),
        'test "reads a junction" is skipped at test/calc.test.ts:4, a line the step added, so it proves nothing',
      );
    });

    it('refuses a round that added a test when its run shows a load error: regression test', () => {
      const report = tap(
        'ok 1 - multiplies',
        "# SyntaxError: The requested module '../src/clamp.ts' does not provide an export named 'clamp'",
        '1..1',
      );
      assert.match(
        why([report], whole, { round: onCode({ addsTest: true }) }),
        /^the run has a load, compile, import or collection error: SyntaxError/,
      );
    });

    it('refuses a round that changed nothing when its run shows a load error: regression test', () => {
      const report = tap(
        'ok 1 - multiplies',
        "# SyntaxError: The requested module '../src/clamp.ts' does not provide an export named 'clamp'",
        '1..1',
      );
      assert.match(
        why([report], whole, { round: onCode({ diff: [], held: [] }) }),
        /^the run has a load, compile, import or collection error: SyntaxError/,
      );
    });
  });
});

// A round a mutant step's findings route sent back adds tests that pass on the round's code: what
// shows them is a new test failing on a survivor, which the run on a scratch tree reports as `kills`.
describe('judgeMapped: a Gauger round a mutant step sent back (ADR 1897)', () => {
  const calc = 'test/calc.test.ts';
  const whole = [changed(calc, [4, 18, 19])];
  const survivors = ['src/calc.ts:3 clamp keeps the larger', 'src/calc.ts:9 add subtracts'];
  const sent = (killing: string[], added = ['adds negatives', 'adds zero']): SentBackRound => ({
    diff: [changed(calc, [18, 19])],
    held: [calc],
    addsTest: true,
    onCode: true,
    redTests: ['multiplies'],
    kills: { added, killing, survivors },
  });
  const green = () => tap('ok 1 - multiplies', 'ok 2 - adds negatives', 'ok 3 - adds zero', '1..3');

  it('proves a round whose new test killed a survivor, naming the test that killed it', () => {
    assert.deepEqual(
      run([green()], whole, { round: sent(['adds negatives'], ['adds negatives']) }),
      {
        proven: true,
        shownBy: ['adds negatives'],
      },
    );
  });

  it('names the new tests that killed no survivor beside those that did, and still proves the round', () => {
    assert.deepEqual(run([green()], whole, { round: sent(['adds negatives']) }), {
      proven: true,
      shownBy: ['adds negatives'],
      killsNoMutant: ['adds zero'],
    });
  });

  it('refuses a round whose new tests killed no survivor, naming the survivors one after the other', () => {
    assert.equal(
      why([green()], whole, { round: sent([]) }),
      `no new test fails on a surviving mutant: ${survivors.join('; ')}`,
    );
  });

  it("refuses a round whose new test fails on the round's own code, though another killed a survivor", () => {
    const report = tap(
      'ok 1 - multiplies',
      ...fails(2, 'adds negatives', 'test\\calc.test.ts:18:1'),
      'ok 3 - adds zero',
      '1..3',
    );
    assert.equal(
      why([report], whole, { round: sent(['adds zero']) }),
      `new test "adds negatives" fails on the round's own code: each test of a round the mutant step sent back passes on it, and a new one fails on a survivor`,
    );
  });

  it("names the new test, not an older one, when both fail on the round's own code", () => {
    const report = tap(
      ...fails(1, 'multiplies', 'test\\calc.test.ts:3:1'),
      ...fails(2, 'adds negatives', 'test\\calc.test.ts:18:1'),
      '1..2',
    );
    assert.match(
      why([report], whole, { round: sent(['adds negatives'], ['adds negatives']) }),
      /^new test "adds negatives" fails on the round's own code/,
    );
  });

  it("refuses a round whose older test fails on the round's own code, naming it as a test", () => {
    const report = tap(
      ...fails(1, 'multiplies', 'test\\calc.test.ts:3:1'),
      'ok 2 - adds negatives',
      'ok 3 - adds zero',
      '1..3',
    );
    assert.match(
      why([report], whole, { round: sent(['adds negatives']) }),
      /^test "multiplies" fails on the round's own code: each test of a round the mutant step sent back passes on it/,
    );
  });

  it('refuses a round whose run shows a load error, though a new test killed a survivor', () => {
    const report = tap(
      'ok 1 - multiplies',
      "# SyntaxError: The requested module '../src/clamp.ts' does not provide an export named 'clamp'",
      '1..1',
    );
    assert.match(
      why([report], whole, { round: sent(['adds negatives']) }),
      /^the run has a load, compile, import or collection error: SyntaxError/,
    );
  });

  it('refuses a round that changed no file in a test area, though a new test killed a survivor', () => {
    const round: SentBackRound = {
      ...sent(['adds negatives']),
      diff: [changed('src/calc.ts', [3])],
    };
    assert.equal(
      why([green()], [changed('src/calc.ts', [3])], { round }),
      'the step changed no file in a test area of the test map, nor in a module whose tests are inline',
    );
  });

  it('refuses a round whose report places a skip in a line it added, though a new test killed a survivor', () => {
    const skipped = readable(
      parseJunit(`<testsuites>
  <testcase name="adds negatives" file="${calc}" line="18"/>
  <testcase name="reads a junction" file="${calc}" line="19"><skipped message="not on linux"/></testcase>
</testsuites>`),
    );
    assert.equal(
      why([skipped], whole, { round: sent(['adds negatives']) }),
      'test "reads a junction" is skipped at test/calc.test.ts:19, a line the step added, so it proves nothing',
    );
  });

  it('refuses a round that adds a test and sets no kills, as a round no survivor sent: regression test', () => {
    const round: SentBackRound = {
      diff: [changed(calc, [18, 19])],
      held: [calc],
      addsTest: true,
      onCode: false,
      redTests: ['multiplies'],
    };
    assert.equal(
      why([green()], whole, { round }),
      'no test fails, so none shows the behaviour missing',
    );
  });
});

describe('addsToTest, whether a round added a line to the test declared at a line', () => {
  it("counts a line added up to the test's closing line, and none of the test after it", () => {
    const text = [
      "test('adds two numbers', () => {",
      '  assert.equal(add(1, 2), 3);',
      '});',
      "test('adds zero', () => {",
      '  assert.equal(add(0, 0), 0);',
      '});',
      '',
    ].join('\n');
    assert.equal(addsToTest(text, 1, new Set([3])), true);
    assert.equal(addsToTest(text, 1, new Set([4, 5])), false);
  });

  it('counts a line added in the body of a test whose options close on their own line', () => {
    const text = [
      "test('adds two numbers', {",
      '  timeout: 1000,',
      '}, () => {',
      '  assert.equal(add(1, 2), 3);',
      '});',
      '',
    ].join('\n');
    assert.equal(addsToTest(text, 1, new Set([4])), true);
  });

  it("counts a line changed on the test's declaration line", () => {
    const text = "test('adds two numbers', () => assert.equal(add(1, 2), 3));\n";
    assert.equal(addsToTest(text, 1, new Set([1])), true);
  });

  it('counts no line of the test that follows a one-line test', () => {
    const text = [
      "test('adds two numbers', () => assert.equal(add(1, 2), 3));",
      "test('adds zero', () => assert.equal(add(0, 0), 0));",
      '',
    ].join('\n');
    assert.equal(addsToTest(text, 1, new Set([2])), false);
  });
});

describe('skipsInAddedLines (ADR 0274)', () => {
  const skipAt = (file: string, line?: number) =>
    readable(
      parseJunit(
        `<testsuites><testcase name="later" file="${file}"${line === undefined ? '' : ` line="${line}"`}><skipped/></testcase></testsuites>`,
      ),
    );
  const added = new Map([['test/calc.test.ts', new Set([18, 19])]]);

  it('names a skip the report places in a line the step added', () => {
    assert.equal(
      skipsInAddedLines([skipAt('test/calc.test.ts', 19)], added, root, true),
      'test "later" is skipped at test/calc.test.ts:19, a line the step added, so it proves nothing',
    );
  });

  it('passes a skip at a line the step did not add, in a file it did not change, or without a line', () => {
    assert.equal(
      skipsInAddedLines([skipAt('test/calc.test.ts', 20)], added, root, true),
      undefined,
    );
    assert.equal(
      skipsInAddedLines([skipAt('test/other.test.ts', 19)], added, root, true),
      undefined,
    );
    assert.equal(skipsInAddedLines([skipAt('test/calc.test.ts')], added, root, true), undefined);
  });

  it("finds a skip's file in either case only where the file system folds case", () => {
    const upper = [skipAt('Test/Calc.test.ts', 18)];
    assert.match(skipsInAddedLines(upper, added, root, true) ?? '', /^test "later" is skipped/);
    assert.equal(skipsInAddedLines(upper, added, root, false), undefined);
  });

  it('finds a skip by its absolute path inside the worktree', () => {
    assert.match(
      skipsInAddedLines([skipAt('C:\\spike\\ts\\test\\calc.test.ts', 18)], added, root, true) ?? '',
      /skipped at test\/calc\.test\.ts:18/,
    );
  });

  it("finds a skip under the worktree's real path in the lines the step added: regression test", () => {
    const report = readable(
      parseJunit(
        '<testsuites><testcase name="later" file="/private/tmp/work/test/calc.test.ts" line="19"><skipped/></testcase></testsuites>',
      ),
    );
    assert.match(
      skipsInAddedLines([report], added, '/tmp/work', false, '/private/tmp/work') ?? '',
      /^test "later" is skipped at test\/calc\.test\.ts:19/,
    );
    assert.equal(skipsInAddedLines([report], added, '/tmp/work', false), undefined);
  });

  it("passes a skipped suite, whose own result follows its tests', and a skip placed outside the worktree: regression test", () => {
    const suite = tap(
      '    ok 1 - later # SKIP',
      '    1..1',
      'ok 1 - calc # SKIP',
      '  ---',
      `  location: '${`${root}\\test\\calc.test.ts:18:1`.replaceAll('\\', '\\\\')}'`,
      '  ...',
    );
    assert.equal(skipsInAddedLines([suite], added, root, true), undefined);
    const outside = skipAt('C:\\elsewhere\\test\\calc.test.ts', 18);
    assert.equal(skipsInAddedLines([outside], added, root, true), undefined);
  });
});

// node's TAP gives a skipped or a passing test no line, so a sent-back round that switches a test
// off is proven by passing unless its own change is read: its added lines that skip or narrow a
// test or a suite, counted against the ones it removes.
describe('judgeMapped: a sent-back round that switches a test off in the lines it adds', () => {
  const calc = 'test/calc.test.ts';
  const redTests = ['multiplies', 'multiplies by zero'];
  const whole = [changed(calc, [4, 12, 18, 19])];
  const round = (more: Partial<SentBackRound> = {}): SentBackRound => ({
    diff: [],
    held: [calc],
    addsTest: false,
    onCode: false,
    redTests,
    ...more,
  });
  /**
   * An edit of an older test file: a corrected assertion at line 4 and, at line 12, one line of the
   * test `clamps` turned into `after`.
   */
  const editing = (before: string, after: string): DiffFile => ({
    oldPath: calc,
    newPath: calc,
    added: ['assert.equal(clamp(9), 5);', after],
    addedAt: [4, 12],
    removed: ['assert.equal(clamp(9), 6);', before],
  });
  const opening = "it('clamps', () => {";
  /** What node's TAP reports once `clamps` is switched off: no location on it. */
  const switchedOff = (directive = 'SKIP') =>
    tap('ok 1 - multiplies', `ok 2 - clamps # ${directive}`, '1..2');
  const passing = () => tap('ok 1 - multiplies', 'ok 2 - clamps', '1..2');
  const refusedAtLine12 =
    /skipped at test\/calc\.test\.ts:12, a line the step added, so it proves nothing$/;

  it('refuses a round that only turns a test of a held file into it.skip, naming the file and the line', () => {
    const sent = round({ diff: [editing(opening, "it.skip('clamps', () => {")] });
    assert.match(why([switchedOff()], whole, { round: sent }), refusedAtLine12);
  });

  it('refuses a round that only turns a test of a held file into it.only', () => {
    const sent = round({ diff: [editing(opening, "it.only('clamps', () => {")] });
    assert.match(why([passing()], whole, { round: sent }), refusedAtLine12);
  });

  it('refuses a round that only turns a test of a held file into it.todo', () => {
    const sent = round({ diff: [editing(opening, "it.todo('clamps', () => {")] });
    assert.match(why([switchedOff('TODO')], whole, { round: sent }), refusedAtLine12);
  });

  it('refuses a round that only gives a test of a held file a skip option', () => {
    const sent = round({ diff: [editing(opening, "it('clamps', { skip: true }, () => {")] });
    assert.match(why([switchedOff()], whole, { round: sent }), refusedAtLine12);
  });

  it('refuses a round that only turns a suite of a held file into describe.skip', () => {
    const sent = round({
      diff: [editing("describe('clamps', () => {", "describe.skip('clamps', () => {")],
    });
    assert.match(why([switchedOff()], whole, { round: sent }), refusedAtLine12);
  });

  it('refuses a round that started on code, added a passing test and skipped an older one', () => {
    const added: DiffFile = {
      oldPath: calc,
      newPath: calc,
      added: ["it.skip('clamps', () => {", "it('clamps above', () => {"],
      addedAt: [12, 20],
      removed: [opening],
    };
    const sent = round({ diff: [added], onCode: true, addsTest: true });
    assert.match(why([switchedOff()], whole, { round: sent }), refusedAtLine12);
  });

  it('names the line of the skip, not the first line the round added', () => {
    const sent = round({ diff: [editing(opening, "it.skip('clamps', () => {")] });
    const reason = why([switchedOff()], whole, { round: sent });
    assert.doesNotMatch(reason, /calc\.test\.ts:4,/);
    assert.match(reason, refusedAtLine12);
  });

  it("proves a round that removed a skip and edited nothing else, naming the first round's red tests: regression test", () => {
    const sent = round({ diff: [editing("it.skip('clamps', () => {", opening)] });
    assert.deepEqual(run([passing()], whole, { round: sent }), { proven: true, shownBy: redTests });
  });

  it('proves a round that only moved an option inside a test, adding no line that skips: regression test', () => {
    const sent = round({
      diff: [
        editing(
          "it('clamps', { skip: true, timeout: 5 }, () => {",
          "it('clamps', { timeout: 5, skip: true }, () => {",
        ),
      ],
    });
    assert.deepEqual(run([switchedOff()], whole, { round: sent }), {
      proven: true,
      shownBy: redTests,
    });
  });

  it('proves a round that started on code and added a passing test with no skip: regression test', () => {
    const added: DiffFile = {
      oldPath: calc,
      newPath: calc,
      added: ["it('clamps above', () => {", '  assert.equal(clamp(99), 10);', '});'],
      addedAt: [20, 21, 22],
      removed: [],
    };
    const sent = round({ diff: [added], onCode: true, addsTest: true });
    assert.deepEqual(run([passing()], whole, { round: sent }), { proven: true, shownBy: redTests });
  });

  it('leaves a step that is no sent-back round to the failing test it needs: regression test', () => {
    const report = tap(
      'ok 1 - clamps',
      ...fails(2, 'multiplies', 'test\\calc.test.ts:18:1'),
      '1..2',
    );
    const step = [editing(opening, "it.skip('clamps', () => {")];
    assert.deepEqual(run([report], step), { proven: true });
  });

  it('leaves a sent-back round whose new test fails to that failing test, whatever skip its lines add', () => {
    // The round adds a test that fails and skips an older one: a failing test shows the behaviour
    // missing, so the proof does not need the round's lines read for a skip.
    const added: DiffFile = {
      oldPath: calc,
      newPath: calc,
      added: ["it.skip('clamps', () => {", "it('clamps above', () => {"],
      addedAt: [12, 20],
      removed: [opening],
    };
    const sent = round({ diff: [added], addsTest: true });
    const report = tap(
      'ok 1 - multiplies',
      'ok 2 - clamps # SKIP',
      ...fails(3, 'clamps above', 'test\\calc.test.ts:20:1'),
      '1..3',
    );
    assert.deepEqual(run([report], [added], { round: sent }), { proven: true });
  });
});
