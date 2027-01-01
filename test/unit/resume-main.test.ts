// `foedrum resume` on the real machine (resume-main.ts), called with fakes for the facts it
// gathers: a checkout with no event store, and one with an empty or an ordered one. resume-main
// opens the store itself, so these cases run on a real store file in a temp folder; each ends in a
// refusal of the chain (resume.ts), before resume-main reaches a worktree or claude. What it
// leaves to the chain, tested with fakes in resume.test.ts and resume-running.test.ts: the running
// batch's takeover (runResumeRunning) and the foreground path (runResume's claude).

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { AgentProgram } from '../../src/brewers/agent.ts';
import { AGENTS } from '../../src/brewers/agents.ts';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import { resumeFromCheckout } from '../../src/cli/resume-main.ts';
import { storePath } from '../../src/cli/serve-config.ts';
import type { StartOptions } from '../../src/cli/serve-main.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { agentBrewery, machine, resolve } from '../helpers/agent-checks.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { workRootSetup } from '../helpers/serve-brewery.ts';
import { t0 } from '../helpers/serve-fixture.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const issued = { by: 'ann', via: 'terminal' } as const;

describe('resumeFromCheckout', () => {
  let dir: TempDir;
  // The facts serve's setup would gather: a refusal, so a test that reaches it fails.
  let asked: string[];
  let options: StartOptions;

  beforeEach(() => {
    dir = makeTempDir('resume-main');
    asked = [];
    options = {
      exec: async (file) => {
        asked.push(file);
        throw new Error(`no process starts here: ${file}`);
      },
      resolve: (name) => {
        asked.push(name);
        return undefined;
      },
    };
  });
  afterEach(() => dir.remove());

  it('refuses a checkout with no event store, naming where it looked', async () => {
    const result = await resumeFromCheckout(dir.path, { batch: '12-1' }, issued, options);
    assert.deepStrictEqual(result, {
      exitCode: 1,
      stdout: '',
      stderr: `foedrum resume: no event store at ${storePath(dir.path)}\n`,
    });
    assert.deepStrictEqual(asked, []);
  });

  it('opens the store file of the checkout, and refuses a batch an empty one has none of', async () => {
    mkdirSync(join(dir.path, '.foedrum'));
    openSqliteEventStore(storePath(dir.path)).close();
    const result = await resumeFromCheckout(dir.path, { batch: '12-1' }, issued, options);
    assert.deepStrictEqual(result, {
      exitCode: 1,
      stdout: '',
      stderr: 'foedrum resume: no batch 12-1 in the event store\n',
    });
    assert.deepStrictEqual(asked, []);
  });

  it('reads the batches of the store file, and refuses an ordered one no step of which has run', async () => {
    mkdirSync(join(dir.path, '.foedrum'));
    const store = openSqliteEventStore(storePath(dir.path));
    const log = createCommandLog({ store, recipes: workRootSetup(dir.path).recipes });
    log.issue({ kind: 'order', batchId: '12-1', order: { issue: 12 } }, t0);
    store.close();
    const result = await resumeFromCheckout(dir.path, { batch: '12-1' }, issued, options);
    assert.deepStrictEqual(result, {
      exitCode: 1,
      stdout: '',
      stderr: 'foedrum resume: #12 is ordered: no step of it has run yet\n',
    });
    assert.deepStrictEqual(asked, []);
  });

  it("looks up the program of a session's other agent object on this machine's PATH", async (t) => {
    // A copy of claude's object, found before it, so the session is not the object in use's.
    const known = AGENTS as AgentProgram[];
    known.unshift({ ...claudeAgent, hasSession: () => true });
    const brewery = agentBrewery();
    const store = openSqliteEventStore(storePath(brewery.path));
    const recipes = fakeRecipes({ pint: fakeRecipe({ steps: ['implement'], maxAttempts: 1 }) });
    const log = createCommandLog({ store, recipes });
    const worktree = join(dir.path, 'attempt-1');
    // A failed attempt of a finished batch, on the Brewery's default claude_sub.
    for (const command of [
      { kind: 'order', batchId: '31-1', order: { issue: 31 } },
      { kind: 'route', batchId: '31-1', recipe: 'pint', reason: 'label', source: 'label' },
      {
        kind: 'record',
        event: eventBuilders['step.started']({
          batchId: '31-1',
          stepId: 'implement',
          attempt: 1,
          session: { id: '0f8fad5b-d9cb-469f-a165-70867728950e', agent: 'claude_sub', worktree },
          // A repository the Brewery has not, so no worktree is ever made.
          worktree: { repo: 'nobody/nothing', path: worktree, branch: 'b', commit: 'd'.repeat(40) },
        }),
      },
      {
        kind: 'finish',
        batchId: '31-1',
        stepId: 'implement',
        attempt: 1,
        ending: { kind: 'failed', retryable: false, reason: 'tests fail' },
      },
    ] as const) {
      assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
    }
    store.close();
    const tty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    const { PATH, CLAUDE_CODE_CHILD_SESSION: child } = process.env;
    // No program is on an empty folder's PATH.
    process.env.PATH = dir.path;
    delete process.env.CLAUDE_CODE_CHILD_SESSION;
    t.after(() => {
      known.shift();
      if (tty === undefined) delete (process.stdin as { isTTY?: boolean }).isTTY;
      else Object.defineProperty(process.stdin, 'isTTY', tty);
      process.env.PATH = PATH;
      if (child !== undefined) process.env.CLAUDE_CODE_CHILD_SESSION = child;
      brewery.remove();
    });
    const { exec } = machine();

    const result = await resumeFromCheckout(brewery.path, { batch: '31-1' }, issued, {
      exec,
      resolve,
    });

    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /claude is not installed: no program of that name is on the PATH/);
  });
});
