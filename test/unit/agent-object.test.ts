// The object each agent kind has, and the runner that drives any of them: claude's object builds
// what every default brewer step was started with, and a second agent made for these tests, unlike
// claude in its command, settings and output, runs a step through the same runner. No process starts.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import type {
  AgentProgram,
  AttemptPlan,
  OutputAsk,
  OutputReader,
} from '../../src/brewers/agent.ts';
import { planAttempt } from '../../src/brewers/attempt-plan.ts';
import { attemptSettings } from '../../src/brewers/attempt-settings.ts';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import { claudeArgs, interactiveArgs } from '../../src/brewers/claude-command.ts';
import type { SessionFacts } from '../../src/brewers/claude-init.ts';
import { assembleBrewerPrompt, type BrewerPrompt } from '../../src/brewers/prompt.ts';
import { brewerRunnerWith, type RunnerDeps, realRunnerDeps } from '../../src/brewers/runner.ts';
import type { SendBackPlan } from '../../src/brewers/send-back.ts';
import { checksEnv } from '../../src/checks/setup.ts';
import type { AttemptLimits, AttemptStart } from '../../src/engine/brewer-runner.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { loadRecipes, type StepBrewer } from '../../src/engine/recipe-files.ts';
import type { StreamOptions, StreamResult } from '../../src/platform/processes.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';
import { claudeModels } from '../helpers/models.ts';
import { makeTempDir } from '../helpers/temp-dir.ts';

const SESSION = '00000000-0000-4000-8000-000000000001';
const SETTINGS = '/work/attempt/settings.json';
const START = 'c'.repeat(40);

// --- Every brewer step of every default recipe ---------------------------------------------------

const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
if (!loaded.valid) throw new Error(loaded.problems.join('\n'));
const recipeNames = readdirSync(join(FOEDRUM_DEFAULTS, 'recipes'))
  .filter((file) => file.endsWith('.jsonc'))
  .map((file) => basename(file, '.jsonc'));
const brewerSteps: readonly { name: string; recipe: string; found: StepBrewer }[] =
  recipeNames.flatMap((recipe) =>
    (loaded.recipes.find(recipe)?.steps ?? []).flatMap((id) => {
      const found = loaded.brewers.find(recipe, id);
      return found === undefined ? [] : [{ name: `${recipe}/${id}`, recipe, found }];
    }),
  );

const MODELS = { light: 'haiku', standard: 'sonnet', strong: 'opus', extreme: 'fable' } as const;
const EFFORTS = { small: 'low', moderate: 'medium', larger: 'high', full: 'xhigh' } as const;
const HELPER = { apiKeyHelper: '/home/ann/bin/key-helper' };
const REPO_TOOL = 'Bash(npm test*)';
/** The out docs of the brewers that are given no repository's commands. */
const OWN_TOOLS_ONLY = ['pilotScope', 'pilotFindings', 'pilotPanel', 'scouting'];
const BASE = { PATH: '/home/ann/.volta/bin:/usr/bin', HOME: '/home/ann' };
const FORCED = { GIT_TERMINAL_PROMPT: '0' };

const stepPlan = ({ found }: { found: StepBrewer }, interactive: boolean): AttemptPlan =>
  planAttempt({
    brewer: found.brewer,
    instructions: found.instructions,
    worktree: '/work/tree',
    inputs: [],
    models: { ...claudeModels(MODELS), settings: HELPER },
    repoTools: [REPO_TOOL],
    sandbox: true,
    settingsFile: SETTINGS,
    sessionId: SESSION,
    env: { base: BASE, forced: FORCED, platform: 'linux' },
    ...(interactive && found.interactive !== undefined ? { interactive: found.interactive } : {}),
  });

const GIT_RULES = ['status', 'add', 'rm', 'commit', 'restore'].map((verb) => `Bash(git ${verb} *)`);
const LETTERS = ['a', 'e', 'i', 'n', 'o', 'p', 'q', 's', 'v', 'z'];
/** What a brewer that commits is denied besides its own rules and `git push`. */
const COMMIT_DENIES = [
  ...['add', 'rm', 'commit', 'restore'].map((verb) => `Bash(*${verb} *--pathspec-f*)`),
  ...[
    '*commit* -F*',
    ...LETTERS.map((letter) => `*commit *-${letter}F*`),
    '*commit *--fi=*',
    '*commit *--fi *',
    '*commit *--fil=*',
    '*commit *--fil *',
    '*commit *--file*',
    '*commit* -t*',
    ...LETTERS.map((letter) => `*commit* -${letter}t*`),
    '*commit *--te=*',
    '*commit *--te *',
    '*commit *--tem*',
  ].map((pattern) => `Bash(${pattern})`),
];
const SCOPED: Readonly<Record<string, string>> = {
  Read: 'Read(./**)',
  Grep: 'Read(./**)',
  Glob: 'Read(./**)',
  Edit: 'Edit(./**)',
  Write: 'Edit(./**)',
};

/** What claude is started with for one default brewer step, written out. */
const expectedOf = (found: StepBrewer, interactive: boolean) => {
  const { brewer } = found;
  const committing = brewer.access === 'write' && brewer.git.commit;
  const rules = [
    ...new Set([
      ...brewer.tools.allow,
      ...(committing ? GIT_RULES : []),
      ...(OWN_TOOLS_ONLY.includes(brewer.output.schema) ? [] : [REPO_TOOL]),
    ]),
  ];
  const tools = [...new Set(rules.map((rule) => rule.split('(')[0] ?? ''))];
  const promptFolder = join(dirname(SETTINGS), 'settings.prompt');
  const system = join(dirname(SETTINGS), 'settings.system.md');
  const guards = [
    '--settings',
    SETTINGS,
    '--setting-sources',
    '',
    '--tools',
    tools.join(','),
    '--disable-slash-commands',
    '--strict-mcp-config',
    '--safe-mode',
  ];
  const chosen = ['--model', MODELS[brewer.model], '--effort', EFFORTS[brewer.effort]];
  const headless = (session: '--session-id' | '--resume'): string[] => [
    '--print',
    '--verbose',
    '--output-format',
    'stream-json',
    '--permission-mode',
    'dontAsk',
    '--permission-prompts',
    'none',
    ...chosen,
    ...(brewer.maxTurns === undefined ? [] : ['--max-turns', String(brewer.maxTurns)]),
    ...guards,
    session,
    SESSION,
    '--append-system-prompt-file',
    system,
  ];
  const first = `Read ${join(promptFolder, 'prompt.md')}: it is your task in this session.`;
  const args = interactive
    ? [first, '--session-id', SESSION, ...chosen, ...guards, '--append-system-prompt-file', system]
    : headless('--session-id');
  const settings = {
    ...HELPER,
    permissions: {
      allow: [...new Set(rules.map((rule) => SCOPED[rule] ?? rule))],
      deny: [
        ...new Set([
          ...brewer.tools.deny,
          'AskUserQuestion',
          ...(tools.includes('Bash') ? ['Bash(git push *)'] : []),
          ...(committing ? COMMIT_DENIES : []),
        ]),
      ],
      blockReadsOutsideWorkingDirectories: true,
      ...(interactive ? { additionalDirectories: [promptFolder] } : {}),
    },
    attribution: { commit: '', pr: '', sessionUrl: false },
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      autoAllowBashIfSandboxed: false,
      filesystem: {
        allowRead: ['/home/ann/.volta'],
        denyRead: ['/home/ann/.volta/**/npmrc', '/home/ann/.volta/**/.npmrc'],
      },
    },
  };
  const env = { ...BASE, ...brewer.env, ...FORCED };
  return { args, resumed: headless('--resume'), settings, env };
};

// --- The runner over fakes -----------------------------------------------------------------------

const assembled = assembleBrewerPrompt('Make the tests pass.', []);
if (assembled.kind !== 'assembled') throw new Error('the test prompt was refused');
const prompt: BrewerPrompt = assembled.prompt;

const limits: AttemptLimits = {
  outDoc: { file: 'brew.md', schema: OutDocFrontmatter },
  maxTurns: 3,
  commitsSince: START,
};
const attempt: AttemptStart = { ref: { batchId: '21-1', stepId: 'implement', attempt: 1 }, limits };

const plan = (more: Partial<AttemptPlan> = {}): AttemptPlan => ({
  cwd: '/work/tree',
  env: { PATH: '/usr/bin' },
  prompt,
  call: {
    model: 'claude-haiku-5-5',
    effort: 'low',
    maxTurns: 3,
    tools: ['Read'],
    session: { kind: 'new', id: SESSION },
  },
  permissions: { allow: ['Read'], deny: [], sandbox: false },
  settingsFile: SETTINGS,
  commits: { clone: '/work/clone.git', branch: 'foedrum/21-1/implement/1', baseMerges: [] },
  ...more,
});

const sendBack = (command: string, check: 'typecheck' | 'lint'): SendBackPlan => ({
  checks: [{ check, command, files: false }],
  redTests: [],
  deadlineAt: '2026-10-16T13:00:00.000Z',
  env: { PATH: '/usr/bin' },
  unsandboxed: false,
});

const report = outDoc({ status: 'done', summary: 'Implemented' });

interface Play {
  lines: string[];
  result: StreamResult;
}
const clean: StreamResult = { exitCode: 0, stderr: '' };

/** A runner for `agent` over fakes: each start plays the next of `plays`, the last one again. */
const runnerOf = (
  agent: AgentProgram,
  planned: AttemptPlan,
  plays: readonly Play[],
  options: { failingCheck?: boolean } = {},
) => {
  const log: string[] = [];
  const starts: { file: string; args: readonly string[]; options: StreamOptions }[] = [];
  const written: { file: string; settings: object; starts: number }[] = [];
  const prompted: { file: string; text: string; starts: number }[] = [];
  const waits: number[] = [];
  const answer = (failed: boolean) => ({
    exitCode: failed ? 1 : 0,
    stdout: '',
    stderr: '',
    output: failed ? 'src/a.ts:3 a problem\n' : '',
  });
  const deps: RunnerDeps = {
    agent,
    program: '/opt/agent/bin/agent',
    plan: async () => planned,
    stream: async (file, args, streamOptions) => {
      starts.push({ file, args, options: streamOptions });
      log.push(`start ${args.join(' ').includes('resume') ? 'resumed' : 'new'}`);
      const play = plays[Math.min(starts.length, plays.length) - 1];
      for (const line of play?.lines ?? []) streamOptions.onLine(line);
      return play?.result ?? clean;
    },
    setup: async (command) => {
      log.push(`setup ${command}`);
      return answer(false);
    },
    checks: async (command) => {
      log.push(`check ${command}`);
      return answer(options.failingCheck === true);
    },
    changed: async () => ({ kind: 'listed', paths: ['src/a.ts'] }),
    files: {
      writeSettings: (file, settings) => {
        written.push({ file, settings, starts: starts.length });
      },
      writeSystemPrompt: (file, text) => {
        prompted.push({ file, text, starts: starts.length });
      },
      readOutDoc: () => ({ kind: 'text', text: report }),
      clearOutDoc: () => {},
      restoreOutDoc: () => {},
      copyOutDoc: () => {},
    },
    now: () => new Date('2026-10-16T12:00:00.000Z'),
    wait: async (ms) => {
      waits.push(ms);
    },
    commits: async () => {
      log.push('count');
      return { kind: 'counted', count: 1 };
    },
    scan: async () => {
      log.push('scan');
      return { kind: 'scanned', findings: [] };
    },
    touches: async (_clone, _commit, paths) => ({ kind: 'read', present: new Set(paths) }),
  };
  return { log, starts, written, prompted, waits, runner: brewerRunnerWith(deps) };
};

// --- The second agent ----------------------------------------------------------------------------

const otherSession: SessionFacts = {
  sessionId: SESSION,
  model: 'other-large-1',
  claudeVersion: 'other 0.1',
};

/** Its output is words on a line, not JSON: `ready <session>` and `spent <input> <output>`. */
const readOther = (_asked: OutputAsk): OutputReader => {
  let session: SessionFacts | undefined;
  let usage: ReturnType<OutputReader['facts']>['usage'];
  let lines = 0;
  return {
    read: (line) => {
      lines += 1;
      const [word, first, second] = line.split(' ');
      if (word === 'ready') session = { ...otherSession, sessionId: first ?? '' };
      if (word === 'spent') {
        usage = {
          inputTokens: Number(first),
          outputTokens: Number(second),
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        };
      }
      return 'go';
    },
    facts: () => ({
      ...(session === undefined ? {} : { session }),
      ...(usage === undefined ? {} : { usage }),
      denials: 0,
      deniedTools: [],
      turns: 1,
      lines,
    }),
    receipt: () => ({ complete: true, turns: 1, edits: 0, toolErrors: [], denied: [] }),
    progress: () => ({ lastProgressAt: new Date(0), turnsWithoutProgress: 0 }),
  };
};

const otherAgent: AgentProgram = {
  name: 'other',
  login: { names: ['OTHER_HOME'], prefixes: ['OTHER_KEY_'] },
  lastingRefusal: (stderr) => stderr.includes('no such subcommand'),
  runTask: (planned) => ({
    args: ['exec', '--jsonl', '-m', planned.call.model, '--id', planned.call.session.id],
    env: { ...planned.env, OTHER_MODE: 'batch' },
    stdin: planned.prompt,
    settings: {
      file: '/work/attempt/other.json',
      content: { sandbox_mode: 'workspace-write', writable_roots: [planned.cwd] },
    },
    systemPrompt: { file: '/work/attempt/other.instructions', text: 'The other rules.' },
  }),
  continueTask: (planned, message) => ({
    args: ['exec', 'resume', planned.call.session.id],
    env: { ...planned.env, OTHER_MODE: 'resume' },
    stdin: message,
    settings: {
      file: '/work/attempt/other.json',
      content: { sandbox_mode: 'workspace-write', resumed: true },
    },
  }),
  read: readOther,
};

const otherRun: Play = { lines: [`ready ${SESSION}`, 'spent 7 11'], result: clean };

const otherPlan = (more: Partial<AttemptPlan> = {}): AttemptPlan => {
  const made = plan(more);
  return { ...made, call: { ...made.call, model: 'other-large' } };
};

// --- claude's runs -------------------------------------------------------------------------------

const fixture = (file: string): Play => ({
  lines: readFileSync(join(import.meta.dirname, '..', 'fixtures', 'claude-stream', file), 'utf8')
    .split('\n')
    .filter((line) => line !== ''),
  result: clean,
});

/** claude's line that resumes the session of `plan()`. */
const RESUME_LINE = [
  '--print',
  '--verbose',
  '--output-format',
  'stream-json',
  '--permission-mode',
  'dontAsk',
  '--permission-prompts',
  'none',
  '--model',
  'claude-haiku-5-5',
  '--effort',
  'low',
  '--max-turns',
  '3',
  '--settings',
  SETTINGS,
  '--setting-sources',
  '',
  '--tools',
  'Read',
  '--disable-slash-commands',
  '--strict-mcp-config',
  '--safe-mode',
  '--resume',
  SESSION,
];

/** `agent`, noting which of its two builders was asked, in order. */
const watched = (agent: AgentProgram, asked: string[]): AgentProgram => ({
  get name() {
    return agent.name;
  },
  get login() {
    return agent.login;
  },
  lastingRefusal: (stderr) => agent.lastingRefusal(stderr),
  runTask: (planned) => {
    asked.push('runTask');
    return agent.runTask(planned);
  },
  continueTask: (planned, message) => {
    asked.push('continueTask');
    return agent.continueTask(planned, message);
  },
  read: (ask, startedAt) => agent.read(ask, startedAt),
});

describe("claude's agent object", () => {
  it('every brewer step of every default recipe gets the same claude command, settings and environment as before', () => {
    // The walk reached each recipe but rack, which has no brewer, so none is passed over.
    assert.deepEqual(
      [...new Set(brewerSteps.map(({ recipe }) => recipe))],
      recipeNames.filter((recipe) => recipe !== 'rack'),
    );
    for (const step of brewerSteps) {
      const interactive = step.found.interactive !== undefined;
      const made = stepPlan(step, interactive);
      const want = expectedOf(step.found, interactive);
      const { session, ...call } = made.call;
      const shared = {
        settingsFile: made.settingsFile,
        appendSystemPromptFile: made.systemPrompt?.file,
      };
      const args =
        made.interactive === undefined
          ? claudeArgs({ ...made.call, ...shared })
          : interactiveArgs({
              ...call,
              ...shared,
              sessionId: session.id,
              firstMessage: made.interactive.firstMessage,
            });
      assert.deepEqual(args, want.args, step.name);
      assert.deepEqual(attemptSettings(made.permissions), want.settings, step.name);
      assert.deepEqual(made.env, want.env, step.name);
    }
  });

  it('builds for every default brewer step the command, settings file and environment it had, to start its session and to resume it', () => {
    assert.ok(brewerSteps.length > 0);
    for (const step of brewerSteps) {
      const made = stepPlan(step, false);
      const want = expectedOf(step.found, false);
      const started = claudeAgent.runTask(made);
      const continued = claudeAgent.continueTask(made, prompt);
      for (const [run, args, stdin] of [
        [started, want.args, made.prompt],
        [continued, want.resumed, prompt],
      ] as const) {
        assert.deepEqual([...run.args], args, step.name);
        assert.deepEqual(run.settings, { file: SETTINGS, content: want.settings }, step.name);
        assert.deepEqual(run.systemPrompt, made.systemPrompt, step.name);
        assert.deepEqual(run.env, want.env, step.name);
        assert.equal(run.stdin, stdin, step.name);
      }
    }
  });

  it("names the variables claude's login needs, and a check's and a setup's environment hold none of them", () => {
    const { names, prefixes } = claudeAgent.login;
    assert.deepEqual([...names].sort(), ['CLAUDE_CODE_GIT_BASH_PATH', 'CLAUDE_CONFIG_DIR']);
    assert.deepEqual(prefixes, ['ANTHROPIC_']);
    const held = [...names, ...prefixes.map((prefix) => `${prefix}API_KEY`)];
    const base = Object.fromEntries(held.map((name) => [name, 'of the login']));
    const env = checksEnv({ base: { ...base, PATH: '/usr/bin' }, forced: {} }, 'linux');
    assert.deepEqual(env, { PATH: '/usr/bin' });
  });

  it("has every variable of an agent's env, a key included, denied to sandboxed commands in the settings file", async () => {
    const env = {
      ANTHROPIC_API_KEY: 'a login of the agent',
      ANTHROPIC_BASE_URL: 'https://gateway.example',
      LOG: 'on',
    };
    const planned = plan({
      permissions: { allow: ['Read'], deny: [], sandbox: true, agentSettings: { env } },
    });
    const { written, runner } = runnerOf(claudeAgent, planned, [fixture('success.jsonl')]);
    await runner.start(attempt).ended;
    const [file] = written;
    const settings = file?.settings as { sandbox?: { credentials?: unknown } } | undefined;
    assert.deepEqual(settings?.sandbox?.credentials, {
      files: [],
      envVars: Object.keys(env).map((name) => ({ name, mode: 'deny' })),
    });
  });

  it("starts nothing for an agent whose env setting names a variable the runner sets, claude's own folder too", async () => {
    const agentSettings = { env: { CLAUDE_CONFIG_DIR: '/home/ann/elsewhere' } };
    const planned = plan({
      permissions: { allow: ['Read'], deny: [], sandbox: false, agentSettings },
    });
    const { starts, written, runner } = runnerOf(claudeAgent, planned, [fixture('success.jsonl')]);
    const { ending } = await runner.start(attempt).ended;
    assert.deepEqual(starts, []);
    assert.deepEqual(written, []);
    assert.equal(ending.kind, 'failed');
    assert.match(ending.kind === 'failed' ? ending.reason : '', /at env\.CLAUDE_CONFIG_DIR\b/);
  });

  it('resumes a retry through continueTask, with the same --resume line as before', async () => {
    const asked: string[] = [];
    const resuming = plan();
    const planned = plan({ call: { ...resuming.call, session: { kind: 'resume', id: SESSION } } });
    const { starts, runner } = runnerOf(watched(claudeAgent, asked), planned, [
      fixture('resumed.jsonl'),
    ]);
    const { ending } = await runner.start(attempt).ended;
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
    assert.deepEqual(asked, ['continueTask']);
    assert.deepEqual(
      starts.map(({ args }) => args),
      [RESUME_LINE],
    );
    assert.equal(starts[0]?.options.stdin, prompt);
  });

  it('sends a brewer back after a failed quick check through continueTask, with the same --resume line as before', async () => {
    const asked: string[] = [];
    const planned = plan({ sendBack: sendBack('biome lint', 'lint') });
    const { starts, runner } = runnerOf(
      watched(claudeAgent, asked),
      planned,
      [fixture('success.jsonl'), fixture('resumed.jsonl')],
      { failingCheck: true },
    );
    await runner.start(attempt).ended;
    assert.deepEqual(asked, ['runTask', 'continueTask']);
    assert.deepEqual(starts[1]?.args, RESUME_LINE);
    assert.match(String(starts[1]?.options.stdin), /lint exited with 1/);
  });
});

describe('a second agent, made for the test', () => {
  it('a second agent, made for the test, runs a step from start to report', async () => {
    const { starts, written, prompted, runner } = runnerOf(otherAgent, otherPlan(), [otherRun]);
    const end = await runner.start(attempt).ended;
    assert.equal(starts.length, 1);
    const [started] = starts;
    assert.equal(started?.file, '/opt/agent/bin/agent');
    assert.deepEqual(started?.args, ['exec', '--jsonl', '-m', 'other-large', '--id', SESSION]);
    assert.deepEqual(started?.options.env, { PATH: '/usr/bin', OTHER_MODE: 'batch' });
    assert.equal(started?.options.stdin, prompt);
    assert.equal(started?.options.cwd, '/work/tree');
    assert.equal(started?.options.jobObject, true);
    assert.deepEqual(written, [
      {
        file: '/work/attempt/other.json',
        settings: { sandbox_mode: 'workspace-write', writable_roots: ['/work/tree'] },
        starts: 0,
      },
    ]);
    assert.deepEqual(prompted, [
      { file: '/work/attempt/other.instructions', text: 'The other rules.', starts: 0 },
    ]);
    assert.deepEqual(end.ending, {
      kind: 'succeeded',
      output: { status: 'done', summary: 'Implemented', assumptions: [] },
    });
    assert.deepEqual(end.usage, {
      inputTokens: 7,
      outputTokens: 11,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    });
    assert.deepEqual(end.session, otherSession);
    assert.deepEqual(end.receipt, {
      complete: true,
      turns: 1,
      edits: 0,
      toolErrors: [],
      denied: [],
    });
    assert.equal(end.outDoc, report);
  });

  it('gets its setup, commit count, secret scan and quick checks, and is sent back with what its continueTask built', async () => {
    const planned = otherPlan({
      setup: {
        run: { command: 'npm ci', timeoutMs: 60_000, unsandboxed: false },
        deadlineAt: '2026-10-16T13:00:00.000Z',
        env: { PATH: '/usr/bin' },
      },
      sendBack: sendBack('tsc', 'typecheck'),
    });
    const { log, starts, written, runner } = runnerOf(otherAgent, planned, [otherRun], {
      failingCheck: true,
    });
    const { ending } = await runner.start(attempt).ended;
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
    assert.deepEqual(log, [
      'setup npm ci',
      'start new',
      'count',
      'scan',
      'check tsc',
      'start resumed',
      'count',
      'scan',
    ]);
    const resumed = starts[1];
    assert.deepEqual(resumed?.args, ['exec', 'resume', SESSION]);
    assert.deepEqual(resumed?.options.env, { PATH: '/usr/bin', OTHER_MODE: 'resume' });
    assert.match(String(resumed?.options.stdin), /typecheck exited with 1/);
    assert.deepEqual(written.filter((file) => file.starts === 1).at(-1)?.settings, {
      sandbox_mode: 'workspace-write',
      resumed: true,
    });
  });

  it('is started once when its own list calls its refusal lasting, and the block names it', async () => {
    const refusal = { exitCode: 2, stderr: 'no such subcommand: exec' };
    const { starts, waits, runner } = runnerOf(otherAgent, otherPlan(), [
      { lines: [], result: refusal },
    ]);
    const { ending } = await runner.start(attempt).ended;
    assert.equal(starts.length, 1);
    assert.deepEqual(waits, []);
    assert.equal(ending.kind, 'blocked');
    assert.match(
      ending.kind === 'blocked' ? ending.summary : '',
      /other refused to start: no such subcommand: exec$/,
    );
  });

  it('is started once more after words that are lasting for claude and not on its own list', async () => {
    const refusal = { exitCode: 1, stderr: 'not logged in' };
    const { starts, waits, runner } = runnerOf(otherAgent, otherPlan(), [
      { lines: [], result: refusal },
      otherRun,
    ]);
    const { ending } = await runner.start(attempt).ended;
    assert.equal(starts.length, 2);
    assert.deepEqual(starts[1]?.args, starts[0]?.args);
    assert.deepEqual(waits, [5000]);
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });

  it("has its settings written by the real runner as its object built them, not held to claude's shape", () => {
    const dir = makeTempDir('agent-settings');
    try {
      const deps = realRunnerDeps(
        { agent: otherAgent, program: '/opt/agent/bin/agent', plan: async () => otherPlan() },
        async () => assert.fail('git was run'),
      );
      const file = join(dir.path, 'other.json');
      deps.files.writeSettings(file, { sandbox_mode: 'workspace-write' });
      assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {
        sandbox_mode: 'workspace-write',
      });
    } finally {
      dir.remove();
    }
  });
});
