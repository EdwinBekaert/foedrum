// TAP as the red proof reads it (ADR 0078): each test point with its result, whether it has
// subtests, its diagnostic block, and the text outside any test.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseTap } from '../../src/formats/tap.ts';
import type { ReportedTest, TestReport } from '../../src/formats/test-report.ts';

const read = (text: string): TestReport => {
  const parsed = parseTap(text);
  assert.ok(parsed.readable, parsed.readable ? '' : parsed.reason);
  return parsed.report;
};
const brief = (tests: readonly ReportedTest[]) =>
  tests.map(({ name, result, leaf }) => [name, result, leaf]);

// What node --test --test-reporter=tap wrote for a stub that throws, a failed assertion in a
// suite, and a test file that does not load: node puts its stderr in comments above the test.
const nodeTap = `TAP version 13
# Subtest: adds two numbers
not ok 1 - adds two numbers
  ---
  duration_ms: 2.8834
  type: 'test'
  location: '/work/app/add.test.mjs:4:1'
  failureType: 'testCodeFailure'
  error: 'not implemented'
  code: 'ERR_TEST_FAILURE'
  ...
# Subtest: subtract
    # Subtest: fails on assertion
    not ok 1 - fails on assertion
      ---
      duration_ms: 3.0512
      type: 'test'
      failureType: 'testCodeFailure'
      error: |-
        Expected values to be strictly equal:

        1 !== 2
      code: 'ERR_ASSERTION'
      name: 'AssertionError'
      ...
    1..1
not ok 2 - subtract
  ---
  type: 'suite'
  failureType: 'subtestsFailed'
  error: '1 subtest failed'
  ...
# file:///work/app/broken.test.mjs:2
# import { nope } from './add.mjs';
# SyntaxError: The requested module './add.mjs' does not provide an export named 'nope'
# Subtest: broken.test.mjs
not ok 3 - broken.test.mjs
  ---
  failureType: 'testCodeFailure'
  exitCode: 1
  error: 'test failed'
  ...
1..3
# tests 3
# fail 3
`;

describe('parseTap', () => {
  it("reads node's test points, their subtests and diagnostics, and the comments", () => {
    const report = read(nodeTap);
    assert.deepEqual(brief(report.tests), [
      ['adds two numbers', 'failed', true],
      ['fails on assertion', 'failed', true],
      ['subtract', 'failed', false],
      ['broken.test.mjs', 'failed', true],
    ]);
    assert.match(report.tests[0]?.detail ?? '', /error: 'not implemented'/);
    assert.match(report.tests[1]?.detail ?? '', /1 !== 2/);
    assert.doesNotMatch(report.tests[0]?.detail ?? '', /SyntaxError/);
    assert.match(report.other, /SyntaxError: The requested module/);
    assert.equal(report.bailedOut, undefined);
  });

  it('reads passes, skips and todos, with or without a number and a dash', () => {
    const report = read(
      [
        '1..6',
        'ok 1 - passes',
        'ok',
        'not ok - fails',
        'ok 4 skipped here # SKIP no database',
        'not ok 5 - not yet # TODO later',
        'ok 6 - lowercase # skip',
      ].join('\n'),
    );
    assert.deepEqual(brief(report.tests), [
      ['passes', 'passed', true],
      ['', 'passed', true],
      ['fails', 'failed', true],
      ['skipped here', 'skipped', true],
      ['not yet', 'skipped', true],
      ['lowercase', 'skipped', true],
    ]);
  });

  it('keeps an escaped # in a description, and unescapes it', () => {
    const report = read('ok 1 - issue \\#12 is fixed\nok 2 - a back\\\\slash # SKIP\n');
    assert.deepEqual(brief(report.tests), [
      ['issue #12 is fixed', 'passed', true],
      ['a back\\slash', 'skipped', true],
    ]);
  });

  it('reads a bail out', () => {
    const report = read('TAP version 14\nnot ok 1 - first\nBail out! The database is gone\n');
    assert.equal(report.bailedOut, 'The database is gone');
  });

  it('reads a TAP 14 subtest whose parent passed, and a parent with no subtests', () => {
    const report = read(
      [
        'TAP version 14',
        '# Subtest: outer',
        '    ok 1 - inner one',
        '    ok 2 - inner two',
        '    1..2',
        'ok 1 - outer',
        'ok 2 - alone',
        '1..2',
      ].join('\n'),
    );
    assert.deepEqual(brief(report.tests), [
      ['inner one', 'passed', true],
      ['inner two', 'passed', true],
      ['outer', 'passed', false],
      ['alone', 'passed', true],
    ]);
  });

  it('tolerates CRLF line endings, a BOM and lines that are not TAP', () => {
    const report = read('﻿TAP version 13\r\n> app@1.0.0 test\r\nnot ok 1 - fails\r\n1..1\r\n');
    assert.deepEqual(brief(report.tests), [['fails', 'failed', true]]);
    assert.match(report.other, /> app@1\.0\.0 test/);
    assert.doesNotMatch(report.other, /\r/);
  });

  it('ends a line at a carriage return alone', () => {
    const report = read('ok 1 - first\rok 2 - second\n1..2\n');
    assert.deepEqual(brief(report.tests), [
      ['first', 'passed', true],
      ['second', 'passed', true],
    ]);
  });

  it('ends a diagnostic block that never closes at a line shallower than its start', () => {
    const report = read(
      [
        'not ok 1 - first',
        '  ---',
        "  error: 'boom'",
        '',
        '    more',
        'ok 2 - second',
        'Bail out! gone',
      ].join('\n'),
    );
    assert.deepEqual(brief(report.tests), [
      ['first', 'failed', true],
      ['second', 'passed', true],
    ]);
    assert.match(report.tests[0]?.detail ?? '', /more/);
    assert.equal(report.bailedOut, 'gone');
  });

  it("reads a test's location from its diagnostic block, as node writes it on a failing test (ADR 0274)", () => {
    // node 24 writes `location` on a failing test only, a Windows path with its backslashes doubled.
    const report = read(
      [
        'TAP version 13',
        'not ok 1 - multiplies',
        '  ---',
        "  location: 'C:\\\\spike\\\\ts\\\\test\\\\calc.test.ts:18:1'",
        "  error: 'not implemented'",
        '  ...',
        'not ok 2 - in a suite',
        '  ---',
        "  location: '/work/app/it''s.test.mjs:7'",
        '  ...',
        'ok 3 - passes',
        '  ---',
        "  type: 'test'",
        '  ...',
        'ok 4 - skipped # SKIP',
      ].join('\n'),
    );
    assert.deepEqual(
      report.tests.map(({ location }) => location),
      [
        { file: 'C:\\\\spike\\\\ts\\\\test\\\\calc.test.ts', line: 18 },
        { file: "/work/app/it's.test.mjs", line: 7 },
        undefined,
        undefined,
      ],
    );
  });

  it("takes no location from an error's text, a key nested deeper, or a value without a line", () => {
    const report = read(
      [
        'not ok 1 - quotes one',
        '  ---',
        '  error: |-',
        "    location: '/work/app/old.test.mjs:3:1'",
        '  ...',
        'not ok 2 - nested',
        '  ---',
        '  cause:',
        "    location: '/work/app/nested.test.mjs:4:1'",
        '  ...',
        'not ok 3 - no line',
        '  ---',
        "  location: '/work/app/a.test.mjs'",
        '  ...',
        'not ok 4 - plain',
        '  ---',
        '  location: /work/app/b.test.mjs:9:1',
        '  ...',
        'not ok 5 - empty',
        '  ---',
        "  location: ''",
        '  ...',
      ].join('\n'),
    );
    assert.deepEqual(
      report.tests.map(({ location }) => location),
      [
        undefined,
        undefined,
        { file: '/work/app/a.test.mjs' },
        { file: '/work/app/b.test.mjs', line: 9 },
        undefined,
      ],
    );
  });

  it('reads a double-quoted location, refuses an unterminated quote, and keeps the first location key: regression test', () => {
    const report = read(
      [
        'not ok 1 - double',
        '  ---',
        '  location: "/work/app/c.test.mjs:5:2"',
        '  ...',
        'not ok 2 - unterminated',
        '  ---',
        "  location: '/work/app/d.test.mjs:6:1",
        '  ...',
        'not ok 3 - twice',
        '  ---',
        "  location: '/work/app/first.test.mjs:7:1'",
        "  location: '/work/app/second.test.mjs:8:1'",
        '  ...',
      ].join('\n'),
    );
    assert.deepEqual(
      report.tests.map(({ location }) => location),
      [
        { file: '/work/app/c.test.mjs', line: 5 },
        undefined,
        { file: '/work/app/first.test.mjs', line: 7 },
      ],
    );
  });

  it('refuses text with no test point', () => {
    assert.deepEqual(parseTap('Error: Cannot find module\n'), {
      readable: false,
      reason: 'it has no TAP test point',
    });
  });

  it('refuses a TAP version line with no plan and no test point', () => {
    assert.deepEqual(parseTap('TAP version 13\n# tests 0\n# pass 0\n# fail 0\n'), {
      readable: false,
      reason: 'it has no TAP test point',
    });
  });

  it('refuses a plan of tests that has no test point, a run cut off before its first test', () => {
    assert.deepEqual(parseTap('TAP version 13\n1..2\n'), {
      readable: false,
      reason: 'it has no TAP test point',
    });
  });

  it('reads the plan 1..0 as a run of no tests (#1344)', () => {
    const read = parseTap('TAP version 13\n1..0\n# tests 0\n# pass 0\n# fail 0\n');
    assert.equal(read.readable, true);
    assert.deepEqual(read.readable ? read.report.tests : undefined, []);
    assert.equal(read.readable ? read.report.bailedOut : 'unread', undefined);
  });

  it('reads the plan 1..0 of a text with no version line as a run of no tests (#1344)', () => {
    const read = parseTap('1..0\n');
    assert.equal(read.readable, true);
    assert.deepEqual(read.readable ? read.report.tests : undefined, []);
  });
});
