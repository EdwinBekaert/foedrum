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
        claude: async () => {
          started += 1;
          return 0;
        },
      },
    });
    return { barkeeper, result, started };
  };

  const unread = 'claude --version gave no version, and foedrum barkeeper needs 2.1.295 or later';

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
    assert.equal(result.stderr, `foedrum barkeeper: ${unread}\n`);
    assert.equal(started, 0);
  });

  it("runs the claude it found with this machine's runner where no runner is given", async () => {
    // A path with no file behind it: the runner answers without starting anything.
    const missing = join(import.meta.dirname, 'no-such-folder', 'claude');
    // No repository: the same runner would otherwise start git for a checkout.
    const { result, started } = await runWith(missing, undefined, { repositories: {} });
    assert.equal(result.stderr, `foedrum barkeeper: ${unread}\n`);
    assert.equal(started, 0);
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

  it('says nothing of the key where models.jsonc does not read', () => {
    const problems = problemsOf({ barkeeper: { agent: 'nobody' } }, '{');
    assert.equal(about(problems, /models\.jsonc/).length, 1, problems.join('\n'));
    assert.deepEqual(about(problems, /barkeeper|"nobody"/), []);
  });
});
