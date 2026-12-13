import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  commandLine,
  type PlannedCheck,
  passed,
  planChecks,
  type RepositoryChecks,
  readingOf,
  settleReadings,
  tailOf,
  testChangedLine,
  testFilesLine,
  testGateOf,
  withFailing,
} from '../../src/checks/gravity.ts';
import { parseJunit } from '../../src/formats/junit.ts';
import { parseTap } from '../../src/formats/tap.ts';
import { GravityReading, MAX_TAIL_LENGTH } from '../../src/schemas/events.ts';
import { cpuTimeMs, descheduled } from '../helpers/load.ts';

const repository: RepositoryChecks = {
  build: null,
  typecheck: 'npm run typecheck',
  lint: { run: 'npm run lint', windows: 'npm.cmd run lint' },
  format: null,
  test: 'npm test',
};

describe('commandLine', () => {
  const e2e = { run: 'make e2e', windows: 'nmake e2e', macos: 'gmake e2e', linux: 'make -j e2e' };

  it('takes a plain command as it is on every platform', () => {
    for (const platform of ['win32', 'darwin', 'linux', 'freebsd'] as const) {
      assert.equal(commandLine('npm test', platform), 'npm test');
    }
  });

  it("takes a command's override for the platform, else its run", () => {
    assert.equal(commandLine(e2e, 'win32'), 'nmake e2e');
    assert.equal(commandLine(e2e, 'darwin'), 'gmake e2e');
    assert.equal(commandLine(e2e, 'linux'), 'make -j e2e');
    assert.equal(commandLine(e2e, 'freebsd'), 'make e2e');
    assert.equal(commandLine({ run: 'make e2e' }, 'win32'), 'make e2e');
  });
});

describe('planChecks', () => {
  it("runs each named check through the repository's command, in the step's order", () => {
    assert.deepEqual(planChecks(['test', 'lint', 'typecheck'], repository, 'win32'), [
      { kind: 'run', check: 'test', command: 'npm test' },
      { kind: 'run', check: 'lint', command: 'npm.cmd run lint' },
      { kind: 'run', check: 'typecheck', command: 'npm run typecheck' },
    ]);
  });

  it('skips a check the repository has none of, never guessing a command (ADR 0023)', () => {
    assert.deepEqual(planChecks(['build', 'test'], repository, 'linux'), [
      { kind: 'skip', check: 'build' },
      { kind: 'run', check: 'test', command: 'npm test' },
    ]);
  });

  it("runs a Brewery's literal command without a check name", () => {
    assert.deepEqual(planChecks([{ run: 'make e2e', linux: 'make -j e2e' }], repository, 'linux'), [
      { kind: 'run', command: 'make -j e2e' },
    ]);
  });

  const changed: RepositoryChecks = {
    ...repository,
    testChanged: {
      run: 'vitest run --changed {base}',
      windows: 'vitest.cmd --changed {base} -x {base}',
    },
  };
  const base = 'a'.repeat(40);

  it("runs testChanged from the change's base in place of test, saying so (ADR 0242)", () => {
    assert.deepEqual(planChecks(['lint', 'test'], changed, 'win32', base), [
      { kind: 'run', check: 'lint', command: 'npm.cmd run lint' },
      {
        kind: 'run',
        check: 'test',
        changed: true,
        command: `vitest.cmd --changed ${base} -x ${base}`,
      },
    ]);
  });

  it('replaces {merged} with the base the tip holds, beside {base} (ADR 1834)', () => {
    const merged = 'b'.repeat(40);
    const both = { ...repository, testChanged: 'node t.ts --base {base} --merged {merged}' };
    assert.deepEqual(planChecks(['test'], both, 'linux', base, merged), [
      {
        kind: 'run',
        check: 'test',
        changed: true,
        command: `node t.ts --base ${base} --merged ${merged}`,
      },
    ]);
  });

  it('runs test when the change has no base, though the repository names testChanged (ADR 0242)', () => {
    assert.deepEqual(planChecks(['test'], changed, 'linux'), [
      { kind: 'run', check: 'test', command: 'npm test' },
    ]);
  });
});

describe('testChangedLine (ADR 1834)', () => {
  it('puts the base in {merged} when it is given no merged base, as the Gauger reads it', () => {
    const base = 'a'.repeat(40);
    assert.equal(
      testChangedLine('node t.ts --base {base} --merged {merged}', 'linux', base),
      `node t.ts --base ${base} --merged ${base}`,
    );
  });
});

describe('testFilesLine (ADR 0431)', () => {
  const files = ['test/unit/a.test.ts', 'test/chaos/b.test.ts'];

  it("replaces {files} with the test files' paths, a space between them", () => {
    assert.equal(
      testFilesLine('node --test {files}', 'linux', files),
      'node --test test/unit/a.test.ts test/chaos/b.test.ts',
    );
  });

  it("takes the platform's line of the command", () => {
    const command = { run: 'node --test {files}', windows: 'node.exe --test {files} --x' };
    assert.equal(
      testFilesLine(command, 'win32', files),
      'node.exe --test test/unit/a.test.ts test/chaos/b.test.ts --x',
    );
    assert.equal(
      testFilesLine(command, 'linux', files),
      'node --test test/unit/a.test.ts test/chaos/b.test.ts',
    );
  });

  it('replaces every {files} of the line', () => {
    assert.equal(
      testFilesLine('echo {files} && node --test {files}', 'linux', ['a.test.ts']),
      'echo a.test.ts && node --test a.test.ts',
    );
  });

  it('refuses a path a command line cannot carry as one word, naming it', () => {
    for (const path of [
      'a b.test.ts',
      'a;b.test.ts',
      '$(x).test.ts',
      'a\nb.test.ts',
      '"a.test.ts',
    ]) {
      assert.throws(
        () => testFilesLine('node --test {files}', 'linux', ['ok.test.ts', path]),
        (error: Error) =>
          error.message.includes(JSON.stringify(path)) && /cannot be listed/.test(error.message),
        path,
      );
    }
  });
});

describe('testGateOf', () => {
  it('says the check step runs only testChanged and the pull request must run the full test (ADR 0242)', () => {
    const repo = { ...repository, testChanged: 'vitest run --changed {base}' };
    assert.equal(
      testGateOf('acme/web', repo, 'linux'),
      "acme/web: the check step runs only testChanged (vitest run --changed {base}); your pull request's CI must run the full test (npm test)",
    );
  });

  it('says the check step runs the full test when the repository names no testChanged (ADR 0242)', () => {
    assert.equal(
      testGateOf('acme/web', repository, 'linux'),
      'acme/web: the check step runs the full test (npm test)',
    );
  });

  it('says a repository without a test check has none (ADR 0242)', () => {
    assert.equal(
      testGateOf('acme/web', { ...repository, test: null }, 'linux'),
      'acme/web: no test check',
    );
  });
});

describe('tailOf', () => {
  it('keeps output that fits as it is', () => {
    assert.equal(tailOf(''), '');
    assert.equal(tailOf('ok 1\nok 2\n'), 'ok 1\nok 2\n');
    const fits = 'x'.repeat(MAX_TAIL_LENGTH);
    assert.equal(tailOf(fits), fits);
  });

  it('keeps the end of longer output, where the failures show', () => {
    const output = `${'a'.repeat(10_000)}${'b'.repeat(MAX_TAIL_LENGTH - 10)}not ok 1\n!`;
    const tail = tailOf(output);
    assert.equal(tail.length, MAX_TAIL_LENGTH);
    assert.ok(output.endsWith(tail));
    assert.ok(tail.endsWith('not ok 1\n!'));
  });

  it('never starts with half a character', () => {
    // '🍺' is two UTF-16 units: the cut would fall between them.
    const output = `🍺${'x'.repeat(MAX_TAIL_LENGTH - 1)}`;
    const tail = tailOf(output);
    assert.equal(tail, 'x'.repeat(MAX_TAIL_LENGTH - 1));
    assert.ok(
      GravityReading.safeParse({ result: 'unstarted', durationMs: 0, command: 'a', tail }).success,
    );
  });

  it('never starts with half a character at either end of the low surrogates', () => {
    // U+10000 ends in 0xDC00, U+10FFFF in 0xDFFF: the first and last second halves of a pair.
    for (const character of ['\u{10000}', '\u{10FFFF}']) {
      const tail = tailOf(`${character}${'x'.repeat(MAX_TAIL_LENGTH - 1)}`);
      assert.equal(tail, 'x'.repeat(MAX_TAIL_LENGTH - 1), character.codePointAt(0)?.toString(16));
    }
  });
});

describe('readingOf', () => {
  const test: Extract<PlannedCheck, { kind: 'run' }> = {
    kind: 'run',
    check: 'test',
    command: 'npm test',
  };

  it('reads the exit code and the tail of the output', () => {
    // How long it ran, the engine's own work in the step.
    const run = { durationMs: 4_000, exitCode: 1, output: `${'x'.repeat(5000)}not ok 1` };
    assert.deepEqual(readingOf(test, run), {
      result: 'exited',
      durationMs: 4_000,
      check: 'test',
      command: 'npm test',
      exitCode: 1,
      tail: `${'x'.repeat(MAX_TAIL_LENGTH - 8)}not ok 1`,
    });
  });

  it('says a run of testChanged ran the changed tests only (ADR 0242)', () => {
    const changed = { ...test, changed: true, command: 'vitest run --changed abc' } as const;
    assert.deepEqual(readingOf(changed, { durationMs: 0, exitCode: 0, output: '' }), {
      result: 'exited',
      durationMs: 0,
      check: 'test',
      changed: true,
      command: 'vitest run --changed abc',
      exitCode: 0,
      tail: '',
    });
  });

  it('records a run of testChanged as changed, and only as true, in a reading the event store takes (ADR 0242)', () => {
    const reading = {
      result: 'exited',
      durationMs: 0,
      check: 'test',
      command: 'vitest',
      exitCode: 0,
      tail: '',
    };
    assert.equal(GravityReading.safeParse({ ...reading, changed: true }).success, true);
    assert.equal(GravityReading.safeParse({ ...reading, changed: false }).success, false);
  });

  it('reads a literal command without a check name', () => {
    const e2e = { kind: 'run', command: 'make e2e' } as const;
    assert.deepEqual(readingOf(e2e, { durationMs: 0, exitCode: 0, output: '' }), {
      result: 'exited',
      durationMs: 0,
      command: 'make e2e',
      exitCode: 0,
      tail: '',
    });
  });

  it('reads why the runner killed the tree', () => {
    for (const killed of ['timed-out', 'stopped', 'too-much-output'] as const) {
      assert.deepEqual(
        readingOf(test, { durationMs: 0, exitCode: null, output: 'ok 1\n', killed }),
        {
          result: 'killed',
          durationMs: 0,
          check: 'test',
          command: 'npm test',
          killed,
          tail: 'ok 1\n',
        },
      );
    }
  });

  it('reads a check that a signal ended as such, not as one that could not start', () => {
    const run = {
      durationMs: 0,
      exitCode: null,
      output: 'ok 1\nSegmentation fault\n',
      signal: 'SIGSEGV',
    };
    assert.deepEqual(readingOf(test, run), {
      result: 'signaled',
      durationMs: 0,
      check: 'test',
      command: 'npm test',
      signal: 'SIGSEGV',
      tail: 'ok 1\nSegmentation fault\n',
    });
  });

  it('reads a command that could not start, with the reason in the tail', () => {
    assert.deepEqual(
      readingOf(test, { durationMs: 0, exitCode: null, output: 'spawn /bin/sh ENOENT' }),
      {
        result: 'unstarted',
        durationMs: 0,
        check: 'test',
        command: 'npm test',
        tail: 'spawn /bin/sh ENOENT',
      },
    );
  });

  // The output is untrusted: a check runs code a brewer may have written.
  it('leaves out each line of the output that looks like a secret, saying what it looked like', () => {
    const token = `ghp_${'A1b2'.repeat(9)}`;
    const output = [
      'ok 1 - reads the config',
      `GH_TOKEN=${token}`,
      'key AKIAABCDEFGHIJKLMNOP in the fixture',
      'not ok 2 - password: hunter2',
      'ok 3',
      '',
    ].join('\n');
    const reading = readingOf(test, { durationMs: 0, exitCode: 1, output });
    assert.equal(
      reading.result === 'exited' && reading.tail,
      [
        'ok 1 - reads the config',
        '[left out: a line that looks like a secret (GitHub token)]',
        '[left out: a line that looks like a secret (AWS access key id)]',
        '[left out: a line that looks like a secret (credential assignment)]',
        'ok 3',
        '',
      ].join('\n'),
    );
    for (const secret of [token, 'AKIAABCDEFGHIJKLMNOP', 'hunter2']) {
      assert.ok(!JSON.stringify(reading).includes(secret), secret);
    }
  });

  it('leaves out a 40-character hash too: the engine cannot tell a commit from a key', () => {
    const output = `ok 1\nHEAD is ${'0123456789abcdef'.repeat(2)}01234567\nok 2\n`;
    const reading = readingOf(test, { durationMs: 0, exitCode: 0, output });
    assert.equal(
      reading.result === 'exited' && reading.tail,
      'ok 1\n[left out: a line that looks like a secret (long hexadecimal string)]\nok 2\n',
    );
  });

  // A brewer may write a test that prints this; the Cellar's event loop must not stall on it.
  it('reads output that matches the secret patterns thousands of times on one line at once', () => {
    const output = `${['to', 'ken'].join('')}=a1B2c3D4 `.repeat(40_000);
    // In CPU time, which a loaded machine leaves alone.
    const t0 = cpuTimeMs();
    // A loaded machine takes the CPU away for a while.
    descheduled(250);
    const reading = readingOf(test, { durationMs: 0, exitCode: 1, output });
    const used = cpuTimeMs() - t0;
    // The filter takes a few ms; one that reads a long line in full takes seconds.
    assert.ok(used < 200, `used ${Math.round(used)} ms of CPU time`);
    assert.ok(reading.result === 'exited');
    assert.equal(
      reading.tail,
      '[left out: a line that looks like a secret (credential assignment)]',
    );
  });

  it('leaves a secret out before it bounds the tail, so no part of it is kept', () => {
    const token = `ghp_${'A1b2'.repeat(9)}`;
    const output = `${token}\n${'x'.repeat(MAX_TAIL_LENGTH - 20)}`;
    const reading = readingOf(test, { durationMs: 0, exitCode: null, output });
    assert.ok(reading.result === 'unstarted');
    assert.ok(!reading.tail.includes(token.slice(-12)), reading.tail.slice(0, 60));
    assert.ok(reading.tail.length <= MAX_TAIL_LENGTH);
  });
});

describe('passed', () => {
  it('lets a skip and a clean exit pass, and nothing else', () => {
    const ran = { check: 'test', command: 'npm test', tail: '' } as const;
    assert.equal(passed({ result: 'skipped', check: 'lint' }), true);
    assert.equal(passed({ result: 'exited', durationMs: 0, ...ran, exitCode: 0 }), true);
    assert.equal(passed({ result: 'exited', durationMs: 0, ...ran, exitCode: 1 }), false);
    assert.equal(passed({ result: 'exited', durationMs: 0, ...ran, exitCode: -1 }), false);
    assert.equal(passed({ result: 'killed', durationMs: 0, ...ran, killed: 'timed-out' }), false);
    assert.equal(passed({ result: 'unstarted', durationMs: 0, ...ran }), false);
  });
});

describe('settleReadings', () => {
  const ran = { check: 'test', command: 'npm test', tail: 'not ok 1\n' } as const;
  const lintPassed = {
    result: 'exited',
    durationMs: 0,
    check: 'lint',
    command: 'npm run lint',
    exitCode: 0,
    tail: '',
  } as const;

  it('succeeds when every check passed or was skipped', () => {
    assert.deepEqual(settleReadings([{ result: 'skipped', check: 'build' }, lintPassed]), {
      kind: 'succeeded',
      output: null,
    });
  });

  it('fails without a retry when a check failed: the same tree would fail again', () => {
    assert.deepEqual(
      settleReadings([lintPassed, { result: 'exited', durationMs: 0, ...ran, exitCode: 2 }]),
      {
        kind: 'failed',
        retryable: false,
        reason: 'the check "test" (npm test) failed with exit code 2',
      },
    );
    const e2e = {
      result: 'exited',
      durationMs: 0,
      command: 'make e2e',
      exitCode: 1,
      tail: '',
    } as const;
    assert.deepEqual(settleReadings([e2e]), {
      kind: 'failed',
      retryable: false,
      reason: 'the check "make e2e" failed with exit code 1',
    });
  });

  it("a failed check step's reason with a long command keeps its count", () => {
    const command = `node --test ${'test/unit/a-long-file-name.test.ts '.repeat(20)}`;
    const name = (letter: string) => `${letter} ${'x'.repeat(190)}`;
    const failing = { tests: [name('a'), name('b'), name('c'), name('d')], more: 6 };
    const ending = settleReadings([
      { result: 'exited', durationMs: 0, check: 'test', command, exitCode: 1, tail: '', failing },
    ]);
    const reason = ending.kind === 'failed' ? ending.reason : assert.fail();
    // The command cut to 80 characters, and the names to 300, after the count.
    assert.equal(
      reason,
      `the check "test" (${command.slice(0, 79)}…) failed with exit code 1: 10 tests failing: ${name('a')}, …`,
    );
  });

  it("a failed check step's reason keeps names that fill exactly 300 characters: regression test", () => {
    // 200 + ', ' + 98 characters: the names' budget to the character.
    const failing = { tests: ['a'.repeat(200), 'b'.repeat(98), 'c'], more: 0 };
    const ending = settleReadings([
      {
        result: 'exited',
        durationMs: 0,
        check: 'test',
        command: 'npm test',
        exitCode: 1,
        tail: '',
        failing,
      },
    ]);
    const reason = ending.kind === 'failed' ? ending.reason : assert.fail();
    assert.equal(
      reason,
      `the check "test" (npm test) failed with exit code 1: 3 tests failing: ${'a'.repeat(200)}, ${'b'.repeat(98)}, …`,
    );
  });

  it("fails retryably, naming the check and the deadline, when a check was killed at the step's deadline", () => {
    const ending = settleReadings([
      { result: 'killed', durationMs: 0, ...ran, killed: 'timed-out' },
    ]);
    assert.equal(ending.kind, 'failed');
    assert.equal(ending.kind === 'failed' && ending.retryable, true);
    assert.equal(
      ending.kind === 'failed' && ending.reason,
      'the check "test" (npm test) did not finish within the step\'s deadline',
    );
  });

  it("fails retryably when a check killed at the step's deadline follows a check that passed", () => {
    const ending = settleReadings([
      lintPassed,
      { result: 'killed', durationMs: 0, ...ran, check: 'build', killed: 'timed-out' },
    ]);
    assert.equal(ending.kind === 'failed' && ending.retryable, true);
    assert.equal(
      ending.kind === 'failed' && ending.reason,
      'the check "build" (npm test) did not finish within the step\'s deadline',
    );
  });

  it('fails without a retry when a check exited with a failing code: it goes along onFail, regression test', () => {
    assert.deepEqual(settleReadings([{ result: 'exited', durationMs: 0, ...ran, exitCode: 2 }]), {
      kind: 'failed',
      retryable: false,
      reason: 'the check "test" (npm test) failed with exit code 2',
    });
  });

  it('fails without a retry when a signal ended a check that ran: it goes along onFail', () => {
    const signaled = { result: 'signaled', durationMs: 0, ...ran, signal: 'SIGABRT' } as const;
    assert.equal(passed(signaled), false);
    assert.deepEqual(settleReadings([signaled]), {
      kind: 'failed',
      retryable: false,
      reason: 'the check "test" (npm test) was ended by SIGABRT',
    });
  });

  it('is cancelled when the engine stopped it', () => {
    assert.deepEqual(
      settleReadings([{ result: 'killed', durationMs: 0, ...ran, killed: 'stopped' }]),
      {
        kind: 'cancelled',
      },
    );
  });

  it('is blocked by its environment when a check wrote too much or could not start', () => {
    assert.deepEqual(
      settleReadings([{ result: 'killed', durationMs: 0, ...ran, killed: 'too-much-output' }]),
      {
        kind: 'blocked',
        blockerKind: 'environment',
        summary: 'the check "test" (npm test) wrote more output than the process runner\'s limit',
      },
    );
    const unstarted = {
      result: 'unstarted',
      durationMs: 0,
      ...ran,
      tail: 'cmd.exe\nspawn ENOENT\n\n',
    } as const;
    assert.deepEqual(settleReadings([unstarted]), {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: 'the check "test" (npm test) could not start: spawn ENOENT',
    });
    assert.deepEqual(settleReadings([{ ...unstarted, tail: '' }]), {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: 'the check "test" (npm test) could not start',
    });
  });
});

describe('withFailing (#779)', () => {
  const exited = (exitCode: number): GravityReading => ({
    result: 'exited',
    durationMs: 0,
    check: 'test',
    command: 'npm test',
    exitCode,
    tail: '',
  });
  /** The report parseJunit reads from `cases`, each a testcase element. */
  const reportOf = (...cases: string[]) => {
    const read = parseJunit(
      `<testsuites><testsuite name="all">${cases.join('')}</testsuite></testsuites>`,
    );
    return read.readable ? [read.report] : assert.fail(read.reason);
  };
  const failure = (name: string) => `<testcase name="${name}"><failure message="no"/></testcase>`;

  it('keeps a failing name on one line: regression test', () => {
    const named = withFailing(exited(1), reportOf(failure('adds&#10;two&#13;numbers')));
    assert.deepEqual(named.result === 'exited' && named.failing, {
      tests: ['adds two numbers'],
      more: 0,
    });
  });

  it('never cuts a name inside a surrogate pair: regression test', () => {
    const beer = String.fromCodePoint(0x1f37a);
    const name = `${'x'.repeat(198)}${beer}y`;
    const named = withFailing(exited(1), reportOf(failure(name)));
    assert.deepEqual(named.result === 'exited' && named.failing, {
      tests: [`${'x'.repeat(198)}…`],
      more: 0,
    });
    assert.equal(GravityReading.safeParse(named).success, true);
  });

  it('names no failing test of a reading that exited 0: regression test', () => {
    assert.deepEqual(withFailing(exited(0), reportOf(failure('fails'))), exited(0));
  });

  it('names no failing test of a reading that did not exit: regression test', () => {
    const killed: GravityReading = {
      result: 'killed',
      durationMs: 0,
      check: 'test',
      command: 'npm test',
      killed: 'timed-out',
      tail: '',
    };
    assert.deepEqual(withFailing(killed, reportOf(failure('fails'))), killed);
  });

  it('names a failing subtest, never the suite around it: regression test', () => {
    const tap = [
      'TAP version 13',
      '# Subtest: greets',
      '    # Subtest: in French',
      '    not ok 1 - in French',
      '    1..1',
      'not ok 1 - greets',
      '1..1',
    ].join('\n');
    const read = parseTap(tap);
    const reports = read.readable ? [read.report] : assert.fail(read.reason);
    const named = withFailing(exited(1), reports);
    assert.deepEqual(named.result === 'exited' && named.failing, {
      tests: ['in French'],
      more: 0,
    });
  });

  it('names no failing test whose name is blank: regression test', () => {
    const named = withFailing(exited(1), reportOf(failure('   '), failure('adds')));
    assert.deepEqual(named.result === 'exited' && named.failing, { tests: ['adds'], more: 0 });
    assert.equal(GravityReading.safeParse(named).success, true);
  });

  it('names nothing when the report has no failing test: regression test', () => {
    assert.deepEqual(withFailing(exited(1), reportOf('<testcase name="passes"/>')), exited(1));
  });
});
