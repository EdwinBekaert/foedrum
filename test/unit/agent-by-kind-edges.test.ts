// The edges of picking an agent's object by its kind: the backup chain over two kinds, doctor with
// two kinds in use or none, and resume of a session whose step changed kind or whose agent no longer
// keeps it. The agents are test doubles and no process starts.

import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { basename, join, sep } from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import type { AgentProgram, ServeFacts } from '../../src/brewers/agent.ts';
import { createAgentChain } from '../../src/cli/agent-chain.ts';
import { diagnose } from '../../src/cli/doctor.ts';
import { agentChecks } from '../../src/cli/doctor-agent.ts';
import { type DoctorShell, gatherDoctorFacts } from '../../src/cli/doctor-facts.ts';
import { type ResumeSetup, runResume } from '../../src/cli/resume.ts';
import { checksOfAgents, type ServeRepository } from '../../src/cli/serve-config.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ExecProcess, ExecResult } from '../../src/platform/processes.ts';
import type { Agent, Agents } from '../../src/schemas/models.ts';
import { answered, machine, resolve } from '../helpers/agent-checks.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { linux, ran } from '../helpers/doctor-facts.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { claudeModels, otherModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { fakeResumeShell } from '../helpers/resume-shell.ts';
import { t0 } from '../helpers/serve-fixture.ts';
import { knowSecondAgent, OTHER_ID } from '../helpers/session-agent.ts';
import { makeTempDir } from '../helpers/temp-dir.ts';

const claudeSub = (): Agent => claudeModels({ standard: 'claude-sonnet-5-5' });

/** The second agent's answer whether it can serve: not where its program answered no version. */
const otherCanServe = () => {
  const asked: ServeFacts[] = [];
  const canServe: AgentProgram['canServe'] = (_model, facts) => {
    asked.push(facts);
    return facts.version === undefined
      ? { serves: false, why: 'no version of other', fix: 'install other' }
      : { serves: true };
  };
  return { asked, canServe };
};

describe('the backup chain over agents of two kinds', () => {
  const claude = join(sep, 'bin', 'claude');
  const other = join(sep, 'opt', 'other');

  /** Asks the chain of claude_sub, whose backup is of the second kind, for an agent to start on. */
  const choose = async ({
    claudeVersion = answered(0, '2.1.294 (Claude Code)\n'),
    otherVersion = answered(0, '9.0.0\n'),
    settings,
    installed = true,
  }: {
    claudeVersion?: ExecResult;
    otherVersion?: ExecResult;
    settings?: Agent['settings'];
    installed?: boolean;
  } = {}) => {
    const calls: string[][] = [];
    const exec: ExecProcess = async (file, args) => {
      calls.push([file, ...args]);
      if (args[0] !== '--version') return answered(0);
      return file === claude ? claudeVersion : otherVersion;
    };
    const agents: Agents = {
      claude_sub: { ...claudeSub(), backup: 'other_sub' },
      other_sub: { ...otherModels(), ...(settings === undefined ? {} : { settings }) },
    };
    const chain = createAgentChain({
      setup: { claude, brewerEnv: { base: {}, forced: {} }, workRoot: join(sep, 'work') },
      exec,
      programPath: (name) => (installed && name === 'other' ? other : undefined),
      clock: () => t0,
      events: () => [],
    });
    const choice = await chain({
      asked: 'claude_sub',
      agents,
      model: (agent) => agent.models.standard,
    });
    return { ...choice, ofOther: calls.filter(([file]) => file === other) };
  };

  it("passes over a claude older than its object needs, and asks the backup's own program", async (t) => {
    const { asked, canServe } = otherCanServe();
    knowSecondAgent(t, { canServe, loginCheckArgs: ['whoami'] });

    const { agent, passed, ofOther } = await choose();

    assert.equal(agent, 'other_sub');
    assert.match(passed[0]?.why ?? '', /claude 2\.1\.294 is older than 2\.1\.295/);
    assert.deepStrictEqual(ofOther, [
      [other, '--version'],
      [other, 'whoami'],
    ]);
    assert.deepStrictEqual(
      asked.map(({ version, login }) => [version?.output, login?.exitCode]),
      [['9.0.0\n', 0]],
    );
  });

  it('holds no version against a program whose version ask was cut off', async (t) => {
    knowSecondAgent(t);
    const cutOff = { ...answered(null, '2.1.294 (Claude Code)\n'), killed: 'timed-out' as const };

    const { agent } = await choose({ claudeVersion: cutOff });

    assert.equal(agent, 'claude_sub');
  });

  it('asks no login of a backup whose object names no check', async (t) => {
    knowSecondAgent(t, { canServe: otherCanServe().canServe });

    const { ofOther } = await choose();

    assert.deepStrictEqual(ofOther, [[other, '--version']]);
  });

  it('asks no login of a backup that logs its program in itself', async (t) => {
    knowSecondAgent(t, { canServe: otherCanServe().canServe, loginCheckArgs: ['whoami'] });

    const { ofOther } = await choose({ settings: { apiKeyHelper: '/home/ann/bin/helper' } });

    assert.deepStrictEqual(ofOther, [[other, '--version']]);
  });

  it('asks a backup whose program is not installed nothing, and its object says so', async (t) => {
    knowSecondAgent(t, { canServe: otherCanServe().canServe, loginCheckArgs: ['whoami'] });

    const { agent, passed, ofOther } = await choose({ installed: false });

    assert.equal(agent, undefined);
    assert.match(passed[1]?.why ?? '', /no version of other \(install other\)/);
    assert.deepStrictEqual(ofOther, []);
  });

  it("finds a backup's program on this machine's PATH", async (t) => {
    knowSecondAgent(t, { canServe: otherCanServe().canServe });
    const dir = makeTempDir('agent-chain-path');
    // A file the lookup finds; the fake exec answers for it, so nothing runs it.
    const program = join(dir.path, process.platform === 'win32' ? 'other.cmd' : 'other');
    writeFileSync(program, '', { mode: 0o755 });
    const before = process.env.PATH;
    process.env.PATH = dir.path;
    t.after(() => {
      process.env.PATH = before;
      dir.remove();
    });
    const asked: string[] = [];
    const chain = createAgentChain({
      setup: { claude, brewerEnv: { base: {}, forced: {} }, workRoot: join(sep, 'work') },
      exec: async (file) => {
        asked.push(file);
        return answered(0, file === claude ? '2.1.294 (Claude Code)\n' : '9.0.0\n');
      },
      clock: () => t0,
      events: () => [],
    });

    const { agent } = await chain({
      asked: 'claude_sub',
      agents: { claude_sub: { ...claudeSub(), backup: 'other_sub' }, other_sub: otherModels() },
      model: (each) => each.models.standard,
    });

    assert.equal(agent, 'other_sub');
    assert.equal(asked.at(-1)?.toLowerCase(), program.toLowerCase());
  });

  it('passes over a backup older than its object needs', async (t) => {
    knowSecondAgent(t, { canServe: otherCanServe().canServe, neededVersion: [9, 0, 0] });

    const { agent, passed } = await choose({ otherVersion: answered(0, '8.0.0\n') });

    assert.equal(agent, undefined);
    assert.match(passed[1]?.why ?? '', /other 8\.0\.0 is older than 9\.0\.0/);
  });
});

describe('doctor where no file names an agent', () => {
  const required = (version: string) =>
    diagnose(
      linux({ claude: ran('/usr/bin/claude', `${version} (Claude Code)\n`) }),
    ).problems.filter((problem) => problem.required && problem.what.includes('2.1.295'));

  it('requires an update of a claude older than its object needs', () => {
    assert.equal(required('2.1.294').length, 1);
  });

  it('requires none of a claude of the needed version', () => {
    assert.deepStrictEqual(required('2.1.295'), []);
  });
});

describe('doctor with agents of two kinds in use', () => {
  /** The facts of a machine where claude is logged in and the second program's check ends 3. */
  const gather = async (agentKinds: readonly string[]) => {
    const tools = machine();
    const calls: string[] = [];
    const exec: ExecProcess = async (file, args, options) => {
      if (basename(file) !== 'other') return tools.exec(file, args, options);
      calls.push(args.join(' '));
      return args[0] === 'whoami' ? answered(3) : answered(0, '9.4.0\n');
    };
    const shell: DoctorShell = {
      exec,
      resolve,
      platform: 'linux',
      kernelRelease: '6.8.0',
      node: '24.11.0',
      execPath: '/made-up/bin/node',
      cwd: '/made-up/brewery',
      env: { PATH: '/usr/bin' },
      askLogin: true,
      agentKinds,
    };
    return { facts: await gatherDoctorFacts(shell), calls };
  };

  it("holds each kind's login answer, and reads each agent's own", async (t) => {
    knowSecondAgent(t, { loginCheckArgs: ['whoami'], canServe: () => ({ serves: true }) });

    const { facts } = await gather(['claude', 'other']);

    assert.equal(facts.login?.exitCode, 0);
    assert.deepStrictEqual([facts.logins?.claude?.exitCode, facts.logins?.other?.exitCode], [0, 3]);
    const checks = agentChecks('other_sub', otherModels(), ['standard'], facts);
    assert.deepStrictEqual(
      checks?.problems.map(({ fix }) => fix),
      ['check that other whoami works'],
    );
  });

  it('asks no login of a kind whose object names no check', async (t) => {
    knowSecondAgent(t);

    const { facts, calls } = await gather(['other']);

    assert.deepStrictEqual(calls, ['--version']);
    assert.equal(facts.login, undefined);
  });

  it('gives an agent that logs its program in itself no login answer of any kind', (t) => {
    const { asked, canServe } = otherCanServe();
    knowSecondAgent(t, { canServe });
    const answer = { exitCode: 3, output: '' };
    const facts = { ...linux(), login: answer, logins: { other: answer } };
    const agent = { ...otherModels(), settings: { apiKeyHelper: '/home/ann/bin/helper' } };

    checksOfAgents(
      [{ name: 'other_sub', agent }],
      'other_sub',
      [{ model: 'standard' }],
      undefined,
      facts,
    );

    assert.ok(asked.length > 0);
    for (const seen of asked) assert.equal(seen.login, undefined);
  });
});

describe('foedrum resume across kinds of agent', () => {
  const recipes = fakeRecipes({ pint: fakeRecipe({ steps: ['implement'], maxAttempts: 1 }) });
  const worktree = join(sep, 'work', 'attempt-1');
  const claude = join(sep, 'bin', 'claude');
  const loaded = loadRecipes({
    recipes: [
      { path: 'recipes/pint.jsonc', text: recipeText('pint', [brewerStep('implement', 'coder')]) },
    ],
    brewers: [{ path: 'brewers/coder.md', text: brewerText('coder', { access: 'write' }) }],
  });
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));

  /** Resumes a finished attempt whose session `id` ran on `ranAs`, the Brewery now on `models`. */
  const resume = async (t: TestContext, id: string, ranAs: string, models: Agent) => {
    const store = openSqliteEventStore(':memory:');
    t.after(() => store.close());
    const log = createCommandLog({ store, recipes });
    for (const command of [
      { kind: 'order', batchId: '31-1', order: { issue: 31 } },
      { kind: 'route', batchId: '31-1', recipe: 'pint', reason: 'label', source: 'label' },
      {
        kind: 'record',
        event: eventBuilders['step.started']({
          at: '2026-10-15T12:00:00.000Z',
          batchId: '31-1',
          stepId: 'implement',
          attempt: 1,
          session: { id, agent: ranAs, worktree },
          worktree: { repo: 'acme/api', path: worktree, branch: 'b', commit: 'd'.repeat(40) },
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
    const setup: ResumeSetup = {
      workRoot: join(sep, 'work'),
      repositories: [
        {
          repo: 'acme/api',
          source: 'local',
          base: 'origin/main',
          clone: join(sep, 'clones', 'api'),
          tools: [],
        } as unknown as ServeRepository,
      ],
      models,
      agents: { claude_sub: claudeSub(), other_sub: otherModels() },
      brewers: loaded.brewers,
      claude,
      sandbox: false,
      brewerEnv: { base: {}, forced: {} },
    };
    const { shell } = fakeResumeShell(store, setup, async (_ref, commit) => ({
      path: worktree,
      branch: 'b',
      commit,
    }));
    const started: string[][] = [];
    const result = await runResume(
      { batch: '31-1' },
      {
        ...shell,
        claude: async (program, args) => {
          started.push([program, ...args]);
          return 0;
        },
      },
    );
    return { result, started };
  };

  it('opens a session on the agent it ran as where its step moved to another kind since', async (t) => {
    knowSecondAgent(t);
    const session = '0f8fad5b-d9cb-469f-a165-70867728950e';

    const { result, started } = await resume(t, session, 'claude_sub', otherModels());

    assert.equal(result.exitCode, 0, result.stderr);
    const [program, ...args] = started[0] ?? [];
    assert.equal(program, claude);
    assert.equal(args[args.indexOf('--model') + 1], 'claude-sonnet-5-5');
  });

  it("opens a session with its step's agent where that is another of the same kind", async (t) => {
    const session = '0f8fad5b-d9cb-469f-a165-70867728950e';
    const moved = claudeModels({ standard: 'claude-opus-5-5' });

    const { result, started } = await resume(t, session, 'claude_sub', moved);

    assert.equal(result.exitCode, 0, result.stderr);
    const [, ...args] = started[0] ?? [];
    assert.equal(args[args.indexOf('--model') + 1], 'claude-opus-5-5');
  });

  it("says nothing of claude's keeping of a session another agent no longer has", async (t) => {
    knowSecondAgent(t, { hasSession: () => false });

    const { result, started } = await resume(t, OTHER_ID, 'other_sub', claudeSub());

    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /implement#1 is not on this machine\n?$/);
    assert.deepStrictEqual(started, []);
  });
});
