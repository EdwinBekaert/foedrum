// What `foedrum resume` answers by the Brewery's files alone, before serve's setup asks programs for
// their logins, which the sandbox of an agent's session may hide. No process starts.

import assert from 'node:assert/strict';
import { join, sep } from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { type ResumeSetup, type ResumeShell, runResume } from '../../src/cli/resume.ts';
import { resumeFromCheckout } from '../../src/cli/resume-main.ts';
import { storePath } from '../../src/cli/serve-config.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { agentBrewery } from '../helpers/agent-checks.ts';
import { claudeModels, otherModels } from '../helpers/models.ts';
import { recordResumable } from '../helpers/resumable-batch.ts';
import { fakeResumeShell } from '../helpers/resume-shell.ts';
import { knowSecondAgent, OTHER_ID } from '../helpers/session-agent.ts';

const CLAUDE_ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const worktree = join(sep, 'work', 'attempt-1');
const IN_CLAUDE = { CLAUDE_CODE_CHILD_SESSION: '1' };

describe('foedrum resume before serve is set up', () => {
  /** Resumes batch 31-1 with serve's setup failing the test, unless `over` gives one. */
  const resume = async (
    t: TestContext,
    over: Partial<ResumeShell> = {},
    { id = CLAUDE_ID, agent = 'claude_sub', running = false } = {},
  ) => {
    const store = openSqliteEventStore(':memory:');
    t.after(() => store.close());
    recordResumable(store, { id, agent }, worktree, { running });
    const { shell } = fakeResumeShell(store, {} as ResumeSetup, () =>
      assert.fail('no worktree is made'),
    );
    return runResume(
      { batch: '31-1' },
      {
        ...shell,
        setup: () => assert.fail('serve is not set up'),
        agents: () => ({ claude_sub: claudeModels({}), other_sub: otherModels() }),
        ...over,
      },
    );
  };

  it("prints the line to run in a terminal inside an agent's session", async (t) => {
    const result = await resume(t, { env: IN_CLAUDE });

    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(result.stdout, /opens claude in a terminal.*\n {2}foedrum resume 31 implement#1/);
  });

  it("names the agent the session ran as, by the Brewery's files", async (t) => {
    knowSecondAgent(t);

    const result = await resume(t, { env: IN_CLAUDE }, { id: OTHER_ID, agent: 'other_sub' });

    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(result.stdout, /opens other in a terminal/);
  });

  it('refuses where stdin is no terminal', async (t) => {
    const result = await resume(t, { terminal: { tty: false } });

    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /stdin is not a terminal, and claude needs one/);
  });

  it('refuses a session that is no longer on this machine', async (t) => {
    const disk = { home: sep, folders: () => [], exists: () => false };

    const result = await resume(t, { disk });

    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /implement#1 is not on this machine/);
  });

  it("refuses a session of another agent whose program isn't installed", async (t) => {
    knowSecondAgent(t);

    const result = await resume(
      t,
      { programPath: () => undefined },
      { id: OTHER_ID, agent: 'other_sub' },
    );

    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /other is not installed/);
  });

  it('leaves the setup of a running batch to its takeover', async (t) => {
    const taken: string[] = [];

    const result = await resume(
      t,
      {
        running: async ({ stepId }) => {
          taken.push(stepId);
          return { exitCode: 0, stdout: '', stderr: '' };
        },
      },
      { running: true },
    );

    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepStrictEqual(taken, ['implement']);
  });

  it("says serve's problems where the session would open", async (t) => {
    const result = await resume(t, {
      setup: async () => ({ kind: 'refused', problems: ['gh is not logged in'] }),
    });

    assert.deepStrictEqual(result, {
      exitCode: 1,
      stdout: '',
      stderr: 'foedrum resume: gh is not logged in\n',
    });
  });

  it("reads the agents of the checkout's files on the real machine", async (t) => {
    const brewery = agentBrewery();
    const store = openSqliteEventStore(storePath(brewery.path));
    recordResumable(store, { id: CLAUDE_ID, agent: 'claude_sub' }, worktree);
    store.close();
    const child = process.env.CLAUDE_CODE_CHILD_SESSION;
    process.env.CLAUDE_CODE_CHILD_SESSION = '1';
    t.after(() => {
      if (child === undefined) delete process.env.CLAUDE_CODE_CHILD_SESSION;
      else process.env.CLAUDE_CODE_CHILD_SESSION = child;
      brewery.remove();
    });
    const asked: string[] = [];

    const result = await resumeFromCheckout(
      brewery.path,
      { batch: '31-1' },
      { by: 'ann', via: 'terminal' },
      {
        exec: async (file) => {
          asked.push(file);
          throw new Error(`no process starts here: ${file}`);
        },
        resolve: (name) => {
          asked.push(name);
          return undefined;
        },
      },
    );

    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(result.stdout, /foedrum resume 31 implement#1/);
    assert.deepStrictEqual(asked, []);
  });
});
