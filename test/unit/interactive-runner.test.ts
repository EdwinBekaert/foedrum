// The brewer runner of `foedrum resume` on a running batch, with a fake foreground
// claude, fake files and a fake headless runner: a resumed attempt opens claude --resume in its
// worktree with its settings and environment and ends by the out doc the session wrote; a fresh
// one runs headless. No process starts.

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { AttemptPlan } from '../../src/brewers/agent.ts';
import { attemptSettings } from '../../src/brewers/attempt-settings.ts';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import { interactiveArgs, resumeArgs } from '../../src/brewers/claude/command.ts';
import type { AttemptSettings } from '../../src/brewers/claude/permissions.ts';
import {
  headlessRunner,
  type InteractiveRunnerDeps,
  interactiveBrewerRunner,
  interactiveBrewerRunnerWith,
} from '../../src/brewers/interactive-runner.ts';
import { assembleBrewerPrompt } from '../../src/brewers/prompt.ts';
import type { OutDocRead } from '../../src/brewers/runner.ts';
import { terminalEnv } from '../../src/cli/resume.ts';
import type { AttemptLimits, AttemptStart, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { PlanOutDoc } from '../../src/schemas/plan.ts';
import type { BaseMerge } from '../../src/workspace/attempt-commits-git.ts';
import { baseMerge } from '../helpers/base-merge.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';
import { answeringGiven, given } from '../helpers/given-permissions.ts';
import {
  agentSetup,
  anthropicNames,
  brewerEnvOf,
  MACHINE_ANTHROPIC_ENV,
} from '../helpers/serve-brewery.ts';
import { OTHER_ID, sessionAgent } from '../helpers/session-agent.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const t0 = new Date('2026-10-23T12:00:00.000Z');
const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
const assembled = assembleBrewerPrompt('Brew the order.', []);
if (assembled.kind !== 'assembled') throw new Error('the test prompt was refused');

const limits: AttemptLimits = {
  outDoc: { file: 'brew.md', schema: OutDocFrontmatter },
  commitsSince: 'a'.repeat(40),
};
const attempt: AttemptStart = { ref: { batchId: '12-1', stepId: 'brew', attempt: 2 }, limits };
const plan = (kind: 'new' | 'resume'): AttemptPlan => ({
  cwd: resolve('work', 'tree'),
  env: { PATH: '/usr/bin', GIT_TERMINAL_PROMPT: '0' },
  prompt: assembled.prompt,
  call: {
    model: 'claude-haiku-5-5',
    effort: 'low',
    tools: ['Read', 'Write'],
    session: { kind, id },
  },
  permissions: { allow: ['Read', 'Write'], deny: [], sandbox: false },
  settingsFile: resolve('work', 'settings.json'),
  commits: { clone: resolve('clone'), branch: 'foedrum/12-1/brew/1', baseMerges: [] },
});

describe('interactiveBrewerRunnerWith (ADR 0127)', () => {
  let calls: string[];
  let foreground: { program: string; args: readonly string[]; cwd: string; env: object }[];
  let written: OutDocRead;
  let headlessPlans: AttemptPlan[];
  /** The headless runs that were stopped; with `hangs`, a headless run ends only when stopped. */
  let headlessStops: number;
  let hangs: boolean;

  beforeEach(() => {
    calls = [];
    foreground = [];
    written = { kind: 'text', text: outDoc({ status: 'done', summary: 'Brewed by hand' }) };
    headlessPlans = [];
    headlessStops = 0;
    hangs = false;
  });

  const runner = (
    kind: 'new' | 'resume',
    overrides: Partial<InteractiveRunnerDeps> = {},
  ): BrewerRunner =>
    interactiveBrewerRunnerWith({
      claude: '/bin/claude',
      agent: claudeAgent,
      plan: async () => plan(kind),
      headless: (planOf) => ({
        start: (started) => {
          const end = { ending: { kind: 'failed', retryable: true, reason: 'headless' } } as const;
          let settle: () => void = () => {};
          const stopped = new Promise<typeof end>((resolve) => {
            settle = () => resolve(end);
          });
          return {
            ended: planOf(started).then((planned) => {
              headlessPlans.push(planned);
              return hangs ? stopped : end;
            }),
            stop: () => {
              headlessStops++;
              settle();
            },
          };
        },
        progress: () => ({ lastProgressAt: t0, turnsWithoutProgress: 7 }),
      }),
      foreground: async (program, args, cwd, env) => {
        calls.push('claude');
        foreground.push({ program, args, cwd, env });
        return 0;
      },
      terminalEnv: { TERM: 'xterm-256color' },
      platform: 'linux',
      files: {
        writeSettings: (file, settings) => {
          calls.push(`settings ${file} ${JSON.stringify(settings)}`);
        },
        writeSystemPrompt: (file, text) => {
          calls.push(`system prompt ${file} ${JSON.stringify(text)}`);
        },
        writePrompt: (file, text) => {
          calls.push(`prompt ${file} ${JSON.stringify(text)}`);
        },
        readOutDoc: (file, _max, root) => {
          calls.push(`read ${file} in ${root}`);
          return written;
        },
        clearOutDoc: (file, root) => {
          calls.push(`clear ${file} in ${root}`);
        },
        restoreOutDoc: (file, root, copy) => {
          calls.push(`restore ${file} in ${root} from ${copy}`);
        },
      },
      commits: async () => ({ kind: 'counted', count: 1 }),
      scan: async () => ({ kind: 'scanned', findings: [] }),
      touches: async (_clone, _commit, paths) => ({ kind: 'read', present: new Set(paths) }),
      now: () => t0,
      say: (line) => calls.push(`say ${line}`),
      ...overrides,
    });

  it("opens the resumed session in the foreground in its worktree, with the attempt's guards and environment", async () => {
    const { ending, outDoc: text } = await runner('resume').start(attempt).ended;
    const resumed = plan('resume');
    const outFile = resolve(resumed.cwd, 'brew.md');
    assert.deepEqual(calls, [
      `settings ${resumed.settingsFile} ${JSON.stringify(attemptSettings(resumed.permissions))}`,
      `clear ${outFile} in ${resumed.cwd}`,
      `say foedrum resume: opening session ${id} of 12-1 brew#2 in ${resumed.cwd}: finish the step, have the session write brew.md as the brewer's instructions say, then press Ctrl+D twice to leave claude; the batch goes on from its next step`,
      'claude',
      `read ${outFile} in ${resumed.cwd}`,
    ]);
    assert.deepEqual(foreground, [
      {
        program: '/bin/claude',
        args: resumeArgs({
          model: 'claude-haiku-5-5',
          effort: 'low',
          settingsFile: resumed.settingsFile,
          tools: ['Read', 'Write'],
          sessionId: id,
        }),
        cwd: resumed.cwd,
        env: { PATH: '/usr/bin', GIT_TERMINAL_PROMPT: '0', TERM: 'xterm-256color' },
      },
    ]);
    assert.equal(ending.kind, 'succeeded');
    assert.equal(text, (written as { text: string }).text);
  });

  it("writes a session's settings with the rules claude's permissions(rights) gives", async (t) => {
    const asked = answeringGiven(t);
    const written: unknown[] = [];
    const files: InteractiveRunnerDeps['files'] = {
      writeSettings: (_file, settings) => {
        written.push((settings as AttemptSettings).permissions);
      },
      writeSystemPrompt: () => {},
      writePrompt: () => {},
      readOutDoc: () => ({ kind: 'missing' }),
      clearOutDoc: () => {},
      restoreOutDoc: () => {},
    };
    await runner('resume', { files }).start(attempt).ended;
    assert.deepEqual(written, [{ allow: given.allow, deny: given.deny }]);
    assert.ok(asked().length > 0);
    for (const seen of asked()) assert.deepEqual(seen, [['Read', 'Write'], []]);
  });

  // What claude gets, written out: the session as a person drives it, under its guards.
  const promptFolder = resolve('work', 'settings.prompt');
  const interactiveSession = {
    file: resolve(promptFolder, 'prompt.md'),
    firstMessage: 'Read the prompt.',
  };
  const systemFile = resolve('work', 'settings.system.md');
  const guardsOf = [
    '--model',
    'claude-haiku-5-5',
    '--effort',
    'low',
    '--settings',
    resolve('work', 'settings.json'),
    '--setting-sources',
    '',
    '--tools',
    'Read,Edit,Bash',
    '--disable-slash-commands',
    '--strict-mcp-config',
    '--safe-mode',
    '--append-system-prompt-file',
    systemFile,
  ];
  for (const { name, kind, interactive, args } of [
    {
      name: 'a new',
      kind: 'new' as const,
      interactive: interactiveSession,
      args: ['Read the prompt.', '--session-id', id, ...guardsOf],
    },
    {
      name: 'a continued',
      kind: 'resume' as const,
      interactive: undefined,
      args: ['--resume', id, ...guardsOf],
    },
    {
      name: 'a refused',
      kind: 'resume' as const,
      interactive: interactiveSession,
      args: ['--resume', id, 'Read the prompt.', ...guardsOf],
    },
  ]) {
    it(`gives ${name} interactive session the same claude command, settings and environment as before`, async () => {
      const planned: AttemptPlan = {
        ...plan(kind),
        call: { ...plan(kind).call, tools: ['Read', 'Edit', 'Bash'] },
        permissions: {
          allow: ['read', 'edit', 'run(npm test)'],
          deny: ['web-fetch'],
          sandbox: true,
          agentSettings: { apiKeyHelper: '/home/ann/bin/key-helper' },
          ...(interactive === undefined ? {} : { additionalDirectories: [promptFolder] }),
        },
        systemPrompt: { file: systemFile, text: '- Do not push.\n' },
        ...(interactive === undefined ? {} : { interactive }),
      };
      const settings: unknown[] = [];
      const files: InteractiveRunnerDeps['files'] = {
        writeSettings: (file, content) => {
          settings.push({ file, content });
        },
        writeSystemPrompt: () => {},
        writePrompt: () => {},
        readOutDoc: () => ({ kind: 'missing' }),
        clearOutDoc: () => {},
        restoreOutDoc: () => {},
      };
      await runner(kind, { plan: async () => planned, files }).start(attempt).ended;
      assert.deepEqual(foreground, [
        {
          program: '/bin/claude',
          args,
          cwd: resolve('work', 'tree'),
          env: { PATH: '/usr/bin', GIT_TERMINAL_PROMPT: '0', TERM: 'xterm-256color' },
        },
      ]);
      assert.deepEqual(settings, [
        {
          file: resolve('work', 'settings.json'),
          content: {
            apiKeyHelper: '/home/ann/bin/key-helper',
            permissions: {
              allow: ['Read(./**)', 'Edit(./**)', 'Bash(npm test)'],
              deny: ['WebFetch', 'AskUserQuestion', 'Bash(git push *)'],
              blockReadsOutsideWorkingDirectories: true,
              ...(interactive === undefined ? {} : { additionalDirectories: [promptFolder] }),
            },
            attribution: { commit: '', pr: '', sessionUrl: false },
            crossSessionInbound: 'accept',
            sandbox: {
              enabled: true,
              failIfUnavailable: true,
              allowUnsandboxedCommands: false,
              autoAllowBashIfSandboxed: false,
            },
          },
        },
      ]);
    });
  }

  it('names the program from the object in the lines that tell the engineer to exit the session', async () => {
    const { agent } = sessionAgent();
    const resumed: AttemptPlan = {
      ...plan('resume'),
      call: { ...plan('resume').call, session: { kind: 'resume', id: OTHER_ID } },
    };
    const interactive: AttemptPlan = {
      ...resumed,
      interactive: { file: resolve('work', 'settings.prompt.md'), firstMessage: 'Brew.' },
    };
    for (const planned of [resumed, interactive]) {
      await runner('resume', { agent, plan: async () => planned }).start(attempt).ended;
    }
    const exits = calls
      .filter((call) => call.startsWith('say '))
      .map((line) => line.slice(line.indexOf('then press')));
    const exit = 'then press Ctrl+D twice to leave other; the batch goes on from its next step';
    assert.deepEqual(exits, [exit, exit]);
  });

  it('opens nothing for a session id from the log that the agent would not take', async () => {
    const { agent, opened } = sessionAgent();
    // A UUID, which claude takes and the agent in use does not.
    const { ending } = await runner('resume', { agent }).start(attempt).ended;
    assert.deepEqual([opened, foreground], [[], []]);
    assert.equal(ending.kind, 'failed');
    assert.equal(ending.kind === 'failed' && ending.retryable, false);
  });

  // The takeover keeps the engine's rules, for the requests after a compaction too.
  it("writes the attempt's system prompt file after its settings and passes it to the session", async () => {
    const systemPrompt = { file: resolve('work', 'settings.system.md'), text: '- Do not push.\n' };
    const resumed = { ...plan('resume'), systemPrompt };
    await runner('resume', { plan: async () => resumed }).start(attempt).ended;
    const settingsAt = calls.findIndex((call) => call.startsWith('settings '));
    assert.equal(
      calls[settingsAt + 1],
      `system prompt ${systemPrompt.file} ${JSON.stringify(systemPrompt.text)}`,
    );
    assert.deepEqual(
      foreground.map(({ args }) => args),
      [
        resumeArgs({
          model: 'claude-haiku-5-5',
          effort: 'low',
          settingsFile: resumed.settingsFile,
          tools: ['Read', 'Write'],
          sessionId: id,
          appendSystemPromptFile: systemPrompt.file,
        }),
      ],
    );
  });

  it('ends by the out doc the session wrote, as any run: none is a retryable failure', async () => {
    written = { kind: 'missing' };
    const { ending } = await runner('resume').start(attempt).ended;
    assert.deepEqual(ending, {
      kind: 'failed',
      retryable: true,
      reason: 'the out doc brew.md is missing',
    });
  });

  it('needs a commit after the start of a brewer that produces commits, as any run', async () => {
    const none = runner('resume', { commits: async () => ({ kind: 'counted', count: 0 }) });
    const { ending } = await none.start(attempt).ended;
    assert.equal(ending.kind, 'blocked');
  });

  it("counts a resumed session's commits with the base tips the plan names, as any run", async () => {
    const baseMerges = [
      baseMerge('e'.repeat(40), '1'.repeat(40)),
      baseMerge('f'.repeat(40), '2'.repeat(40)),
    ];
    const seen: (readonly BaseMerge[])[] = [];
    const resumed = runner('resume', {
      plan: async () => ({
        ...plan('resume'),
        commits: { clone: resolve('clone'), branch: 'foedrum/12-1/brew/1', baseMerges },
      }),
      commits: async (_clone, _branch, _since, merges) => {
        seen.push(merges);
        return { kind: 'counted', count: 1 };
      },
    });
    await resumed.start(attempt).ended;
    assert.deepEqual(seen, [baseMerges]);
  });

  it('regression test: counts a resumed session with no base tips when the plan names none', async () => {
    const seen: (readonly BaseMerge[])[] = [];
    const resumed = runner('resume', {
      commits: async (_clone, _branch, _since, merges) => {
        seen.push(merges);
        return { kind: 'counted', count: 1 };
      },
    });
    await resumed.start(attempt).ended;
    assert.deepEqual(seen, [[]]);
  });

  it('needs a commit of a session a person ran, though the plan lets its round commit nothing: no quick check runs on its tip', async () => {
    const lenient: AttemptStart = { ...attempt, limits: { ...limits, mayCommitNothing: true } };
    const none = runner('resume', { commits: async () => ({ kind: 'counted', count: 0 }) });
    const { ending } = await none.start(lenient).ended;
    assert.deepEqual(ending, {
      kind: 'blocked',
      blockerKind: 'divergence',
      summary: `the out doc says done, but the brewer made no commit since ${'a'.repeat(7)}: Brewed by hand`,
    });
  });

  it('scans the commits of a done session for secrets on the attempt branch, as any run (ADR 0187)', async () => {
    const scans: string[][] = [];
    const finding = { commit: 'f'.repeat(40), place: 'test/keys.test.ts', kind: 'GitHub token' };
    const found = runner('resume', {
      scan: async (clone, branch, since) => {
        scans.push([clone, branch, since]);
        return { kind: 'scanned', findings: [finding] };
      },
    });
    const { ending } = await found.start(attempt).ended;
    assert.deepEqual(scans, [
      [resolve('clone'), 'foedrum/12-1/brew/1', attempt.limits.commitsSince],
    ]);
    assert.deepEqual(ending, {
      kind: 'failed',
      retryable: true,
      reason:
        "the attempt's commits hold what looks like a secret, or what the scan cannot read: commit ffffffffffff, GitHub token in test/keys.test.ts",
      secrets: true,
    });
  });

  it("checks the paths of a done session's plan, as any run (ADR 0233)", async () => {
    const commit = 'c'.repeat(40);
    written = {
      kind: 'text',
      text: outDoc({
        status: 'done',
        summary: 'Planned by hand',
        subOrders: [
          {
            id: 'api',
            title: 'Build the API',
            repo: 'acme/api',
            size: { lines: 200, mechanism: 'one handler' },
            doneWhen: ['a test passes'],
            touches: [{ path: 'src/api.ts' }],
            recipe: 'tdd',
            why: 'testable',
            ready: true,
          },
        ],
      }),
    };
    const reads: string[][] = [];
    const planning = { ...attempt, limits: { outDoc: { file: 'brew.md', schema: PlanOutDoc } } };
    const touches = [{ repo: 'acme/api', clone: resolve('clone'), commit }];
    const checked = runner('resume', {
      plan: async () => ({ ...plan('resume'), touches }),
      touches: async (clone, at, paths) => {
        reads.push([clone, at, ...paths]);
        return { kind: 'read', present: new Set() };
      },
    });
    const { ending } = await checked.start(planning).ended;
    assert.deepEqual(reads, [[resolve('clone'), commit, 'src/api.ts']]);
    assert.equal(ending.kind, 'failed');
    assert.match(ending.kind === 'failed' ? ending.reason : '', /sub-order api, src\/api\.ts/);
  });

  it("is a failure that names claude's exit code when the session ends with one", async () => {
    const { ending } = await runner('resume', { foreground: async () => 3 }).start(attempt).ended;
    assert.deepEqual(ending, {
      kind: 'failed',
      retryable: true,
      reason: 'the brewer process exited with code 3',
    });
  });

  it('does not start claude when the settings cannot be written', async () => {
    const files = {
      writeSettings: () => {
        throw new Error('EACCES');
      },
      writeSystemPrompt: () => {},
      writePrompt: () => {},
      readOutDoc: () => written,
      clearOutDoc: () => {},
      restoreOutDoc: () => {},
    };
    const { ending } = await runner('resume', { files }).start(attempt).ended;
    assert.deepEqual(ending, {
      kind: 'failed',
      retryable: false,
      reason: 'the brewer could not start: EACCES',
    });
    assert.deepEqual(foreground, []);
  });

  it('does not start claude when the system prompt file cannot be written', async () => {
    const systemPrompt = { file: resolve('work', 'settings.system.md'), text: '- Do not push.\n' };
    const files = {
      writeSettings: () => {},
      writeSystemPrompt: () => {
        throw new Error('EACCES');
      },
      writePrompt: () => {},
      readOutDoc: () => written,
      clearOutDoc: () => {},
      restoreOutDoc: () => {},
    };
    const resumed = { ...plan('resume'), systemPrompt };
    const { ending } = await runner('resume', { files, plan: async () => resumed }).start(attempt)
      .ended;
    assert.deepEqual(ending, {
      kind: 'failed',
      retryable: false,
      reason: 'the brewer could not start: EACCES',
    });
    assert.deepEqual(foreground, []);
  });

  it('reports progress while the session is open, so its lease is renewed and it never stalls, and leaves it open on a stop', async () => {
    let close: (code: number) => void = () => {};
    const open = runner('resume', {
      foreground: () =>
        new Promise((settle) => {
          close = settle;
        }),
    });
    const run = open.start(attempt);
    await new Promise((settle) => setImmediate(settle));
    assert.deepEqual(open.progress(attempt.ref), { lastProgressAt: t0, turnsWithoutProgress: 0 });
    run.stop();
    close(0);
    const { ending } = await run.ended;
    assert.equal(ending.kind, 'succeeded', "the session is the engineer's: a stop does not end it");
    assert.equal(open.progress(attempt.ref), undefined);
  });

  it("gives the brewer's own variables before the terminal's, by name as the platform reads them", async () => {
    const brewerLang = (name: string): AttemptPlan => ({
      ...plan('resume'),
      env: { PATH: '/usr/bin', [name]: 'C.UTF-8' },
    });
    await runner('resume', {
      plan: async () => brewerLang('LANG'),
      terminalEnv: { TERM: 'xterm-256color', LANG: 'de_DE.UTF-8' },
    }).start(attempt).ended;
    // On Windows a name is one variable in any case: the brewer's spelling and value stay.
    await runner('resume', {
      plan: async () => brewerLang('Lang'),
      terminalEnv: { TERM: 'xterm-256color', LANG: 'de_DE.UTF-8' },
      platform: 'win32',
    }).start(attempt).ended;
    assert.deepEqual(
      foreground.map(({ env }) => env),
      [
        { TERM: 'xterm-256color', LANG: 'C.UTF-8', PATH: '/usr/bin' },
        { TERM: 'xterm-256color', Lang: 'C.UTF-8', PATH: '/usr/bin' },
      ],
    );
  });

  it('says the commits were not counted when the plan names no clone, or git fails', async () => {
    const { commits: _, ...cloneless } = plan('resume');
    const none = await runner('resume', { plan: async () => cloneless }).start(attempt).ended;
    const failing = runner('resume', { commits: () => Promise.reject(new Error('git broke')) });
    const broke = await failing.start(attempt).ended;
    const start = 'a'.repeat(7);
    assert.deepEqual(
      [none.ending, broke.ending],
      [
        {
          kind: 'blocked',
          blockerKind: 'environment',
          summary: `the commits since ${start} were not counted: the plan names no clone to count them in`,
        },
        {
          kind: 'blocked',
          blockerKind: 'environment',
          summary: `the commits since ${start} were not counted: git broke`,
        },
      ],
    );
  });

  it('ends an attempt whose claude cannot start as unstartable, and reads no out doc', async () => {
    const broken = runner('resume', {
      foreground: () => Promise.reject(new Error('spawn ENOENT')),
    });
    const { ending } = await broken.start(attempt).ended;
    assert.deepEqual(ending, {
      kind: 'failed',
      retryable: false,
      reason: 'the brewer could not start: spawn ENOENT',
    });
    assert.ok(!calls.some((call) => call.startsWith('read ')));
  });

  it('passes a stop and the progress of an attempt that starts fresh on to its headless run', async () => {
    hangs = true;
    const fresh = runner('new');
    const run = fresh.start(attempt);
    await new Promise((settle) => setImmediate(settle));
    assert.deepEqual(fresh.progress(attempt.ref), { lastProgressAt: t0, turnsWithoutProgress: 7 });
    run.stop();
    await run.ended;
    assert.equal(headlessStops, 1);
  });

  it('stops a fresh attempt stopped before its plan came, once its headless run starts', async () => {
    hangs = true;
    let planned: (value: AttemptPlan) => void = () => {};
    const slow = runner('new', {
      plan: () =>
        new Promise((settle) => {
          planned = settle;
        }),
    });
    const run = slow.start(attempt);
    run.stop();
    planned(plan('new'));
    await run.ended;
    assert.equal(headlessStops, 1);
  });

  it('runs an attempt that starts fresh headless, with its plan, and opens nothing', async () => {
    const { ending } = await runner('new').start(attempt).ended;
    assert.deepEqual(ending, { kind: 'failed', retryable: true, reason: 'headless' });
    assert.deepEqual(headlessPlans, [plan('new')]);
    assert.deepEqual(foreground, []);
  });

  describe("an interactive step's session (ADR 0222)", () => {
    const promptFile = resolve('work', 'settings.prompt.md');
    const systemPrompt = { file: resolve('work', 'settings.system.md'), text: '- Do not push.\n' };
    const firstMessage = `Read ${promptFile}: it is your task in this session.`;
    const interactive = (): AttemptPlan => ({
      ...plan('new'),
      systemPrompt,
      interactive: { file: promptFile, firstMessage },
    });
    const opened = (overrides: Partial<InteractiveRunnerDeps> = {}) =>
      runner('new', { plan: async () => interactive(), ...overrides });

    it('opens a new session in the foreground with the recorded id, its guards and the first message that points at its prompt file', async () => {
      const { ending } = await opened().start(attempt).ended;
      const planned = interactive();
      const outFile = resolve(planned.cwd, 'brew.md');
      assert.deepEqual(calls, [
        `settings ${planned.settingsFile} ${JSON.stringify(attemptSettings(planned.permissions))}`,
        `system prompt ${systemPrompt.file} ${JSON.stringify(systemPrompt.text)}`,
        `prompt ${promptFile} ${JSON.stringify(planned.prompt)}`,
        `clear ${outFile} in ${planned.cwd}`,
        `say foedrum brew: opening session ${id} of 12-1 brew#2 in ${planned.cwd}: work the step through with the session, have it write brew.md as the brewer's instructions say, then press Ctrl+D twice to leave claude; the batch goes on from its next step`,
        'claude',
        `read ${outFile} in ${planned.cwd}`,
      ]);
      assert.deepEqual(
        foreground.map(({ args }) => args),
        [
          interactiveArgs({
            model: 'claude-haiku-5-5',
            effort: 'low',
            settingsFile: planned.settingsFile,
            tools: ['Read', 'Write'],
            sessionId: id,
            appendSystemPromptFile: systemPrompt.file,
            firstMessage,
          }),
        ],
      );
      assert.deepEqual(headlessPlans, []);
      assert.equal(ending.kind, 'succeeded');
    });

    /**
     * The environment the foreground claude gets, opened from a terminal that exports `machine`,
     * as serve's setup and the terminal's own variables make it.
     */
    const foregroundEnvOf = async (
      machine: Record<string, string>,
    ): Promise<Record<string, string>> => {
      const env = brewerEnvOf(agentSetup(undefined, machine));
      await opened({
        plan: async () => ({ ...interactive(), env }),
        terminalEnv: terminalEnv(machine, 'linux'),
      }).start(attempt).ended;
      assert.equal(foreground.length, 1);
      return foreground[0]?.env as Record<string, string>;
    };

    it('an interactive step gets no key of the machine either', async () => {
      const env = await foregroundEnvOf({
        PATH: '/usr/bin',
        TERM: 'xterm-256color',
        ...MACHINE_ANTHROPIC_ENV,
      });
      assert.deepStrictEqual(anthropicNames(env), []);
      assert.deepStrictEqual([env.PATH, env.TERM], ['/usr/bin', 'xterm-256color']);
    });

    // The session reads its prompt from the folder its settings add: it is written there, to the
    // file the first message names, and the settings written before claude opens hold the folder.
    describe("an interactive session's prompt folder", () => {
      const promptFolder = resolve('work', 'settings.prompt');
      const inFolder = (kind: 'new' | 'resume'): AttemptPlan => {
        const planned = { ...plan(kind), systemPrompt };
        return {
          ...planned,
          permissions: { ...planned.permissions, additionalDirectories: [promptFolder] },
          interactive: { file: resolve(promptFolder, 'prompt.md'), firstMessage },
        };
      };
      /** The settings the runner wrote, as claude reads them: parsed from its record of the call. */
      const settingsWritten = () => {
        const call = calls.find((line) => line.startsWith('settings ')) ?? '';
        return JSON.parse(call.slice(call.indexOf('{'))) as {
          permissions: { additionalDirectories?: unknown };
        };
      };

      for (const kind of ['new', 'resume'] as const) {
        it(`writes the settings of a ${kind} session with its prompt's folder, before claude opens`, async () => {
          await runner(kind, { plan: async () => inFolder(kind) }).start(attempt).ended;
          assert.deepEqual(settingsWritten().permissions.additionalDirectories, [promptFolder]);
          assert.ok(
            calls.findIndex((line) => line.startsWith('settings ')) < calls.indexOf('claude'),
            calls.join('\n'),
          );
        });
      }

      it('writes the prompt in the folder the settings add: its file is in that folder', async () => {
        await runner('new', { plan: async () => inFolder('new') }).start(attempt).ended;
        const written = calls.find((line) => line.startsWith('prompt ')) ?? '';
        const [folder] = (settingsWritten().permissions.additionalDirectories ?? []) as string[];
        assert.ok(
          folder !== undefined && written.startsWith(`prompt ${join(folder, 'prompt.md')} `),
          written,
        );
      });
    });

    // The retry of a session whose out doc was refused continues it (#1977): claude --resume with
    // the id, and a first message of the engine's, in the foreground, as for a new session.
    describe('a session resumed after its out doc was refused (#1977)', () => {
      const refusedMessage = `Read ${promptFile}: the out doc brew.md was refused.`;
      const resumedPlan = (): AttemptPlan => ({
        ...plan('resume'),
        systemPrompt,
        interactive: { file: promptFile, firstMessage: refusedMessage },
      });
      const reopened = (overrides: Partial<InteractiveRunnerDeps> = {}) =>
        runner('resume', { plan: async () => resumedPlan(), ...overrides });

      it('opens it in the foreground with --resume, the recorded id, the first message and its guards, never a new session', async () => {
        const { ending } = await reopened().start(attempt).ended;
        const planned = resumedPlan();
        assert.deepEqual(
          foreground.map(({ args }) => args),
          [
            resumeArgs({
              model: 'claude-haiku-5-5',
              effort: 'low',
              settingsFile: planned.settingsFile,
              tools: ['Read', 'Write'],
              sessionId: id,
              appendSystemPromptFile: systemPrompt.file,
              firstMessage: refusedMessage,
            }),
          ],
        );
        const [{ args }] = foreground as [(typeof foreground)[number]];
        assert.deepEqual(args.slice(0, 3), ['--resume', id, refusedMessage]);
        assert.ok(!args.includes('--session-id'), args.join(' '));
        assert.deepEqual(headlessPlans, []);
        assert.equal(ending.kind, 'succeeded');
      });

      it("writes the prompt file the first message points at, with the plan's whole prompt, before claude opens: regression test", async () => {
        await reopened().start(attempt).ended;
        const planned = resumedPlan();
        const wrote = calls.indexOf(`prompt ${promptFile} ${JSON.stringify(planned.prompt)}`);
        assert.ok(wrote !== -1 && wrote < calls.indexOf('claude'), calls.join('\n'));
      });

      it("opens it in brew's runner too, which opens only interactive steps", async () => {
        await reopened({ opensResumed: false }).start(attempt).ended;
        assert.equal(foreground.length, 1);
        assert.deepEqual(foreground[0]?.args.slice(0, 3), ['--resume', id, refusedMessage]);
        assert.deepEqual(headlessPlans, []);
      });

      it('ends by the out doc the resumed session wrote: one that is still refused fails retryably, as any run: regression test', async () => {
        written = { kind: 'text', text: outDoc({ status: 'finished', summary: 'Brewed by hand' }) };
        const { ending } = await reopened().start(attempt).ended;
        assert.equal(ending.kind, 'failed');
        assert.match(
          ending.kind === 'failed' ? ending.reason : '',
          /^the out doc brew\.md is invalid: /,
        );
      });
    });

    describe('its end carries what its plan gave the session, as a headless one does', () => {
      const houseYeast = { selected: ['cents'], cut: ['deadline'], invalid: ['house-yeast/x.md'] };
      const commentsHeard = [{ repo: 'acme/brewery', issue: 12, id: 502 }];
      const given = async (): Promise<AttemptPlan> => ({
        ...interactive(),
        houseYeast,
        commentsHeard,
        setup: {
          run: { command: 'npm ci', timeoutMs: 600_000, unsandboxed: false },
          deadlineAt: '2026-10-23T13:00:00.000Z',
          env: { PATH: '/usr/bin' },
        },
      });
      const setupEnds =
        (exitCode: number): ExecProcess =>
        async () => ({ exitCode, stdout: '', stderr: '', output: '' });
      const cases: { name: string; ends: string; deps: Partial<InteractiveRunnerDeps> }[] = [
        { name: 'that succeeded', ends: 'succeeded', deps: {} },
        {
          name: 'whose claude cannot start',
          ends: 'failed',
          deps: { foreground: () => Promise.reject(new Error('spawn ENOENT')) },
        },
        { name: 'whose setup fails', ends: 'blocked', deps: { setup: setupEnds(1) } },
      ];
      for (const { name, ends, deps } of cases) {
        it(`the rules and the comments, for a session ${name}`, async () => {
          const end = await opened({ plan: given, setup: setupEnds(0), ...deps }).start(attempt)
            .ended;
          assert.equal(end.ending.kind, ends);
          assert.deepEqual(
            { houseYeast: end.houseYeast, commentsHeard: end.commentsHeard },
            { houseYeast, commentsHeard },
          );
        });
      }

      it('the rules and the comments, for a session stopped during its setup', async () => {
        let release = () => {};
        const released = new Promise<void>((settle) => {
          release = settle;
        });
        const setup: ExecProcess = async () => {
          await released;
          return { exitCode: 0, stdout: '', stderr: '', output: '' };
        };
        const running = opened({ plan: given, setup }).start(attempt);
        await new Promise((settle) => setImmediate(settle));
        running.stop();
        release();
        const end = await running.ended;
        assert.equal(end.ending.kind, 'cancelled');
        assert.deepEqual(
          { houseYeast: end.houseYeast, commentsHeard: end.commentsHeard },
          { houseYeast, commentsHeard },
        );
      });

      it('regression test: but no digests of what it read', async () => {
        const read = { brewer: 'b'.repeat(64), inputs: [], comments: [], rules: [] };
        const digested = async () => ({ ...interactive(), read });
        const end = await opened({ plan: digested }).start(attempt).ended;
        assert.equal(end.ending.kind, 'succeeded');
        assert.equal(end.read, undefined);
      });
    });

    it('fails retryably when the session closes without an out doc', async () => {
      written = { kind: 'missing' };
      const { ending } = await opened().start(attempt).ended;
      assert.deepEqual(ending, {
        kind: 'failed',
        retryable: true,
        reason: 'the out doc brew.md is missing',
      });
    });

    it('does not start claude when the prompt file cannot be written', async () => {
      const failing = opened({
        files: {
          writeSettings: () => {},
          writeSystemPrompt: () => {},
          writePrompt: () => {
            throw new Error('disk full');
          },
          readOutDoc: () => written,
          clearOutDoc: () => {},
          restoreOutDoc: () => {},
        },
      });
      const { ending } = await failing.start(attempt).ended;
      assert.deepEqual(foreground, []);
      assert.equal(ending.kind, 'failed');
    });

    it("runs a resumed attempt of any other step headless in brew's runner, which opens only interactive steps", async () => {
      const brews = runner('resume', { opensResumed: false });
      const { ending } = await brews.start(attempt).ended;
      assert.deepEqual(foreground, []);
      assert.deepEqual(headlessPlans, [plan('resume')]);
      assert.deepEqual(ending, { kind: 'failed', retryable: true, reason: 'headless' });
    });
  });

  // The worktree of a resumed session may have been re-added without its install.
  describe("a resumed session's setup (ADR 0163)", () => {
    const withSetup = async (): Promise<AttemptPlan> => ({
      ...plan('resume'),
      setup: {
        run: { command: 'npm ci', timeoutMs: 600_000, unsandboxed: false },
        deadlineAt: '2026-10-23T13:00:00.000Z',
        env: { PATH: '/usr/bin' },
      },
    });
    const setupExec =
      (exitCode: number): ExecProcess =>
      async (file, _args, options) => {
        calls.push(`setup ${file} in ${options.cwd}`);
        const output = exitCode === 0 ? 'added 7 packages' : 'npm ERR! missing lock file';
        return { exitCode, stdout: output, stderr: '', output };
      };

    it('runs the setup in the worktree before it opens the session, and records its reading', async () => {
      const end = await runner('resume', { plan: withSetup, setup: setupExec(0) }).start(attempt)
        .ended;
      const ran = calls.indexOf(`setup npm ci in ${plan('resume').cwd}`);
      assert.ok(ran !== -1 && ran < calls.indexOf('claude'), calls.join('\n'));
      assert.equal(end.ending.kind, 'succeeded');
      assert.deepEqual(end.readings, [
        {
          result: 'exited',
          durationMs: 0,
          setup: true,
          command: 'npm ci',
          exitCode: 0,
          tail: 'added 7 packages',
        },
      ]);
    });

    it('ends blocked on its environment, without opening the session, when the setup fails', async () => {
      const end = await runner('resume', { plan: withSetup, setup: setupExec(1) }).start(attempt)
        .ended;
      assert.ok(!calls.includes('claude'), calls.join('\n'));
      assert.deepEqual(end.ending, {
        kind: 'blocked',
        blockerKind: 'environment',
        summary: 'the setup "npm ci" failed with exit code 1',
      });
      assert.deepEqual(end.readings, [
        {
          result: 'exited',
          durationMs: 0,
          setup: true,
          command: 'npm ci',
          exitCode: 1,
          tail: 'npm ERR! missing lock file',
        },
      ]);
    });

    it('ends cancelled, without opening the session, when the attempt is stopped during the setup', async () => {
      let signal: AbortSignal | undefined;
      let finish = () => {};
      const hanging: ExecProcess = (file, _args, options) => {
        calls.push(`setup ${file}`);
        signal = options.signal;
        return new Promise((done) => {
          const stopped = () =>
            done({ exitCode: null, stdout: '', stderr: '', output: '', killed: 'stopped' });
          finish = stopped;
          options.signal?.addEventListener('abort', stopped);
        });
      };
      const running = runner('resume', { plan: withSetup, setup: hanging }).start(attempt);
      await new Promise((resolve) => setImmediate(resolve));
      running.stop();
      const reached = signal?.aborted === true;
      // Else the process runner ends it at its timeout.
      finish();
      const end = await running.ended;
      assert.equal(reached, true, 'the stop reaches the setup');
      assert.ok(!calls.includes('claude'), calls.join('\n'));
      assert.equal(end.ending.kind, 'cancelled');
    });

    it('reports progress while the setup runs, so the lease of the session is renewed', async () => {
      let finish = () => {};
      const until = new Promise<void>((done) => {
        finish = done;
      });
      const slow: ExecProcess = async (file) => {
        calls.push(`setup ${file}`);
        await until;
        return { exitCode: 0, stdout: '', stderr: '', output: 'added 7 packages' };
      };
      const resumed = runner('resume', { plan: withSetup, setup: slow });
      const running = resumed.start(attempt);
      await new Promise((resolve) => setImmediate(resolve));
      assert.ok(calls.includes('setup npm ci'), calls.join('\n'));
      assert.deepEqual(resumed.progress(attempt.ref), {
        lastProgressAt: t0,
        turnsWithoutProgress: 0,
      });
      finish();
      await running.ended;
    });

    it("keeps the setup's reading when claude cannot open after it", async () => {
      const end = await runner('resume', {
        plan: withSetup,
        setup: setupExec(0),
        foreground: async () => {
          throw new Error('spawn claude ENOENT');
        },
      }).start(attempt).ended;
      assert.equal(end.ending.kind, 'failed');
      assert.deepEqual(end.readings, [
        {
          result: 'exited',
          durationMs: 0,
          setup: true,
          command: 'npm ci',
          exitCode: 0,
          tail: 'added 7 packages',
        },
      ]);
    });
  });

  // An attempt the engine stopped opens no session in the person's terminal: what they did there
  // would never be read.
  describe('a stop before the session opens', () => {
    const interactive = (): AttemptPlan => ({
      ...plan('new'),
      interactive: { file: resolve('work', 'settings.prompt.md'), firstMessage: 'Read it.' },
    });
    const withSetup = (): AttemptPlan => ({
      ...plan('resume'),
      setup: {
        run: { command: 'npm ci', timeoutMs: 600_000, unsandboxed: false },
        deadlineAt: '2026-10-23T13:00:00.000Z',
        env: { PATH: '/usr/bin' },
      },
    });
    const passed = {
      result: 'exited',
      durationMs: 0,
      setup: true,
      command: 'npm ci',
      exitCode: 0,
      tail: 'added 7',
    };
    /**
     * A step whose plan, or setup, waits until `release`; stopped while it plans, it writes no file
     * in the worktree, and stopped during its setup it keeps the setup's reading.
     */
    const cases: {
      name: string;
      deps: (release: Promise<void>) => Partial<InteractiveRunnerDeps>;
      untouched: boolean;
      readings?: readonly object[];
    }[] = [
      {
        name: 'an interactive step stopped while its plan is made',
        deps: (release) => ({ plan: () => release.then(interactive) }),
        untouched: true,
      },
      {
        name: 'a resumed step stopped while its plan is made',
        deps: (release) => ({ plan: () => release.then(() => plan('resume')) }),
        untouched: true,
      },
      {
        name: 'a resumed step stopped during a setup that passes all the same',
        deps: (release) => ({
          plan: async () => withSetup(),
          setup: () =>
            release.then(() => ({ exitCode: 0, stdout: '', stderr: '', output: 'added 7' })),
        }),
        untouched: false,
        readings: [passed],
      },
    ];
    for (const { name, deps, untouched, readings } of cases) {
      it(`${name} ends cancelled, without opening claude`, async () => {
        let release = () => {};
        const released = new Promise<void>((settle) => {
          release = settle;
        });
        const running = runner('resume', deps(released)).start(attempt);
        await new Promise((settle) => setImmediate(settle));
        running.stop();
        release();
        const end = await running.ended;
        assert.deepEqual(foreground, []);
        assert.deepEqual(end.ending, { kind: 'cancelled' });
        assert.deepEqual(end.readings, readings);
        if (untouched) assert.deepEqual(calls, []);
      });
    }
  });

  // The session resumed after a turn overrun finishes the out doc it wrote.
  it('puts back the out doc of a session that ran out of turns, and clears none', async () => {
    const outDocFrom = resolve('work', 'attempt', '1.out.md');
    const resumed = plan('resume');
    await runner('resume', { plan: async () => ({ ...resumed, outDocFrom }) }).start(attempt).ended;
    const outFile = resolve(resumed.cwd, 'brew.md');
    assert.ok(
      calls.includes(`restore ${outFile} in ${resumed.cwd} from ${outDocFrom}`),
      calls.join('\n'),
    );
    assert.ok(!calls.some((call) => call.startsWith('clear ')), calls.join('\n'));
  });

  // The real machine's files put the overrun's copy back.
  describe('interactiveBrewerRunner: the out doc of a session that ran out of turns', () => {
    let dir: TempDir;
    beforeEach(() => {
      dir = makeTempDir('interactive-restore');
    });
    afterEach(() => dir.remove());

    it('opens the session with the copy back in its worktree', async () => {
      const worktree = join(dir.path, 'tree');
      mkdirSync(worktree);
      const outDocFrom = join(dir.path, '1.out.md');
      writeFileSync(outDocFrom, 'the work the overrun wrote');
      let seen: string | undefined;
      const resume = interactiveBrewerRunner({
        claude: '/bin/claude',
        plan: async () => ({
          ...plan('resume'),
          cwd: worktree,
          settingsFile: join(dir.path, 'settings.json'),
          outDocFrom,
        }),
        foreground: async () => {
          seen = readFileSync(join(worktree, 'brew.md'), 'utf8');
          return 0;
        },
        terminalEnv: {},
        platform: 'linux',
        say: () => {},
        setup: async () => {
          throw new Error('no setup runs');
        },
      });
      // No commits to count, so no git runs.
      await resume.start({ ...attempt, limits: { outDoc: limits.outDoc } }).ended;
      assert.equal(seen, 'the work the overrun wrote');
    });
  });

  describe('headlessRunner: a fresh attempt of a resume (ADR 0163)', () => {
    let dir: TempDir;
    beforeEach(() => {
      dir = makeTempDir('headless-setup');
    });
    afterEach(() => dir.remove());

    // The real runner reaches its checks only after claude and git ran, so the factory is given
    // the builder of the runner.
    it('hands the runner it builds the process runner of the checks before its end', () => {
      const unused: ExecProcess = async () => assert.fail('nothing runs');
      const checks: ExecProcess = async () => assert.fail('no check runs');
      const handed: (ExecProcess | undefined)[] = [];
      headlessRunner('/opt/claude/bin/claude', unused, checks, (options) => {
        handed.push(options.checks);
        return { start: () => assert.fail('no attempt starts'), progress: () => undefined };
      })(async () => assert.fail('no plan is made'));
      assert.equal(handed.length, 1);
      assert.equal(handed[0], checks);
    });

    it("runs the fresh attempt's setup through the given process runner, before claude", async () => {
      const started: string[] = [];
      const failing: ExecProcess = async (file) => {
        started.push(file);
        // A setup that fails, so claude never starts.
        return { exitCode: 1, stdout: '', stderr: '', output: 'npm ERR!' };
      };
      const fresh = async (): Promise<AttemptPlan> => ({
        ...plan('new'),
        settingsFile: join(dir.path, 'settings.json'),
        setup: {
          run: { command: 'npm ci', timeoutMs: 600_000, unsandboxed: false },
          deadlineAt: new Date(Date.now() + 3_600_000).toISOString(),
          env: { PATH: '/usr/bin' },
        },
      });
      const end = await headlessRunner('/opt/claude/bin/claude', failing)(fresh).start(attempt)
        .ended;
      assert.deepEqual(started, ['npm ci']);
      assert.deepEqual(end.ending, {
        kind: 'blocked',
        blockerKind: 'environment',
        summary: 'the setup "npm ci" failed with exit code 1',
      });
    });
  });
});
