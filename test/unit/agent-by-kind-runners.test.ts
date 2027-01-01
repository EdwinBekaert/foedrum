// A run takes the program of the agent its plan's kind names, and its settings file is what that
// agent's object wrote: the headless and interactive runners, their factories, the sanitizer and a
// small fix, with a second kind of agent that picks its own session ids. No process starts.

import assert from 'node:assert/strict';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import type { AgentProgram, AttemptPlan } from '../../src/brewers/agent.ts';
import { programOf } from '../../src/brewers/agents.ts';
import { writeAttemptSettings } from '../../src/brewers/attempt-settings.ts';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import {
  headlessRunner,
  type InteractiveRunnerDeps,
  interactiveBrewerRunner,
  interactiveBrewerRunnerWith,
} from '../../src/brewers/interactive-runner.ts';
import { brewerRunnerWith, type RunnerDeps, realRunnerDeps } from '../../src/brewers/runner.ts';
import { brewerSanitizer } from '../../src/brewers/sanitizer-run.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import { fixSessionOf } from '../../src/cli/serve-fix.ts';
import type { AttemptStart, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import type { ExecProcess, StreamProcess } from '../../src/platform/processes.ts';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import { readDoc } from '../../src/schemas/read.ts';
import type { AttemptWorktrees } from '../../src/workspace/attempt-worktrees-git.ts';
import { ok } from '../helpers/attempt-worktrees.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';
import { lateIdAgent } from '../helpers/late-id-agent.ts';
import { agentsFile, otherModels } from '../helpers/models.ts';
import { issuePart } from '../helpers/order-secrets.ts';
import {
  attempt,
  clean,
  type ProgramPaths,
  plan,
  report,
  runnerOf,
} from '../helpers/played-runner.ts';
import { webConfig } from '../helpers/review-verdict.ts';
import { local, serveInputs } from '../helpers/serve-brewery.ts';
import { knowSecondAgent } from '../helpers/session-agent.ts';
import { makeTempDir } from '../helpers/temp-dir.ts';

const OTHER_PROGRAM = '/opt/other/bin/other';
/** Settings in a format of the agent's own, which is no JSON. */
const OWN_FORMAT = 'sandbox = "workspace-write"\n[login]\nhome = "/home/ann/.other"\n';

const pickOther =
  (other: AgentProgram = lateIdAgent().agent) =>
  (kind: string) =>
    kind === 'other' ? other : undefined;
const otherPath = (name: string) => (name === 'other' ? OTHER_PROGRAM : undefined);
const noProcess: ExecProcess = async () => assert.fail('no process runs');

const newCall = { ...plan().call, session: { kind: 'new' as const, id: '' } };

const tempFolder = (t: TestContext): string => {
  const dir = makeTempDir('agent-by-kind');
  t.after(() => dir.remove());
  return dir.path;
};

describe('the program a headless run starts', () => {
  it("is that of the plan's kind, with the command line its object built", async () => {
    const { runner, starts } = runnerOf(
      claudeAgent,
      plan({ kind: 'other', call: newCall }),
      [{ lines: [], result: clean }],
      { programOf: pickOther(), programPath: otherPath },
    );

    await runner.start(attempt).ended;

    assert.deepStrictEqual(
      starts.map(({ file, args }) => [file, ...args]),
      [[OTHER_PROGRAM, 'run']],
    );
  });

  it("is none where the program of the plan's kind is not installed, which the attempt names", async () => {
    const { runner, starts } = runnerOf(
      claudeAgent,
      plan({ kind: 'other', call: newCall }),
      [{ lines: [], result: clean }],
      { programOf: pickOther(), programPath: () => undefined },
    );

    const { ending } = await runner.start(attempt).ended;

    assert.deepStrictEqual(starts, []);
    assert.match('reason' in ending ? ending.reason : ending.kind, /\bother\b/);
  });

  it('is the one the runner was given for a plan of the agent in use', async () => {
    const { runner, starts } = runnerOf(
      claudeAgent,
      plan({ kind: 'claude' }),
      [{ lines: [], result: clean }],
      { programOf, programPath: () => '/found/on/path/claude' },
    );

    await runner.start(attempt).ended;

    assert.equal(starts[0]?.file, '/opt/agent/bin/agent');
  });

  it("is looked up on the PATH by headlessRunner's runner", (t) => {
    const folder = tempFolder(t);
    const name = 'foedrum-test-program';
    const file = join(folder, process.platform === 'win32' ? `${name}.cmd` : name);
    writeFileSync(file, '');
    chmodSync(file, 0o755);
    const before = process.env.PATH;
    process.env.PATH = `${folder}${delimiter}${before ?? ''}`;
    t.after(() => {
      process.env.PATH = before;
    });
    const given: ProgramPaths[] = [];
    headlessRunner('/opt/claude/bin/claude', noProcess, undefined, (options) => {
      given.push(options as ProgramPaths);
      return { start: () => assert.fail('nothing starts'), progress: () => undefined };
    })(async () => plan());

    const find = given[0]?.programPath;

    assert.ok(find !== undefined, 'headlessRunner gives its runner no lookup of a program');
    assert.equal(find(name)?.toLowerCase(), file.toLowerCase());
    assert.equal(find('foedrum-absent-program'), undefined);
  });
});

/** A session of the second agent, which a person would work in. */
const interactivePlan = (folder: string, kind = 'other'): AttemptPlan =>
  plan({
    cwd: folder,
    kind,
    call: newCall,
    settingsFile: join(folder, 'settings.json'),
    interactive: { file: join(folder, 'prompt.md'), firstMessage: 'Read it.' },
  });

const interactive = (more: Partial<InteractiveRunnerDeps> & ProgramPaths) => {
  const programs: string[] = [];
  const deps: InteractiveRunnerDeps & ProgramPaths = {
    claude: '/opt/claude/bin/claude',
    agent: claudeAgent,
    programOf: pickOther(),
    plan: async () => interactivePlan(resolve('work')),
    headless: () => assert.fail('no attempt runs headless'),
    foreground: async (program) => {
      programs.push(program);
      return 0;
    },
    terminalEnv: {},
    platform: 'linux',
    files: {
      writeSettings: () => {},
      writeSystemPrompt: () => {},
      writePrompt: () => {},
      readOutDoc: () => ({ kind: 'text', text: report }),
      clearOutDoc: () => {},
      restoreOutDoc: () => {},
    },
    commits: async () => ({ kind: 'counted', count: 1 }),
    scan: async () => ({ kind: 'scanned', findings: [] }),
    touches: async (_clone, _commit, paths) => ({ kind: 'read', present: new Set(paths) }),
    now: () => new Date('2026-10-16T12:00:00.000Z'),
    say: () => {},
    wait: () => new Promise(() => {}),
    ...more,
  };
  return { programs, runner: interactiveBrewerRunnerWith(deps) };
};

describe('the program a session with the engineer opens', () => {
  it("is that of the plan's kind", async () => {
    const { programs, runner } = interactive({ programPath: otherPath });

    await runner.start(attempt).ended;

    assert.deepStrictEqual(programs, [OTHER_PROGRAM]);
  });

  it("opens nothing where the program of the plan's kind is not installed, which the attempt names", async () => {
    const { programs, runner } = interactive({ programPath: () => undefined });

    const { ending } = await runner.start(attempt).ended;

    assert.deepStrictEqual(programs, []);
    assert.match('reason' in ending ? ending.reason : ending.kind, /\bother\b/);
  });

  it('opens the one the runner was given for a plan of the agent in use', async () => {
    const { programs, runner } = interactive({
      programPath: () => '/found/on/path/claude',
      // claude's own sessions start with an id the runner chose.
      plan: async () => ({
        ...interactivePlan(resolve('work'), 'claude'),
        call: plan().call,
      }),
    });

    await runner.start(attempt).ended;

    assert.deepStrictEqual(programs, ['/opt/claude/bin/claude']);
  });

  it("is looked up on the PATH by interactiveBrewerRunner's runner", async (t) => {
    const folder = tempFolder(t);
    const name = 'foedrum-test-program';
    const file = join(folder, process.platform === 'win32' ? `${name}.cmd` : name);
    writeFileSync(file, '');
    chmodSync(file, 0o755);
    const before = process.env.PATH;
    process.env.PATH = `${folder}${delimiter}${before ?? ''}`;
    t.after(() => {
      process.env.PATH = before;
    });
    const { agent } = lateIdAgent();
    knowSecondAgent(t, {
      ...agent,
      name,
      openSession: ({ env, settingsFile }) => ({
        args: ['talk'],
        env,
        settings: { file: settingsFile, content: OWN_FORMAT as unknown as object },
      }),
    });
    const programs: string[] = [];
    const runner = interactiveBrewerRunner({
      claude: '/opt/claude/bin/claude',
      plan: async () => {
        // No branch of its own, so no git is asked for its commits.
        const { commits: _, ...uncommitted } = interactivePlan(folder, name);
        return uncommitted;
      },
      setup: noProcess,
      foreground: async (program) => {
        programs.push(program);
        return 0;
      },
      terminalEnv: {},
      platform: 'linux',
      say: () => {},
    });

    const { ending } = await runner.start(attempt).ended;

    assert.deepStrictEqual(
      programs.map((program) => program.toLowerCase()),
      [file.toLowerCase()],
      JSON.stringify(ending),
    );
  });
});

describe("the settings file of an agent's own format", () => {
  it('is written by the headless runner exactly as the object wrote it', (t) => {
    const file = join(tempFolder(t), 'settings.other');
    const { files } = realRunnerDeps({
      agent: claudeAgent,
      program: '/opt/claude/bin/claude',
      plan: async () => plan(),
    });

    files.writeSettings(file, OWN_FORMAT as unknown as object);

    assert.equal(readFileSync(file, 'utf8'), OWN_FORMAT);
  });

  it('is written by the writer of sessions exactly as the object wrote it', (t) => {
    const file = join(tempFolder(t), 'settings.other');

    assert.doesNotThrow(() => writeAttemptSettings(file, OWN_FORMAT as unknown as object));

    assert.equal(readFileSync(file, 'utf8'), OWN_FORMAT);
  });

  it("leaves claude's data written by the headless runner as indented JSON", (t) => {
    const file = join(tempFolder(t), 'settings.json');
    const { files } = realRunnerDeps({
      agent: claudeAgent,
      program: '/opt/claude/bin/claude',
      plan: async () => plan(),
    });

    files.writeSettings(file, { apiKeyHelper: '/home/ann/bin/key-helper' });

    assert.equal(
      readFileSync(file, 'utf8'),
      '{\n  "apiKeyHelper": "/home/ann/bin/key-helper"\n}\n',
    );
  });
});

/**
 * The shell's runner over fakes, claude in use: each start is collected in `starts`, and the run
 * leaves the out doc `text`.
 */
const shellRunner =
  (starts: string[][], text: string) =>
  (claude: string, planOf: (start: AttemptStart) => Promise<AttemptPlan>): BrewerRunner => {
    const stream: StreamProcess = async (file, args) => {
      starts.push([file, ...args]);
      return { exitCode: 0, stderr: '' };
    };
    const deps: RunnerDeps & ProgramPaths = {
      ...realRunnerDeps({ agent: claudeAgent, programOf, program: claude, plan: planOf }),
      programPath: otherPath,
      stream,
      files: {
        writeSettings: () => {},
        writeSystemPrompt: () => {},
        readOutDoc: () => ({ kind: 'text', text }),
        clearOutDoc: () => {},
        restoreOutDoc: () => {},
        copyOutDoc: () => {},
      },
      commits: async () => ({ kind: 'counted', count: 0 }),
      scan: async () => ({ kind: 'scanned', findings: [] }),
    };
    return brewerRunnerWith(deps);
  };

const sanitizerFile = join(FOEDRUM_DEFAULTS, 'brewers', 'sanitizer.md');

const sanitize = async (starts: string[][], plans: AttemptPlan[]) => {
  const read = readDoc(readFileSync(sanitizerFile, 'utf8'), BrewerFrontmatter);
  assert.ok(read.valid, read.valid ? '' : read.reason);
  const text = outDoc({
    status: 'done',
    summary: 'Cleaned.',
    parts: [{ id: 'issue', unchanged: true }],
  });
  const run = brewerSanitizer({
    brewer: { brewer: read.frontmatter, instructions: read.body },
    models: otherModels(),
    sandbox: false,
    env: { base: {}, forced: {} },
    workRoot: join('work', 'root'),
    claude: '/opt/claude/bin/claude',
    runner: (claude, planOf) =>
      shellRunner(starts, text)(claude, async (start) => {
        const made = await planOf(start);
        plans.push(made);
        return made;
      }),
    clock: () => new Date('2026-11-10T12:00:00.000Z'),
    files: { makeFolder: () => {}, removeFolder: () => {} },
    platform: 'linux',
  });
  return run([{ part: issuePart, by: 'alice', text: 'Dark theme' }]);
};

describe('the sanitizer on an agent of another kind', () => {
  it("starts that agent's program with the command line its object built", async (t) => {
    knowSecondAgent(t, lateIdAgent().agent);
    const starts: string[][] = [];

    assert.deepStrictEqual(await sanitize(starts, []), [{ part: issuePart, unchanged: true }]);

    assert.deepStrictEqual(starts, [[OTHER_PROGRAM, 'run']]);
  });

  it('starts its new session without an id where the agent picks its own', async (t) => {
    knowSecondAgent(t, lateIdAgent().agent);
    const plans: AttemptPlan[] = [];

    await sanitize([], plans);

    assert.deepStrictEqual(
      plans.map(({ call }) => call.session),
      [{ kind: 'new', id: '' }],
    );
  });
});

describe('a small fix on an agent of another kind', () => {
  const HEAD = '12'.repeat(20);

  const fix = async (t: TestContext, starts: string[][], plans: AttemptPlan[]) => {
    knowSecondAgent(t, lateIdAgent().agent);
    const workRoot = tempFolder(t);
    const { files } = serveInputs();
    const models = { light: 'claude-haiku-5-5', standard: 'claude-sonnet-5-6' };
    const made = serveSetup(
      serveInputs({
        files: {
          ...files,
          config: webConfig(),
          local: local({ workRoot }),
          models: agentsFile({ claude_sub: { models, efforts: { moderate: 'medium' } } }),
          brewery: readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')),
        },
      }),
    );
    if (made.kind !== 'ready') return assert.fail(made.problems.join('; '));
    const session = fixSessionOf({
      setup: { ...made.setup, workRoot, models: otherModels() },
      git: async () => ok(`${HEAD}\n`),
      platform: 'linux',
      worktrees: async () =>
        ({
          create: async () => ({ path: workRoot, branch: 'foedrum/12-1/small-fix/1' }),
        }) as unknown as AttemptWorktrees,
      runner: (claude, planOf) =>
        shellRunner(starts, report)(claude, async () => {
          const planned = await planOf();
          plans.push(planned);
          return planned;
        }),
    });
    return session(
      {
        batchId: '12-1',
        pullRequest: 'https://github.com/acme/web/pull/1',
        head: HEAD,
        brewer: 'finer-fine',
        order: 'Inline the helper halve.',
      },
      new AbortController().signal,
    );
  };

  it("runs the fix on that agent's program with the command line its object built", async (t) => {
    const starts: string[][] = [];

    await fix(t, starts, []);

    assert.deepStrictEqual(starts, [[OTHER_PROGRAM, 'run']]);
  });

  it("starts the fix's new session without an id where the agent picks its own", async (t) => {
    const plans: AttemptPlan[] = [];

    await fix(t, [], plans);

    assert.deepStrictEqual(
      plans.map(({ call }) => call.session),
      [{ kind: 'new', id: '' }],
    );
  });
});
