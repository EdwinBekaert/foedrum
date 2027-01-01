// The version and the login check each agent's object names, as doctor and the Barkeeper ask for
// them. The machine's tools only answer: no test starts claude or reaches its login.

import assert from 'node:assert/strict';
import { basename } from 'node:path';
import { after, describe, it, type TestContext } from 'node:test';
import type { AgentProgram, ServeFacts } from '../../src/brewers/agent.ts';
import { type DoctorFacts, diagnose, type ToolName, type ToolRun } from '../../src/cli/doctor.ts';
import { agentChecks } from '../../src/cli/doctor-agent.ts';
import { type DoctorShell, gatherDoctorFacts } from '../../src/cli/doctor-facts.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { agentBrewery, answered, doctorOn, machine, resolve } from '../helpers/agent-checks.ts';
import { barkeeperSession } from '../helpers/barkeeper-session.ts';
import { linux, ran } from '../helpers/doctor-facts.ts';
import { lateIdAgent } from '../helpers/late-id-agent.ts';
import { agentsFile, otherModels } from '../helpers/models.ts';
import { config } from '../helpers/serve-brewery.ts';
import { knowSecondAgent, onClaude } from '../helpers/session-agent.ts';

const dirs: { remove: () => void }[] = [];
after(() => {
  for (const dir of dirs) dir.remove();
});

const onClaudeVersion = (version: string): DoctorFacts => ({
  ...linux({ claude: ran('/usr/bin/claude', `${version} (Claude Code)\n`) }),
  config: config(),
  models: agentsFile({
    claude_sub: { models: { light: 'haiku', standard: 'sonnet' }, efforts: { small: 'low' } },
  }),
});

/** Doctor's problems that name `needed` as a version. */
const naming = (facts: DoctorFacts, needed: string) =>
  diagnose(facts).problems.filter(({ what, fix }) => `${what} ${fix}`.includes(needed));

/** The second agent, which needs version 9.0.0 of its program. */
const needy = (more: Partial<AgentProgram> = {}) => ({
  ...lateIdAgent().agent,
  ...more,
  neededVersion: [9, 0, 0] as const,
});

/** The facts of a machine with the second agent's program, beside claude's. */
const withOther = (version: string, more: Partial<DoctorFacts> = {}): DoctorFacts => {
  const facts = linux();
  const tools: Record<string, ToolRun | undefined> = {
    ...facts.tools,
    other: ran('/usr/bin/other', `${version}\n`),
  };
  return { ...facts, tools: tools as Record<ToolName, ToolRun | undefined>, ...more };
};

const checksOfOther = (facts: DoctorFacts) =>
  agentChecks('other_sub', otherModels(), ['standard'], facts);

describe('doctor and the version an agent needs', () => {
  it('reports a claude older than 2.1.295, naming both versions', () => {
    const [problem, ...more] = naming(onClaudeVersion('2.1.294'), '2.1.295');

    assert.deepStrictEqual(more, []);
    assert.match(`${problem?.what} ${problem?.fix}`, /claude/);
    assert.match(`${problem?.what} ${problem?.fix}`, /2\.1\.294/);
  });

  it('reports nothing of a claude of 2.1.295', () => {
    assert.deepStrictEqual(naming(onClaudeVersion('2.1.295'), '2.1.295'), []);
  });

  it("asks claude's object which version it needs", (t) => {
    onClaude(t, 'neededVersion', [9, 0, 0]);

    assert.equal(naming(onClaudeVersion('2.1.301'), '9.0.0').length, 1);
  });

  it('reports the program of an agent of another kind where it is older than its object needs', (t) => {
    knowSecondAgent(t, needy());

    const problems = checksOfOther(withOther('8.0.0'))?.problems ?? [];

    const said = problems.map(({ what, fix }) => `${what} ${fix}`);
    assert.equal(said.length, 1, said.join('\n'));
    assert.match(said[0] ?? '', /\bother\b/);
    assert.match(said[0] ?? '', /8\.0\.0/);
    assert.match(said[0] ?? '', /9\.0\.0/);
  });

  it("asks whether an agent of another kind can serve by its own program's version", (t) => {
    const asked: ServeFacts[] = [];
    knowSecondAgent(
      t,
      needy({
        canServe: (_model, facts) => {
          asked.push(facts);
          return { serves: true };
        },
      }),
    );

    checksOfOther(withOther('9.1.0'));

    assert.ok(asked.length > 0);
    for (const { version } of asked) assert.equal(version?.output, '9.1.0\n');
  });
});

describe('the facts doctor gathers for an agent of another kind', () => {
  it("asks that agent's program for its version and its login", async (t) => {
    knowSecondAgent(t, { loginCheckArgs: ['whoami'] } as Partial<AgentProgram>);
    const calls: string[] = [];
    const tools = machine();
    const exec: ExecProcess = async (file, args, options) => {
      if (basename(file) !== 'other') return tools.exec(file, args, options);
      calls.push(args.join(' '));
      return args[0] === 'whoami' ? answered(3) : answered(0, '9.4.0\n');
    };
    // The kinds of the agents in use: models.jsonc does not take the second kind yet.
    const shell: DoctorShell & { agentKinds: readonly string[] } = {
      exec,
      resolve,
      platform: 'linux',
      kernelRelease: '6.8.0',
      node: '24.11.0',
      execPath: '/made-up/bin/node',
      cwd: '/made-up/brewery',
      env: { PATH: '/usr/bin', HOME: '/home/ann' },
      askLogin: true,
      agentKinds: ['other'],
    };

    const facts = await gatherDoctorFacts(shell);

    assert.deepStrictEqual(calls.sort(), ['--version', 'whoami']);
    const gathered = facts.tools as Readonly<Record<string, ToolRun | undefined>>;
    assert.equal(gathered.other?.output, '9.4.0\n');
    assert.equal(facts.login?.exitCode, 3);
  });
});

describe('doctor and the login check of an agent', () => {
  it("names the check of the agent's object where it could not be made", (t) => {
    const other = { ...lateIdAgent().agent, loginCheckArgs: ['whoami'] };
    knowSecondAgent(t, other);

    const checks = checksOfOther(withOther('9.1.0', { login: { exitCode: 2, output: '' } }));

    assert.deepStrictEqual(
      checks?.problems.map(({ fix }) => fix),
      ['check that other whoami works'],
    );
  });

  it("asks claude for its login with the words of claude's object", async (t) => {
    onClaude(t, 'loginCheckArgs', ['whoami']);
    const brewery = agentBrewery();
    dirs.push(brewery);
    const asked = machine();

    await doctorOn(brewery.path, asked.exec);

    const words = asked.calls
      .filter(({ file }) => basename(file) === 'claude')
      .map(({ args }) => args.join(' '))
      .sort();
    assert.deepStrictEqual(words, ['--version', 'whoami']);
  });
});

describe("the version the Barkeeper's claude needs", () => {
  it("is the one claude's object names", async (t: TestContext) => {
    onClaude(t, 'neededVersion', [9, 0, 0]);
    const barkeeper = barkeeperSession({}, { claudeVersion: '2.1.310 (Claude Code)\n' });
    t.after(() => barkeeper.remove());

    const result = await barkeeper.run();

    assert.equal(barkeeper.starts.length, 0, result.stderr);
    assert.match(result.stderr, /9\.0\.0/);
  });
});
