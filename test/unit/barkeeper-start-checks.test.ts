// How `foedrum barkeeper` reads claude's version, and what serve's check says of the `barkeeper`
// key where another problem already stands. The runner and claude are fakes: no tool starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { barkeeperFromCheckout } from '../../src/cli/barkeeper-main.ts';
import { breweryFileProblems } from '../../src/cli/serve-config.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { ExecOptions, ExecProcess } from '../../src/platform/processes.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import { type BarkeeperSession, barkeeperSession } from '../helpers/barkeeper-session.ts';
import { breweryConfig } from '../helpers/brewery-config.ts';
import { agentsFile } from '../helpers/models.ts';

const opened: BarkeeperSession[] = [];
afterEach(() => {
  for (const each of opened.splice(0)) each.remove();
});

describe("reading the version of the claude the Barkeeper's session needs", () => {
  const runWith = async (
    claude: string,
    exec?: ExecProcess,
    fields: Record<string, unknown> = {},
  ) => {
    const barkeeper = barkeeperSession(fields);
    opened.push(barkeeper);
    let started = 0;
    const result = await barkeeperFromCheckout(barkeeper.brewery, {
      env: {},
      newWindow: false,
      resolve: () => claude,
      ...(exec === undefined ? {} : { exec }),
      barkeeper: {
        tty: true,
        home: barkeeper.home,
        signals: barkeeper.signals,
        claude: async () => {
          started += 1;
          return 0;
        },
      },
    });
    return { barkeeper, result, started };
  };

  it('gives it ten seconds, and does not open where it was stopped by then', async () => {
    const asked: ExecOptions[] = [];
    // A run killed at its limit has no exit code, whatever it had printed.
    const { result, started } = await runWith(
      '/made-up/bin/claude',
      async (_file, _args, given) => {
        asked.push(given);
        const stdout = '2.1.310 (Claude Code)\n';
        return { exitCode: null, stdout, stderr: '', output: stdout, killed: 'timed-out' };
      },
    );
    assert.deepEqual(
      asked.map(({ timeoutMs }) => timeoutMs),
      [10_000],
    );
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /gave no version \(timed out after 10 s\), and .* 2\.1\.295/);
    assert.equal(started, 0);
  });

  it("runs the claude it found with this machine's runner where no runner is given", async () => {
    // A path with no file behind it: the runner answers without starting anything.
    const missing = join(import.meta.dirname, 'no-such-folder', 'claude');
    // No repository: the same runner would otherwise start git for a checkout.
    const { result, started } = await runWith(missing, undefined, { repositories: {} });
    assert.match(result.stderr, /gave no version \(.*ENOENT.*\), and .* 2\.1\.295/);
    assert.equal(started, 0);
  });

  for (const [what, answer, reason] of [
    [
      'the exit code and each line of what it wrote on standard error',
      { exitCode: 1, stderr: 'cannot find module\nat \u001b[2J\n' },
      ' (exit code 1: cannot find module\\u000aat \\u001b[2J)',
    ],
    ['the signal that ended it', { exitCode: null, signal: 'SIGSEGV' }, ' (ended by SIGSEGV)'],
    ['nothing more where it ended well', { exitCode: 0, stderr: 'a warning\n' }, ''],
  ] as const) {
    it(`says, of a claude that gave no version, ${what}`, async () => {
      const { result } = await runWith('/made-up/bin/claude', async () => ({
        stdout: '',
        stderr: '',
        output: '',
        ...answer,
      }));
      assert.equal(
        result.stderr,
        `foedrum barkeeper: claude --version gave no version${reason}, and foedrum barkeeper needs 2.1.295 or later\n`,
      );
    });
  }

  it('takes a part a version leaves out as 0, so that 2.1 comes before 2.1.295', async () => {
    const stdout = '2.1 (Claude Code)\n';
    const { result, started } = await runWith('/made-up/bin/claude', async () => ({
      exitCode: 0,
      stdout,
      stderr: '',
      output: stdout,
    }));
    assert.match(result.stderr, /claude 2\.1 is older than 2\.1\.295/);
    assert.equal(started, 0);
  });

  it('stops reading it on an interrupt, ends with 130 and leaves no listener', async () => {
    const barkeeper = barkeeperSession();
    opened.push(barkeeper);
    const aborted: boolean[] = [];
    const ran: string[] = [];
    const result = await barkeeperFromCheckout(barkeeper.brewery, {
      env: {},
      newWindow: false,
      resolve: () => '/made-up/bin/claude',
      // Answers as the runner does for a process its signal stopped.
      exec: async (file, _args, { signal }) => {
        ran.push(file);
        barkeeper.signals.emit('SIGINT');
        aborted.push(signal?.aborted === true);
        return { exitCode: null, stdout: '', stderr: '', output: '', killed: 'stopped' };
      },
      barkeeper: { tty: true, home: barkeeper.home, signals: barkeeper.signals },
    });
    assert.deepEqual(aborted, [true]);
    assert.equal(result.exitCode, 130, result.stderr);
    assert.deepEqual(ran, ['/made-up/bin/claude']);
    assert.equal(barkeeper.signals.listening('SIGINT'), 0);
  });
});

describe('the barkeeper key where another problem already stands', () => {
  const problemsOf = (fields: Record<string, unknown>, models: string): string[] => {
    const brewery = { recipes: [], brewers: [] };
    const config = BreweryConfig.parse(
      breweryConfig({ brewery: 'acme/brewery', users: ['ann'], ...fields }),
    );
    const problems: string[] = [];
    breweryFileProblems(config, { models, brewery }, loadRecipes(brewery), problems);
    return problems;
  };
  const about = (problems: string[], text: RegExp): string[] =>
    problems.filter((line) => text.test(line));

  it('says an undefined agent of the Brewery once, where the key names no agent of its own', () => {
    const problems = problemsOf({ agent: 'nobody', barkeeper: {} }, agentsFile({}));
    assert.equal(about(problems, /"nobody"/).length, 1, problems.join('\n'));
  });

  for (const [brewer, lines] of [
    ['barkeeper', 0],
    ['lab-tech', 1],
  ] as const) {
    it(`says ${lines} lines of an undefined agent in the key where turnedOff names ${brewer}`, () => {
      const fields = { barkeeper: { agent: 'nobody' }, turnedOff: { brewers: [brewer] } };
      const problems = problemsOf(fields, agentsFile({}));
      assert.equal(about(problems, /"nobody"/).length, lines, problems.join('\n'));
    });
  }

  it('says nothing of the key where models.jsonc does not read', () => {
    const problems = problemsOf({ barkeeper: { agent: 'nobody' } }, '{');
    assert.equal(about(problems, /models\.jsonc/).length, 1, problems.join('\n'));
    assert.deepEqual(about(problems, /barkeeper|"nobody"/), []);
  });
});
