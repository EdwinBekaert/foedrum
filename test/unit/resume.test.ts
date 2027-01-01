// `foedrum resume` with an in-memory event store, fake worktrees and a fake claude that
// records its arguments, the folder it ran in and its environment: which attempt it opens, the
// worktree recreated at its recorded commit, the settings written again, and the lease that claims
// the worktree.

import assert from 'node:assert/strict';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { settingsFileOf } from '../../src/brewers/attempt-session.ts';
import { attemptSettings } from '../../src/brewers/attempt-settings.ts';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import type { AttemptSettings } from '../../src/brewers/claude/permissions.ts';
import { type ResumeSetup, type ResumeShell, runResume } from '../../src/cli/resume.ts';
import { type ServeRepository, serveSetup } from '../../src/cli/serve-config.ts';
import { attemptKey } from '../../src/engine/attempt-key.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { RecordedEvent } from '../../src/engine/decide.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { worktreeClaims } from '../../src/engine/worktree-claims.ts';
import type { AttemptRef } from '../../src/workspace/attempt-worktrees.ts';
import { brewerText, recipeFile, recipeText } from '../helpers/brewery-files.ts';
import { attemptSessionEvent, eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { answeringGiven, given } from '../helpers/given-permissions.ts';
import { LATE_ID, lateIdAgent } from '../helpers/late-id-agent.ts';
import { agentsFile, CLAUDE_EFFORTS, claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import {
  agentSetup,
  anthropicNames,
  MACHINE_ANTHROPIC_ENV,
  serveInputs,
} from '../helpers/serve-brewery.ts';
import { claudeOnDisk, knowSecondAgent, sessionAgent } from '../helpers/session-agent.ts';
import { assertAllAsked, type Lookup, recordedBrewers } from '../helpers/shelf.ts';

/** A shell inside a Claude Code session, as its variable and as its terminal say it. */
const IN_CLAUDE = {
  env: { CLAUDE_CODE_CHILD_SESSION: '1' },
  terminal: { claudeCode: true, tty: false },
};
const cwd = join(sep, 'brewery');
const workRoot = join(sep, 'work-root');
const t0 = new Date('2026-10-22T12:00:00.000Z');
const S1 = '0f8fad5b-d9cb-469f-a165-70867728950e';
const S2 = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const S3 = '9b2c1f4e-3a5d-4e6f-8a7b-1c2d3e4f5a6b';
const S4 = '3e1f2a4b-5c6d-4e7f-8091-a2b3c4d5e6f7';
const S5 = '6a7b8c9d-0e1f-4a2b-9c3d-4e5f6a7b8c9d';
const commit = (char: string) => char.repeat(40);
const pathOf = (ref: AttemptRef) => join(workRoot, 'attempts', ref.batchId, ref.stepId, '1');

const recipes = fakeRecipes({
  pint: fakeRecipe({ steps: ['plan', 'implement'], maxAttempts: 1 }),
  // talk is a person's session.
  sip: fakeRecipe({ steps: ['plan', 'talk'], interactive: ['talk'] }),
  flight: fakeRecipe({ steps: ['look'], groups: { look: ['eye', 'talk'] }, interactive: ['talk'] }),
});

const loaded = loadRecipes({
  recipes: [
    {
      path: 'recipes/pint.jsonc',
      text: recipeText('pint', [
        brewerStep('plan', 'planner'),
        brewerStep('implement', 'coder', { effort: 'larger' }),
      ]),
    },
    {
      path: 'recipes/sip.jsonc',
      text: recipeText('sip', [
        brewerStep('plan', 'planner'),
        brewerStep('talk', 'planner', { interactive: true, prompt: 'Talk it through.' }),
      ]),
    },
  ],
  brewers: [
    { path: 'brewers/planner.md', text: brewerText('planner') },
    {
      path: 'brewers/coder.md',
      text: brewerText('coder', {
        access: 'write',
        tools: { allow: ['read', 'edit'], deny: ['web-fetch'] },
        env: { FOEDRUM_MODE: 'coder' },
      }),
    },
  ],
});
assert.ok(loaded.valid);

const repository = {
  repo: 'acme/api',
  source: 'local',
  base: 'origin/main',
  clone: join(sep, 'clones', 'api'),
  tools: ['run(npm test *)'],
} as unknown as ServeRepository;
const setup: ResumeSetup = {
  workRoot,
  repositories: [repository],
  models: claudeModels({ standard: 'claude-sonnet-5-5' }),
  brewers: loaded.brewers,
  claude: join(sep, 'bin', 'claude'),
  sandbox: true,
  brewerEnv: { base: { PATH: '/bin' }, forced: { GIT_TERMINAL_PROMPT: '0' } },
};

describe('foedrum resume (ADR 0126)', () => {
  let store: EventStore;
  let now: Date;
  let calls: string[];
  let started: {
    program: string;
    args: readonly string[];
    cwd: string;
    env: Readonly<Record<string, string>>;
  }[];
  let settings: { file: string; settings: AttemptSettings }[];
  let systemPrompts: { file: string; text: string }[];
  let beats: { everyMs: number; beat: () => void }[];
  let said: string[];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    now = t0;
    calls = [];
    started = [];
    settings = [];
    systemPrompts = [];
    beats = [];
    said = [];
    const log = createCommandLog({
      store,
      recipes,
    });
    const issue = (command: Parameters<typeof log.issue>[0]) =>
      assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
    const start = (batchId: string, stepId: string, id: string | undefined, at: string) => {
      const path = pathOf({ batchId, stepId, attempt: 1 });
      issue({
        kind: 'record',
        event: eventBuilders['step.started']({
          at: '2026-10-15T12:00:00.000Z',
          batchId,
          stepId,
          attempt: 1,
          ...(id === undefined ? {} : { session: { id, agent: 'claude_sub', worktree: path } }),
          worktree: {
            repo: 'acme/api',
            path,
            branch: `foedrum/${batchId}/${stepId}/1`,
            commit: at,
          },
        }),
      });
    };
    const finish = (batchId: string, stepId: string, succeeded: boolean) =>
      issue({
        kind: 'finish',
        batchId,
        stepId,
        attempt: 1,
        ending: succeeded
          ? { kind: 'succeeded', output: {} }
          : { kind: 'failed', retryable: true, reason: 'tests fail' },
      });
    // 21-1 planned in S1, then got Stuck implementing in S2; 23-1 brews its plan in S3. 24-1
    // planned in S4, then got Stuck on an implement attempt that ran no brewer. 26-1 was cancelled
    // while its plan ran in S5. 27-1 waits to be routed.
    for (const batchId of ['21-1', '23-1', '24-1', '26-1', '27-1', '28-1']) {
      issue({ kind: 'order', batchId, order: { issue: Number(batchId.slice(0, 2)) } });
      if (batchId === '27-1') continue;
      issue({ kind: 'route', batchId, recipe: 'pint', reason: 'label', source: 'label' });
    }
    start('21-1', 'plan', S1, commit('1'));
    finish('21-1', 'plan', true);
    start('21-1', 'implement', S2, commit('2'));
    finish('21-1', 'implement', false);
    start('23-1', 'plan', S3, commit('3'));
    start('24-1', 'plan', S4, commit('4'));
    finish('24-1', 'plan', true);
    start('24-1', 'implement', undefined, commit('5'));
    finish('24-1', 'implement', false);
    start('26-1', 'plan', S5, commit('6'));
    // 28-1's log names a session id that is no UUID (a state branch edited by hand).
    start('28-1', 'plan', 'not-a-uuid', commit('7'));
    finish('28-1', 'plan', false);
    issue({ kind: 'cancel', batchId: '26-1', by: 'ada', via: 'terminal' });
  });
  afterEach(() => store.close());

  const leaseOwners = () =>
    store.currentLeases(now).map(({ attemptKey: key, owner }) => [key, owner]);
  const shell = (overrides: Partial<ResumeShell> = {}): ResumeShell => ({
    cwd,
    running: () => assert.fail('no running batch is taken over'),
    openStore: (path) => {
      assert.equal(path, join(cwd, '.foedrum', 'index.db'));
      return { ...store, close: () => {} };
    },
    setup: async () => ({ kind: 'ready', setup }),
    worktrees: async (of, root) => {
      assert.deepEqual([of, root], [repository, workRoot]);
      return {
        recreate: async (ref, at) => {
          // The lease is taken before anything changes.
          calls.push(`recreate ${attemptKey.encode(ref)} ${at} ${JSON.stringify(leaseOwners())}`);
          return {
            path: pathOf(ref),
            branch: `foedrum/${ref.batchId}/${ref.stepId}/1`,
            commit: at,
          };
        },
        checkout: () => assert.fail('no Brewery order is resumed here'),
      };
    },
    ...claudeOnDisk,
    writeSettings: (file, written) => {
      settings.push({ file, settings: written as AttemptSettings });
    },
    writeSystemPrompt: (file, text) => {
      systemPrompts.push({ file, text });
    },
    terminal: { tty: true },
    env: { TERM: 'xterm-256color', LANG: 'C.UTF-8', GH_TOKEN: 'a token', HOME: '/home/ada' },
    platform: 'linux',
    claude: async (program, args, folder, env) => {
      started.push({ program, args, cwd: folder, env });
      return 0;
    },
    now: () => now,
    heartbeat: (everyMs, beat) => {
      beats.push({ everyMs, beat });
      return () => {
        calls.push('heartbeat stopped');
      };
    },
    say: (line) => {
      said.push(line);
    },
    pid: 4242,
    ...overrides,
  });
  const resumeOf = (batch: string, step?: string, overrides: Partial<ResumeShell> = {}) =>
    runResume({ batch, ...(step === undefined ? {} : { step }) }, shell(overrides));
  const resume = (step?: string, overrides: Partial<ResumeShell> = {}) =>
    resumeOf('21-1', step, overrides);
  const refused = (line: string) => ({
    exitCode: 1,
    stdout: '',
    stderr: `foedrum resume: ${line}\n`,
  });
  const implement = { batchId: '21-1', stepId: 'implement', attempt: 1 };
  const key = attemptKey.encode(implement);
  const nothingOpened = () =>
    assert.deepEqual([calls, started, settings, store.currentLeases(now)], [[], [], [], []]);

  it("opens a Brewery order's attempt in its folder, with each checkout made again at its commit (ADR 0301)", async () => {
    const log = createCommandLog({ store, recipes });
    const folder = join(workRoot, 'brewery-orders', '30-1', 'plan', '1');
    const checkouts = [
      { repo: 'acme/api', path: join(folder, 'acme.api'), commit: commit('8') },
      { repo: 'acme/web', path: join(folder, 'web'), commit: commit('9') },
    ];
    for (const command of [
      { kind: 'order', batchId: '30-1', order: { issue: 30 } },
      { kind: 'route', batchId: '30-1', recipe: 'pint', reason: 'label', source: 'label' },
      {
        kind: 'record',
        event: eventBuilders['step.started']({
          at: '2026-10-15T12:00:00.000Z',
          batchId: '30-1',
          stepId: 'plan',
          attempt: 1,
          session: { id: S1, agent: 'claude_sub', worktree: folder },
          checkouts,
        }),
      },
      {
        kind: 'finish',
        batchId: '30-1',
        stepId: 'plan',
        attempt: 1,
        ending: { kind: 'failed', retryable: false, reason: 'tests fail' },
      },
    ] as const) {
      assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
    }
    const web = { ...repository, repo: 'acme/web', alias: 'web' } as ServeRepository;
    const two = { ...setup, repositories: [repository, web] };
    const result = await resumeOf('30-1', undefined, {
      setup: async () => ({ kind: 'ready', setup: two }),
      worktrees: async (of) => ({
        recreate: () => assert.fail('a Brewery order has no worktree'),
        checkout: async (ref, name, target) => {
          calls.push(
            `checkout ${of.repo} ${attemptKey.encode(ref)} ${name} ${JSON.stringify(target)}`,
          );
          return { path: join(folder, name), commit: commit('0') };
        },
      }),
    });
    assert.deepEqual(result, { exitCode: 0, stdout: '', stderr: '' });
    const key30 = attemptKey.encode({ batchId: '30-1', stepId: 'plan', attempt: 1 });
    assert.deepEqual(calls, [
      `checkout acme/api ${key30} acme.api ${JSON.stringify({ kind: 'resume', commit: commit('8') })}`,
      `checkout acme/web ${key30} web ${JSON.stringify({ kind: 'resume', commit: commit('9') })}`,
      'heartbeat stopped',
    ]);
    assert.deepEqual(
      started.map(({ cwd: ran }) => ran),
      [folder],
    );
    // A Brewery order's folder is no repository's: acme/api's toolchain rule stays out.
    assert.doesNotMatch(JSON.stringify(settings[0]?.settings), /npm test/);
  });

  it("asks for the brewer of a claimed issue's attempt with that issue's repository", async () => {
    const log = createCommandLog({ store, recipes });
    const path = pathOf({ batchId: 'web-7', stepId: 'plan', attempt: 1 });
    for (const command of [
      { kind: 'order', batchId: 'web-7', order: { issue: 7, repo: 'acme/web' } },
      { kind: 'route', batchId: 'web-7', recipe: 'pint', reason: 'label', source: 'label' },
      {
        kind: 'record',
        event: eventBuilders['step.started']({
          at: '2026-10-15T12:00:00.000Z',
          batchId: 'web-7',
          stepId: 'plan',
          attempt: 1,
          session: { id: S1, agent: 'claude_sub', worktree: path },
          worktree: {
            repo: 'acme/web',
            path,
            branch: 'foedrum/web-7/plan/1',
            commit: commit('8'),
          },
        }),
      },
      {
        kind: 'finish',
        batchId: 'web-7',
        stepId: 'plan',
        attempt: 1,
        ending: { kind: 'failed', retryable: false, reason: 'tests fail' },
      },
    ] as const) {
      assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
    }
    // The issue's repository is the second of the Brewery, so the first cannot answer for it.
    const web = { ...repository, repo: 'acme/web', alias: 'web' } as ServeRepository;
    const lookups: Lookup[] = [];
    const two = {
      ...setup,
      repositories: [repository, web],
      brewers: recordedBrewers(loaded.brewers, lookups),
    };
    const result = await resumeOf('web-7', undefined, {
      setup: async () => ({ kind: 'ready', setup: two }),
      worktrees: async () => ({
        recreate: async (_ref, at) => ({ path, branch: 'foedrum/web-7/plan/1', commit: at }),
        checkout: () => assert.fail('no Brewery order is resumed here'),
      }),
    });
    assert.deepEqual(result, { exitCode: 0, stdout: '', stderr: '' });
    assert.ok(lookups.some(({ of, name }) => of === 'brewer' && name === 'pint plan'));
    assertAllAsked(lookups, { repo: 'acme/web' });
  });

  it("writes the settings again hiding the variables of the agent's env, and none of serve's base", async () => {
    const base = { PATH: '/bin', ANTHROPIC_AUTH_TOKEN: 'a bearer of the machine' };
    const env = { MY_GATEWAY_TOKEN: 'a login of the agent' };
    const given = {
      ...setup,
      models: { ...setup.models, settings: { env } },
      brewerEnv: { ...setup.brewerEnv, base },
    };
    await resume(undefined, { setup: async () => ({ kind: 'ready', setup: given }) });
    const sandbox = settings[0]?.settings.sandbox as { credentials?: { envVars?: unknown } };
    assert.deepEqual(sandbox.credentials?.envVars, [{ name: 'MY_GATEWAY_TOKEN', mode: 'deny' }]);
  });

  /**
   * The environment of the session resume opens from a terminal that exports `machine`, with
   * serve's setup of that terminal.
   */
  const resumedEnv = async (
    machine: Record<string, string>,
  ): Promise<Readonly<Record<string, string>>> => {
    const given = { ...setup, brewerEnv: agentSetup(undefined, machine).brewerEnv };
    await resume(undefined, { env: machine, setup: async () => ({ kind: 'ready', setup: given }) });
    assert.equal(started.length, 1);
    return started[0]?.env ?? {};
  };

  it('opens a session that gets no ANTHROPIC_* variable of the machine', async () => {
    const env = await resumedEnv({
      PATH: '/bin',
      TERM: 'xterm-256color',
      ...MACHINE_ANTHROPIC_ENV,
    });
    assert.deepStrictEqual(anthropicNames(env), []);
    assert.deepStrictEqual([env.PATH, env.TERM], ['/bin', 'xterm-256color']);
  });

  it('writes the settings again with the extra settings of the agent in use, as the batch runner does (ADR 1597)', async () => {
    const helper = '/home/ann/bin/anthropic-key-helper';
    const agent = { ...setup.models, settings: { apiKeyHelper: helper } };
    const withHelper = { ...setup, models: agent };
    await resume(undefined, { setup: async () => ({ kind: 'ready', setup: withHelper }) });
    const written = settings[0]?.settings as { apiKeyHelper?: string; permissions?: unknown };
    assert.equal(written.apiKeyHelper, helper);
    assert.ok(written.permissions, 'the runner’s own permissions stay');
  });

  it("opens a session with the model, effort and login settings of its step's agent, not the default's", async () => {
    const apiHelper = '/home/ann/bin/api-key-helper';
    const inputs = serveInputs();
    const result = serveSetup({
      ...inputs,
      files: {
        ...inputs.files,
        models: agentsFile({
          claude_sub: {
            models: { light: 'sub-light' },
            efforts: { small: 'low' },
            settings: { apiKeyHelper: '/home/ann/bin/sub-key-helper' },
          },
          claude_api: {
            models: { light: 'api-light' },
            efforts: { small: 'medium' },
            settings: { apiKeyHelper: apiHelper },
          },
        }),
        brewery: {
          ...inputs.files.brewery,
          recipes: [
            recipeFile(
              'pint',
              [
                brewerStep('plan', 'cellarman', {
                  model: 'light',
                  effort: 'small',
                  agent: 'claude_api',
                }),
                { action: 'openPullRequest' },
              ],
              { testFirst: false },
            ),
          ],
        },
      },
    });
    assert.ok(result.kind === 'ready', result.kind === 'refused' ? result.problems.join('\n') : '');
    // Without the repositories' own files, which no git is here to read.
    const { recipes: _recipes, projects: _projects, ...real } = result.setup;
    const given = { ...real, workRoot, repositories: [repository] };
    const path = pathOf({ batchId: '31-1', stepId: 'plan', attempt: 1 });
    const log = createCommandLog({ store, recipes });
    for (const command of [
      { kind: 'order', batchId: '31-1', order: { issue: 31 } },
      { kind: 'route', batchId: '31-1', recipe: 'pint', reason: 'label', source: 'label' },
      {
        kind: 'record',
        event: eventBuilders['step.started']({
          at: '2026-10-15T12:00:00.000Z',
          batchId: '31-1',
          stepId: 'plan',
          attempt: 1,
          session: { id: S1, agent: 'claude_api', worktree: path },
          worktree: {
            repo: 'acme/api',
            path,
            branch: 'foedrum/31-1/plan/1',
            commit: commit('8'),
          },
        }),
      },
      {
        kind: 'finish',
        batchId: '31-1',
        stepId: 'plan',
        attempt: 1,
        ending: { kind: 'failed', retryable: false, reason: 'tests fail' },
      },
    ] as const) {
      assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
    }

    const opened = await resumeOf('31-1', undefined, {
      setup: async () => ({ kind: 'ready', setup: given }),
    });

    assert.deepEqual(opened, { exitCode: 0, stdout: '', stderr: '' });
    const written = settings[0]?.settings as { apiKeyHelper?: string };
    assert.equal(written.apiKeyHelper, apiHelper);
    const args = started[0]?.args ?? [];
    assert.equal(args[args.indexOf('--model') + 1], 'api-light');
    assert.equal(args[args.indexOf('--effort') + 1], 'medium');
  });

  it("writes the settings again with the toolchain folders of serve's PATH", async () => {
    const base = {
      PATH: '/home/brewer/.nvm/versions/node/v24.15.0/bin:/bin',
      HOME: '/home/brewer',
    };
    const withNvm = { ...setup, brewerEnv: { ...setup.brewerEnv, base } };
    await resume(undefined, { setup: async () => ({ kind: 'ready', setup: withNvm }) });
    const sandbox = settings[0]?.settings.sandbox as { filesystem?: { allowRead?: unknown } };
    assert.deepEqual(sandbox.filesystem?.allowRead, ['/home/brewer/.nvm/versions/node/v24.15.0']);
  });

  // It opens the session with no first message, so it reads no prompt file and needs no folder.
  it('writes the settings again with no added folder, read block kept: regression test', async () => {
    await resume();
    const written = settings[0]?.settings.permissions as Record<string, unknown>;
    assert.equal(Object.hasOwn(written, 'additionalDirectories'), false);
    assert.equal(written.blockReadsOutsideWorkingDirectories, true);
  });

  it('writes settings that accept messages from other sessions into the resumed session', async () => {
    await resume();
    const written = settings[0]?.settings as { crossSessionInbound?: unknown } | undefined;
    assert.equal(written?.crossSessionInbound, 'accept');
  });

  it('opens the latest finished attempt in its worktree, with its settings written again and the brewer environment', async () => {
    const result = await resume();
    assert.deepEqual(result, { exitCode: 0, stdout: '', stderr: '' });
    assert.deepEqual(calls, [
      `recreate ${key} ${commit('2')} ${JSON.stringify([[key, 'resume-4242']])}`,
      'heartbeat stopped',
    ]);
    const file = settingsFileOf(workRoot, implement);
    const permissions = { allow: ['read', 'edit', 'run(npm test *)'], deny: ['web-fetch'] };
    assert.deepEqual(settings, [
      { file, settings: attemptSettings({ ...permissions, sandbox: true }) },
    ]);
    // The engine's rules beside the settings, as the attempt had them.
    const system = join(
      workRoot,
      'attempt-settings',
      implement.batchId,
      'implement',
      '1.system.md',
    );
    assert.deepEqual(
      systemPrompts.map(({ file: written }) => written),
      [system],
    );
    assert.match(systemPrompts[0]?.text ?? '', /- Your shell runs only these commands: npm test\./);
    assert.deepEqual(started, [
      {
        program: setup.claude,
        args: [
          '--resume',
          S2,
          '--model',
          'claude-sonnet-5-5',
          '--effort',
          'high',
          '--settings',
          file,
          '--setting-sources',
          '',
          '--tools',
          'Read,Edit,Bash',
          '--disable-slash-commands',
          '--strict-mcp-config',
          '--safe-mode',
          '--append-system-prompt-file',
          system,
        ],
        cwd: pathOf(implement),
        // The brewer's base and forced variables, with the terminal's own: never a token.
        env: {
          PATH: '/bin',
          TERM: 'xterm-256color',
          LANG: 'C.UTF-8',
          FOEDRUM_MODE: 'coder',
          GIT_TERMINAL_PROMPT: '0',
        },
      },
    ]);
  });

  it("writes the settings again and names the tools as claude's permissions(rights) gives them", async (t) => {
    const asked = answeringGiven(t);
    await resume();
    const written = settings[0]?.settings.permissions;
    assert.deepEqual([written?.allow, written?.deny], [given.allow, given.deny]);
    const args = started[0]?.args ?? [];
    assert.equal(args[args.indexOf('--tools') + 1], 'Read,WebSearch');
    assert.ok(asked().length > 0);
    for (const seen of asked()) {
      assert.deepEqual(seen, [['read', 'edit', 'run(npm test *)'], ['web-fetch']]);
    }
  });

  it("opens the latest attempt of a named step, or the attempt named, and refuses one it doesn't have", async () => {
    await resume('plan');
    await resume('implement#1');
    assert.deepEqual(
      started.map(({ args, cwd: folder }) => [args[1], folder]),
      [
        [S1, pathOf({ batchId: '21-1', stepId: 'plan', attempt: 1 })],
        [S2, pathOf(implement)],
      ],
    );
    assert.deepEqual(await resume('plan#2'), refused('batch 21-1 has no attempt plan#2'));
    assert.deepEqual(await resume('brew'), refused('batch 21-1 has no attempt of step brew'));
    for (const step of ['plan#', 'plan#x', 'plan#0', 'plan#1.5']) {
      assert.deepEqual(
        await resume(step),
        refused(`${step} names no attempt: write <step>#<n> with a whole number n from 1`),
      );
    }
  });

  it('skips an attempt that ran no brewer or has not finished, and refuses one named', async () => {
    await resumeOf('24-1');
    assert.deepEqual(
      started.map(({ args }) => args[1]),
      [S4],
    );
    assert.deepEqual(
      await resumeOf('24-1', 'implement#1'),
      refused('attempt implement#1 of batch 24-1 ran no brewer: it has no session'),
    );
    assert.deepEqual(
      await resumeOf('24-1', 'implement'),
      refused('batch 24-1 has no finished attempt of step implement that ran a brewer'),
    );
    assert.deepEqual(
      await resumeOf('26-1', 'plan#1'),
      refused('attempt plan#1 of batch 26-1 has not finished'),
    );
    assert.deepEqual(
      await resumeOf('26-1'),
      refused('batch 26-1 has no finished attempt that ran a brewer'),
    );
  });

  it('returns the exit code of claude', async () => {
    assert.equal((await resume(undefined, { claude: async () => 130 })).exitCode, 130);
  });

  it('says plainly when the session is not on this machine, and opens nothing', async (t) => {
    const asked = t.mock.method(claudeAgent, 'hasSession', () => false).mock;
    // The person's own, unlike the shell's default: the agent may keep its sessions where a
    // variable says.
    const env = { TERM: 'xterm-256color', CLAUDE_CONFIG_DIR: join(sep, 'home', 'ada', 'work') };
    const result = await resume(undefined, { env, platform: 'darwin' });
    assert.deepEqual(
      result,
      refused(
        `the session ${S2} of 21-1 implement#1 is not on this machine: Claude Code keeps a session where it ran, for 30 days by default`,
      ),
    );
    assert.deepEqual(
      asked.calls.map(({ arguments: [id, machine] }) => [id, machine?.env, machine?.platform]),
      [[S2, env, 'darwin']],
    );
    nothingOpened();
  });

  it('refuses a session id from the log that the agent would not take, before it reaches a path or a command line', async () => {
    const { agent, opened, looked } = sessionAgent();
    // S1 is a UUID, which claude takes and the agent in use does not.
    assert.deepEqual(
      await resume('plan', { agent }),
      refused(
        `attempt plan#1 of batch 21-1 records the session id "${S1}", which is no session id`,
      ),
    );
    assert.deepEqual([looked, opened], [[], []]);
    nothingOpened();
  });

  it('asks every kind of agent Foedrum knows whether it runs inside a session, and then prints the line to run in a terminal', async (t) => {
    knowSecondAgent(t);
    const result = await resume(undefined, {
      env: { OTHER_IN_SESSION: 'yes' },
      terminal: { tty: false },
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(result.stdout, /\n {2}foedrum resume 21 implement#1\n$/);
    nothingOpened();
  });

  describe('an attempt whose agent gives its session id only after the start', () => {
    const plan = { batchId: '31-1', stepId: 'plan', attempt: 1 };
    let other: ReturnType<typeof lateIdAgent>;
    let issue: (command: Parameters<ReturnType<typeof createCommandLog>['issue']>[0]) => void;

    // 31-1's plan#1 started with no session id.
    beforeEach(() => {
      other = lateIdAgent();
      other.records.push({ id: LATE_ID, cwd: pathOf(plan), startedAt: t0 });
      const log = createCommandLog({ store, recipes });
      issue = (command) =>
        assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
      issue({ kind: 'order', batchId: '31-1', order: { issue: 31 } });
      issue({ kind: 'route', batchId: '31-1', recipe: 'pint', reason: 'label', source: 'label' });
      const session = { agent: 'other_sub', worktree: pathOf(plan) };
      issue({
        kind: 'record',
        event: eventBuilders['step.started']({
          at: '2026-10-15T12:00:00.000Z',
          ...plan,
          session: session as typeof session & { id: string },
          worktree: {
            repo: 'acme/api',
            path: pathOf(plan),
            branch: 'foedrum/31-1/plan/1',
            commit: commit('1'),
          },
        }),
      });
    });

    const gaveId = () =>
      issue({
        kind: 'record',
        event: attemptSessionEvent({ ...plan, sessionId: LATE_ID }) as RecordedEvent,
      });
    const failedPlan = () =>
      issue({
        kind: 'finish',
        ...plan,
        ending: { kind: 'failed', retryable: true, reason: 'tests fail' },
      });

    it('hands the id recorded late to openSession as the session to go on in, and opens no new one', async () => {
      gaveId();
      failedPlan();
      const result = await resumeOf('31-1', undefined, { agent: other.agent });
      assert.deepEqual(result, { exitCode: 0, stdout: '', stderr: '' });
      assert.deepStrictEqual(
        other.opened.map(({ session }) => session),
        [{ kind: 'resume', id: LATE_ID }],
      );
      assert.deepStrictEqual(
        started.map(({ args }) => args),
        [['talk', 'resume', LATE_ID]],
      );
    });

    it('takes a running step over with the id recorded late, not with a fresh session', async () => {
      gaveId();
      const handed: { batchId: string; stepId: string }[] = [];
      const result = await resumeOf('31-1', undefined, {
        agent: other.agent,
        running: async (request) => {
          handed.push(request);
          return { exitCode: 0, stdout: '', stderr: '' };
        },
      });
      assert.deepEqual(result, { exitCode: 0, stdout: '', stderr: '' });
      assert.deepStrictEqual(other.looked, [LATE_ID]);
      assert.deepStrictEqual(handed, [{ batchId: '31-1', stepId: 'plan' }]);
      nothingOpened();
    });

    it('says an attempt that ended before the agent gave an id has no session id, and opens nothing', async () => {
      failedPlan();
      const result = await resumeOf('31-1', 'plan#1', { agent: other.agent });
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /^foedrum resume: .*plan#1.*\bhas no session id\b/);
      assert.deepStrictEqual([other.looked, other.opened], [[], []]);
      nothingOpened();
    });
  });

  describe('a running batch (ADR 0127)', () => {
    let handed: { batchId: string; stepId: string }[];
    beforeEach(() => {
      handed = [];
    });
    const takes = {
      running: async (request: { batchId: string; stepId: string }) => {
        handed.push(request);
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    };

    it('hands the step whose attempt runs to the takeover, which drives it, and opens nothing itself', async () => {
      assert.deepEqual(await resumeOf('23-1', undefined, takes), {
        exitCode: 0,
        stdout: '',
        stderr: '',
      });
      assert.deepEqual(await resumeOf('23-1', 'plan', takes), {
        exitCode: 0,
        stdout: '',
        stderr: '',
      });
      assert.deepEqual(handed, [
        { batchId: '23-1', stepId: 'plan' },
        { batchId: '23-1', stepId: 'plan' },
      ]);
      nothingOpened();
    });

    it('hands over a retry waiting to continue the session of the attempt before it', async () => {
      const log = createCommandLog({ store, recipes });
      const claude = { version: '2.1.301', model: 'claude-sonnet-5-5' };
      const ending = { kind: 'failed', retryable: true, reason: 'claude crashed' } as const;
      const finish = { kind: 'finish', batchId: '23-1', stepId: 'plan', attempt: 1 } as const;
      assert.equal(log.issue({ ...finish, ending, claude }, t0).kind, 'accepted');
      // pint's maxAttempts is 1: Stuck, until a person retries it.
      const retry = { kind: 'retry', batchId: '23-1', by: 'ada', via: 'terminal' } as const;
      assert.equal(log.issue(retry, t0).kind, 'accepted');
      assert.deepEqual((await resumeOf('23-1', undefined, takes)).exitCode, 0);
      assert.deepEqual(handed, [{ batchId: '23-1', stepId: 'plan' }]);
      nothingOpened();
    });

    it('refuses a step with no attempt running or waiting to continue a session, saying why', async () => {
      const log = createCommandLog({ store, recipes });
      assert.equal(
        log.issue({ kind: 'retry', batchId: '21-1', by: 'ada', via: 'terminal' }, t0).kind,
        'accepted',
      );
      assert.deepEqual(
        await resume(undefined, takes),
        refused(
          'implement#2 of batch 21-1 would start a fresh session: implement#1 has no session claude started',
        ),
      );
      assert.deepEqual(
        await resume('plan', takes),
        refused('step plan of batch 21-1 has no attempt running or waiting to continue a session'),
      );
      assert.deepEqual(handed, []);
      nothingOpened();
    });

    it('refuses an attempt named by its number: the takeover continues the latest attempt of the step', async () => {
      assert.deepEqual(
        await resumeOf('23-1', 'plan#1', takes),
        refused(
          '#23 is brewing: name the step alone, and foedrum resume continues its latest attempt',
        ),
      );
      assert.deepEqual(handed, []);
    });

    it('refuses a step whose running attempt has no session, which a check step or a run before claude started has', async () => {
      const log = createCommandLog({ store, recipes });
      const issue = (command: Parameters<typeof log.issue>[0]) =>
        assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
      issue({ kind: 'order', batchId: '29-1', order: { issue: 29 } });
      issue({ kind: 'route', batchId: '29-1', recipe: 'pint', reason: 'label', source: 'label' });
      issue({
        kind: 'record',
        event: eventBuilders['step.started']({
          at: '2026-10-15T12:00:00.000Z',
          batchId: '29-1',
          stepId: 'plan',
          attempt: 1,
        }),
      });
      assert.deepEqual(
        await resumeOf('29-1', undefined, takes),
        refused('batch 29-1 has no attempt running or waiting to continue a session'),
      );
      assert.deepEqual(handed, []);
    });

    describe('an interactive step whose session is open (ADR 0231)', () => {
      const since = '2026-10-22T11:30:00.000Z';
      const expiresAt = new Date(t0.getTime() + 60_000);
      // 30-1 brews sip: plan ran headless in S1, and talk#1's session opened at `since`, in S2.
      beforeEach(() => {
        const log = createCommandLog({ store, recipes });
        const issue = (command: Parameters<typeof log.issue>[0]) =>
          assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
        issue({ kind: 'order', batchId: '30-1', order: { issue: 30 } });
        issue({ kind: 'route', batchId: '30-1', recipe: 'sip', reason: 'label', source: 'label' });
        for (const [stepId, id, at] of [
          ['plan', S1, '8'],
          ['talk', S2, '9'],
        ] as const) {
          const path = pathOf({ batchId: '30-1', stepId, attempt: 1 });
          issue({
            kind: 'record',
            event: eventBuilders['step.started']({
              at: '2026-10-15T12:00:00.000Z',
              batchId: '30-1',
              stepId,
              attempt: 1,
              session: { id, agent: 'claude_sub', worktree: path },
              worktree: {
                repo: 'acme/api',
                path,
                branch: `foedrum/30-1/${stepId}/1`,
                commit: commit(at),
              },
              ...(stepId === 'talk' ? { interactiveSince: since } : {}),
            }),
          });
          if (stepId === 'plan') {
            issue({
              kind: 'finish',
              batchId: '30-1',
              stepId,
              attempt: 1,
              ending: { kind: 'succeeded', output: {} },
            });
          }
        }
      });
      const takenOver = () =>
        store.eventsAfter(0).filter(({ event }) => event.type === 'batch.taken_over');

      it("names a claimed order's session by its Brewery issue's number (ADR 0329)", async () => {
        const log = createCommandLog({ store, recipes });
        const issue = (command: Parameters<typeof log.issue>[0]) =>
          assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
        const batchId = 'web-31';
        issue({ kind: 'order', batchId, order: { issue: 31, repo: 'acme/web' } });
        const key = '["web-31","order.issue"]';
        issue({ kind: 'record', event: eventBuilders['effect.applied']({ key, result: 77 }) });
        issue({ kind: 'route', batchId, recipe: 'sip', reason: 'label', source: 'label' });
        for (const [stepId, id] of [
          ['plan', S3],
          ['talk', S4],
        ] as const) {
          const path = pathOf({ batchId, stepId, attempt: 1 });
          issue({
            kind: 'record',
            event: eventBuilders['step.started']({
              at: '2026-10-15T12:00:00.000Z',
              batchId,
              stepId,
              attempt: 1,
              session: { id, agent: 'claude_sub', worktree: path },
              worktree: {
                repo: 'acme/web',
                path,
                branch: `foedrum/${batchId}/${stepId}/1`,
                commit: commit('a'),
              },
              ...(stepId === 'talk' ? { interactiveSince: since } : {}),
            }),
          });
          if (stepId === 'plan') {
            const ending = { kind: 'succeeded', output: {} } as const;
            issue({ kind: 'finish', batchId, stepId, attempt: 1, ending });
          }
        }
        const { stderr } = await resumeOf(batchId, 'talk');
        assert.match(stderr, /foedrum brew 77 --take opens a fresh one\n$/);
      });

      it("prints a claimed order's finished attempt by its Brewery issue's number inside a Claude Code session: regression test (ADR 0334)", async () => {
        const log = createCommandLog({ store, recipes });
        const issue = (command: Parameters<typeof log.issue>[0]) =>
          assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
        const batchId = 'web-31';
        const path = pathOf({ batchId, stepId: 'plan', attempt: 1 });
        issue({ kind: 'order', batchId, order: { issue: 31, repo: 'acme/web' } });
        const key = '["web-31","order.issue"]';
        issue({ kind: 'record', event: eventBuilders['effect.applied']({ key, result: 77 }) });
        issue({ kind: 'route', batchId, recipe: 'sip', reason: 'label', source: 'label' });
        issue({
          kind: 'record',
          event: eventBuilders['step.started']({
            at: '2026-10-15T12:00:00.000Z',
            batchId,
            stepId: 'plan',
            attempt: 1,
            session: { id: S3, agent: 'claude_sub', worktree: path },
            worktree: {
              repo: 'acme/web',
              path,
              branch: `foedrum/${batchId}/plan/1`,
              commit: commit('a'),
            },
          }),
        });
        const ending = { kind: 'succeeded', output: {} } as const;
        issue({ kind: 'finish', batchId, stepId: 'plan', attempt: 1, ending });
        issue({ kind: 'cancel', batchId, by: 'ada', via: 'terminal' });
        const { stdout } = await resumeOf(batchId, 'plan#1', IN_CLAUDE);
        assert.match(stdout, /\n {2}foedrum resume 77 plan#1\n$/);
      });

      // Decided by the maintainer (2026-10-27): close the session so it reports, then brew again.
      const held = refused(
        `talk#1 of batch 30-1 is an interactive session still open in brew-7 (since ${since}, lease until ${expiresAt.toISOString()}): close it there so it reports; if it closes without its out doc, foedrum brew 30 --take opens it again`,
      );

      // Decided by the consultant (a /brew-review finding): the attempt's lease holds the session.
      const talk = attemptKey.encode({ batchId: '30-1', stepId: 'talk', attempt: 1 });
      const later = new Date(t0.getTime() + 90_000);
      const opened = () => assert.deepEqual([calls, started, settings], [[], [], []]);

      it('refuses it at once with the driver that holds its session, by step and with no step named, and takes nothing over', async () => {
        store.withTransaction((tx) => {
          tx.putLease({ attemptKey: talk, owner: 'brew-7', expiresAt });
          tx.putBatchLease({ batchId: '30-1', owner: 'brew-7', expiresAt: later });
        });
        assert.deepEqual(await resumeOf('30-1', 'talk', takes), held);
        assert.deepEqual(await resumeOf('30-1', undefined, takes), held);
        // Before the Claude Code and terminal checks: a terminal would wait the same.
        const inClaudeCode = { ...takes, ...IN_CLAUDE };
        assert.deepEqual(await resumeOf('30-1', 'talk', inClaudeCode), held);
        assert.deepEqual([handed, takenOver()], [[], []]);
        opened();
      });

      it('names the driver whose session it is after a takeover moved the batch to another', async () => {
        store.withTransaction((tx) => {
          tx.putLease({ attemptKey: talk, owner: 'brew-7', expiresAt });
          tx.putBatchLease({ batchId: '30-1', owner: 'serve-1', expiresAt: later });
        });
        assert.deepEqual(await resumeOf('30-1', 'talk', takes), held);
        assert.deepEqual([handed, takenOver()], [[], []]);
        opened();
      });

      it('refuses it too when no driver holds its session, which waits for a session again once the attempt lease lapses', async () => {
        // The session's lease lapsed, serve holds the batch, and another attempt's lease is alive.
        store.withTransaction((tx) => {
          tx.putLease({ attemptKey: talk, owner: 'brew-7', expiresAt: new Date(t0.getTime() - 1) });
          tx.putLease({
            attemptKey: attemptKey.encode({ batchId: '23-1', stepId: 'plan', attempt: 1 }),
            owner: 'serve-1',
            expiresAt,
          });
          tx.putBatchLease({ batchId: '30-1', owner: 'serve-1', expiresAt: later });
        });
        assert.deepEqual(
          await resumeOf('30-1', 'talk', takes),
          refused(
            `talk#1 of batch 30-1 is an interactive session open since ${since}, and no driver holds the session: it waits for a session again once the attempt's lease lapses, then foedrum brew 30 --take opens a fresh one`,
          ),
        );
        assert.deepEqual([handed, takenOver()], [[], []]);
        opened();
      });

      it('still hands a running headless step to the takeover', async () => {
        assert.equal((await resumeOf('23-1', 'plan', takes)).exitCode, 0);
        assert.deepEqual(handed, [{ batchId: '23-1', stepId: 'plan' }]);
      });

      it('with no step named, refuses an open session even while a headless step before it runs', async () => {
        const log = createCommandLog({ store, recipes });
        const issue = (command: Parameters<typeof log.issue>[0]) =>
          assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
        // 31-1 tastes in a parallel group: eye runs headless in S3, talk's session is open in S4.
        issue({ kind: 'order', batchId: '31-1', order: { issue: 31 } });
        issue({
          kind: 'route',
          batchId: '31-1',
          recipe: 'flight',
          reason: 'label',
          source: 'label',
        });
        for (const [stepId, id] of [
          ['eye', S3],
          ['talk', S4],
        ] as const) {
          const path = pathOf({ batchId: '31-1', stepId, attempt: 1 });
          issue({
            kind: 'record',
            event: eventBuilders['step.started']({
              at: '2026-10-15T12:00:00.000Z',
              batchId: '31-1',
              stepId,
              attempt: 1,
              session: { id, agent: 'claude_sub', worktree: path },
              worktree: {
                repo: 'acme/api',
                path,
                branch: `foedrum/31-1/${stepId}/1`,
                commit: commit('a'),
              },
              ...(stepId === 'talk' ? { interactiveSince: since } : {}),
            }),
          });
        }
        assert.deepEqual(
          await resumeOf('31-1', undefined, takes),
          refused(
            `talk#1 of batch 31-1 is an interactive session open since ${since}, and no driver holds the session: it waits for a session again once the attempt's lease lapses, then foedrum brew 31 --take opens a fresh one`,
          ),
        );
        assert.deepEqual([handed, takenOver()], [[], []]);
      });

      it('with a step named, looks at that step alone', async () => {
        assert.deepEqual(
          await resumeOf('30-1', 'plan', takes),
          refused(
            'step plan of batch 30-1 has no attempt running or waiting to continue a session',
          ),
        );
        assert.deepEqual(handed, []);
      });

      it('takes an abandoned interactive attempt for no open session', async () => {
        const log = createCommandLog({ store, recipes });
        const issue = (command: Parameters<typeof log.issue>[0]) =>
          assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
        // Stuck abandons talk#1 while it is started; the rewind brews the batch again from plan.
        issue({
          kind: 'stall',
          batchId: '30-1',
          stepId: 'talk',
          attempt: 1,
          lastProgressAt: t0,
          turnsWithoutProgress: 3,
        });
        issue({
          kind: 'rewind',
          batchId: '30-1',
          toStepId: 'plan',
          by: 'ada',
          via: 'terminal',
          shas: { 'acme/api': commit('8') },
        });
        assert.deepEqual(
          await resumeOf('30-1', 'talk', takes),
          refused(
            'step talk of batch 30-1 has no attempt running or waiting to continue a session',
          ),
        );
        assert.deepEqual(handed, []);
      });

      it('opens a finished interactive attempt for reading once the batch waits for a session (ADR 0126)', async () => {
        const log = createCommandLog({ store, recipes });
        const ending = { kind: 'failed', retryable: true, reason: 'no out doc' } as const;
        const finish = { kind: 'finish', batchId: '30-1', stepId: 'talk', attempt: 1 } as const;
        assert.equal(log.issue({ ...finish, ending }, t0).kind, 'accepted');
        const batch = fold(store.eventsAfter(0).map(({ event }) => event)).batches.get('30-1');
        const reason = batch?.lane.kind === 'stuck' ? batch.lane.reason : undefined;
        assert.deepEqual(reason, { kind: 'waiting_for_session', stepId: 'talk' });
        assert.equal((await resumeOf('30-1', 'talk#1', takes)).exitCode, 0);
        assert.deepEqual(handed, []);
        assert.deepEqual(
          started.map(({ args, cwd: folder }) => [args.includes(S2), folder]),
          [[true, pathOf({ batchId: '30-1', stepId: 'talk', attempt: 1 })]],
        );
      });
    });

    it('refuses an Ordered batch, of which no step has run', async () => {
      assert.deepEqual(
        await resumeOf('27-1', undefined, takes),
        refused('#27 is ordered: no step of it has run yet'),
      );
    });

    it('inside a Claude Code session, prints the line to run in a terminal and takes nothing over', async () => {
      const result = await resumeOf('23-1', undefined, {
        ...takes,
        env: { CLAUDE_CODE_CHILD_SESSION: '1' },
        terminal: { tty: false },
      });
      assert.deepEqual(result, {
        exitCode: 0,
        stdout: `foedrum resume opens claude in a terminal, which a Claude Code session cannot hand over; run this in a terminal in ${cwd}:
  foedrum resume 23 plan
`,
        stderr: '',
      });
      assert.deepEqual(handed, []);
    });

    it('says plainly when the session is not on this machine, and takes nothing over', async (t) => {
      t.mock.method(claudeAgent, 'hasSession', () => false);
      assert.deepEqual(
        await resumeOf('23-1', undefined, takes),
        refused(
          `the session ${S3} of 23-1 plan#1 is not on this machine: Claude Code keeps a session where it ran, for 30 days by default`,
        ),
      );
      assert.deepEqual(handed, []);
    });
  });

  it('refuses with one line when there is no store, setup, repository or brewer, and opens nothing', async () => {
    assert.deepEqual(
      await resume(undefined, { openStore: () => undefined }),
      refused(`no event store at ${join(cwd, '.foedrum', 'index.db')}`),
    );
    assert.deepEqual(
      await resume(undefined, {
        setup: async () => ({
          kind: 'refused',
          problems: ['models.jsonc: not found', 'no claude'],
        }),
      }),
      {
        exitCode: 1,
        stdout: '',
        stderr: 'foedrum resume: models.jsonc: not found\nfoedrum resume: no claude\n',
      },
    );
    assert.deepEqual(
      await resume(undefined, {
        setup: async () => ({ kind: 'ready', setup: { ...setup, repositories: [] } }),
      }),
      refused('acme/api is no repository of this Brewery'),
    );
    assert.deepEqual(
      await resume(undefined, {
        setup: async () => ({
          kind: 'ready',
          setup: { ...setup, brewers: { find: () => undefined, has: () => false } },
        }),
      }),
      refused('recipe pint has no step implement'),
    );
    nothingOpened();
  });

  describe('an attempt of a recipe the batch has left (#670)', () => {
    // A mash batch: the Innkeeper's step ran in S1, its answer chose pale, which has no innkeep,
    // and the batch was cancelled.
    const mash = loadRecipes({
      recipes: [
        {
          path: 'recipes/mash.jsonc',
          text: recipeText('mash', [brewerStep('innkeep', 'innkeeper', { effort: 'small' })]),
        },
        {
          path: 'recipes/pale.jsonc',
          text: recipeText('pale', [brewerStep('brew', 'brewmaster', { effort: 'full' })]),
        },
      ],
      brewers: [
        { path: 'brewers/innkeeper.md', text: brewerText('innkeeper') },
        { path: 'brewers/brewmaster.md', text: brewerText('brewmaster') },
      ],
    });
    assert.ok(mash.valid);
    const mashSetup = async () =>
      ({ kind: 'ready', setup: { ...setup, brewers: mash.brewers } }) as const;
    const innkeep = { batchId: '12-1', stepId: 'innkeep', attempt: 1 };
    const path = pathOf(innkeep);
    const deadlineAt = '2026-10-22T13:00:00.000Z';
    type Tx = Parameters<Parameters<EventStore['withTransaction']>[0]>[0];
    const ordered = (tx: Tx, batchId: string) =>
      tx.append(
        eventBuilders['batch.ordered']({ batchId, order: { issue: 12 }, routeBy: deadlineAt }),
      );
    const chose = (tx: Tx, batchId: string, recipe: string) =>
      tx.append(
        recipeChosenBy.human({
          batchId,
          recipe,
          reason: 'the mash-in answer',
          source: 'human',
          by: 'ada',
          via: 'terminal',
        }),
      );
    const scheduled = (tx: Tx, ref: AttemptRef) =>
      tx.append(eventBuilders['step.scheduled']({ ...ref, deadlineAt }));
    // Its session in its worktree, then a success.
    const ran = (tx: Tx, ref: AttemptRef, session: string) => {
      const at = pathOf(ref);
      tx.append(
        eventBuilders['step.started']({
          at: '2026-10-15T12:00:00.000Z',
          ...ref,
          session: { id: session, agent: 'claude_sub', worktree: at },
          worktree: {
            repo: 'acme/api',
            path: at,
            branch: `foedrum/${ref.batchId}/${ref.stepId}/1`,
            commit: commit('c'),
          },
        }),
      );
      tx.append(
        eventBuilders['step.finished']({
          at: '2026-10-15T12:00:00.000Z',
          ...ref,
          outcome: { kind: 'succeeded', output: null },
        }),
      );
    };
    // Ended, so resume opens a finished attempt rather than taking the batch over.
    const cancelled = (tx: Tx, batchId: string) =>
      tx.append(
        eventBuilders['batch.cancelled']({
          at: '2026-10-15T12:00:00.000Z',
          batchId,
          by: 'ada',
          via: 'terminal',
        }),
      );
    beforeEach(() => {
      store.withTransaction((tx) => {
        ordered(tx, '12-1');
        chose(tx, '12-1', 'mash');
        scheduled(tx, innkeep);
        ran(tx, innkeep, S1);
        chose(tx, '12-1', 'pale');
        // pale's own step ran in S2.
        scheduled(tx, { ...innkeep, stepId: 'brew' });
        ran(tx, { ...innkeep, stepId: 'brew' }, S2);
        cancelled(tx, '12-1');
      });
    });

    it('opens the attempt with the brewer of the recipe it was scheduled under', async () => {
      const result = await resumeOf('12-1', 'innkeep', { setup: mashSetup });
      assert.deepEqual(result, { exitCode: 0, stdout: '', stderr: '' });
      const args = started[0]?.args ?? [];
      assert.deepEqual(
        [started.length, args.slice(0, 2), args[args.indexOf('--effort') + 1], started[0]?.cwd],
        [1, ['--resume', S1], 'low', path],
      );
    });

    it("opens a step of the recipe the batch brews with that recipe's brewer", async () => {
      const result = await resumeOf('12-1', 'brew', { setup: mashSetup });
      assert.deepEqual(result, { exitCode: 0, stdout: '', stderr: '' });
      const args = started[0]?.args ?? [];
      const brew = pathOf({ ...innkeep, stepId: 'brew' });
      assert.deepEqual(
        [started.length, args.slice(0, 2), args[args.indexOf('--effort') + 1], started[0]?.cwd],
        [1, ['--resume', S2], 'xhigh', brew],
      );
    });

    it("opens an attempt at its step's own effort: regression test (ADR 0352, ADR 0397)", async () => {
      const stepped = loadRecipes({
        recipes: [
          {
            path: 'recipes/mash.jsonc',
            text: recipeText('mash', [brewerStep('innkeep', 'innkeeper', { effort: 'full' })]),
          },
          {
            path: 'recipes/pale.jsonc',
            text: recipeText('pale', [brewerStep('brew', 'brewmaster', { effort: 'full' })]),
          },
        ],
        brewers: [
          { path: 'brewers/innkeeper.md', text: brewerText('innkeeper') },
          { path: 'brewers/brewmaster.md', text: brewerText('brewmaster') },
        ],
      });
      assert.ok(stepped.valid, stepped.valid ? '' : stepped.problems.join('\n'));
      const result = await resumeOf('12-1', 'innkeep', {
        setup: async () =>
          ({ kind: 'ready', setup: { ...setup, brewers: stepped.brewers } }) as const,
      });
      assert.deepEqual(result, { exitCode: 0, stdout: '', stderr: '' });
      const args = started[0]?.args ?? [];
      assert.deepEqual(
        [started.length, args.slice(0, 2), args[args.indexOf('--effort') + 1]],
        [1, ['--resume', S1], 'xhigh'],
      );
    });

    it("opens an attempt at the effort a Brewery's models.jsonc translates its brewer's to (ADR 0397)", async () => {
      const models = { ...setup.models, efforts: { ...CLAUDE_EFFORTS, small: 'max' as const } };
      const result = await resumeOf('12-1', 'innkeep', {
        setup: async () =>
          ({ kind: 'ready', setup: { ...setup, brewers: mash.brewers, models } }) as const,
      });
      assert.deepEqual(result, { exitCode: 0, stdout: '', stderr: '' });
      const args = started[0]?.args ?? [];
      assert.equal(args[args.indexOf('--effort') + 1], 'max');
    });

    it("opens an attempt that recorded no recipe with the brewer of its batch's recipe", async () => {
      // 13-1's innkeep was scheduled before the batch had a recipe, so its attempt names none.
      const ref = { ...innkeep, batchId: '13-1' };
      store.withTransaction((tx) => {
        ordered(tx, '13-1');
        scheduled(tx, ref);
        chose(tx, '13-1', 'mash');
        ran(tx, ref, S3);
        cancelled(tx, '13-1');
      });
      const result = await resumeOf('13-1', 'innkeep', { setup: mashSetup });
      assert.deepEqual(result, { exitCode: 0, stdout: '', stderr: '' });
      const args = started[0]?.args ?? [];
      assert.deepEqual(
        [started.length, args.slice(0, 2), args[args.indexOf('--effort') + 1], started[0]?.cwd],
        [1, ['--resume', S3], 'low', pathOf(ref)],
      );
    });
  });

  it('refuses an attempt another resume has open, but not a batch a driver holds', async () => {
    const expiresAt = new Date(t0.getTime() + 60_000);
    store.withTransaction((tx) => tx.putLease({ attemptKey: key, owner: 'resume-1', expiresAt }));
    assert.deepEqual(
      await resume(),
      refused(
        `attempt implement#1 of batch 21-1 is open in resume-1 until ${expiresAt.toISOString()}`,
      ),
    );
    assert.deepEqual([calls, started], [[], []]);
    store.withTransaction((tx) => {
      tx.releaseLease(key);
      tx.putBatchLease({ batchId: '21-1', owner: 'cellar', expiresAt });
    });
    assert.equal((await resume()).exitCode, 0);
    assert.equal(started.length, 1);
  });

  it("claims the worktree with the attempt's lease alone while claude runs, renews it every third of the lease, and lets it go after", async () => {
    const state = () => fold(store.eventsAfter(0).map(({ event }) => event));
    const during: unknown[] = [];
    const claude = async () => {
      during.push(worktreeClaims(state(), store.currentLeases(now)).leased);
      now = new Date(t0.getTime() + 4 * 60_000);
      for (const { beat } of beats) beat();
      // Past the first lease, so alive only because the beat renewed it.
      now = new Date(t0.getTime() + 8 * 60_000);
      during.push(worktreeClaims(state(), store.currentLeases(now)).leased);
      during.push(store.batchLeases(now).length);
      return 0;
    };
    await resume(undefined, { claude });
    assert.deepEqual(during, [[implement], [implement], 0]);
    assert.deepEqual(
      beats.map(({ everyMs }) => everyMs),
      [100_000],
    );
    assert.deepEqual(said, []);
    assert.deepEqual(store.currentLeases(now), []);
  });

  it('says when a renewal finds the attempt taken or cannot be written, and goes on', async () => {
    const claude = async () => {
      // The lease expired (a machine asleep) and another resume took the attempt.
      now = new Date(t0.getTime() + 6 * 60_000);
      const expiresAt = new Date(now.getTime() + 60_000);
      store.withTransaction((tx) => tx.putLease({ attemptKey: key, owner: 'resume-1', expiresAt }));
      for (const { beat } of beats) beat();
      assert.deepEqual(leaseOwners(), [[key, 'resume-1']]);
      return 0;
    };
    await resume(undefined, { claude });
    // Its lease is not this resume's to let go.
    assert.deepEqual(leaseOwners(), [[key, 'resume-1']]);
    store.withTransaction((tx) => tx.releaseLease(key));
    let failing = false;
    const failingStore = (): EventStore => ({
      ...store,
      withTransaction: (fn) => {
        if (failing) throw new Error('database is locked');
        return store.withTransaction(fn);
      },
      close: () => {},
    });
    const claudeOnLockedStore = async () => {
      failing = true;
      for (const { beat } of beats.slice(1)) beat();
      failing = false;
      return 0;
    };
    await resume(undefined, { openStore: failingStore, claude: claudeOnLockedStore });
    assert.deepEqual(said, [
      'foedrum resume: lost the claim on attempt implement#1 of batch 21-1 to resume-1: the cleanup may remove its worktree once that claim ends',
      'foedrum resume: could not renew the claim on attempt implement#1 of batch 21-1: database is locked',
    ]);
  });

  it('lets the claim go when claude cannot start', async () => {
    const claude = () => Promise.reject(new Error('spawn ENOENT'));
    await assert.rejects(resume(undefined, { claude }), /spawn ENOENT/);
    assert.deepEqual(store.currentLeases(now), []);
  });

  it("inside a Claude Code session, an older batch's line names the number, never its id (ADR 0450)", async () => {
    store.withTransaction((tx) =>
      tx.append(
        eventBuilders['batch.ordered']({
          batchId: '21-2',
          order: { issue: 21 },
          routeBy: t0.toISOString(),
        }),
      ),
    );
    const result = await resume(undefined, {
      env: { CLAUDE_CODE_CHILD_SESSION: '1' },
      terminal: { tty: false },
    });
    assert.match(result.stdout, /\n {2}foedrum resume 21 implement#1\n$/);
    nothingOpened();
  });

  it('inside a Claude Code session, prints the line to run in a terminal and opens nothing', async () => {
    const result = await resume(undefined, {
      env: { CLAUDE_CODE_CHILD_SESSION: '1' },
      terminal: { tty: false },
    });
    assert.deepEqual(result, {
      exitCode: 0,
      stdout: `foedrum resume opens claude in a terminal, which a Claude Code session cannot hand over; run this in a terminal in ${cwd}:\n  foedrum resume 21 implement#1\n`,
      stderr: '',
    });
    nothingOpened();
  });

  it('refuses a batch that started brewing again while the setup was read, and claims nothing', async () => {
    const setupWhileRetried = async () => {
      const log = createCommandLog({ store, recipes });
      const retried = log.issue({ kind: 'retry', batchId: '21-1', by: 'ada', via: 'terminal' }, t0);
      assert.equal(retried.kind, 'accepted');
      return { kind: 'ready' as const, setup };
    };
    assert.deepEqual(
      await resume(undefined, { setup: setupWhileRetried }),
      refused('#21 is brewing now: run foedrum resume again to take it over'),
    );
    nothingOpened();
  });

  it('refuses a session id that is no UUID before it looks for a transcript', async (t) => {
    t.mock.method(claudeAgent, 'hasSession', () => assert.fail('no transcript to look for'));
    const result = await resumeOf('28-1');
    assert.deepEqual(
      result,
      refused(
        'attempt plan#1 of batch 28-1 records the session id "not-a-uuid", which is no session id',
      ),
    );
    nothingOpened();
  });

  it("passes the terminal's own variables on, by any case on Windows", async () => {
    const env = {
      Term: 'xterm',
      WT_SESSION: 'a-tab',
      TERM_PROGRAM_VERSION: '1.95',
      LC_CTYPE: 'UTF-8',
      GITHUB_TOKEN: 'a token',
    };
    await resume(undefined, { env, platform: 'win32' });
    const { PATH, GIT_TERMINAL_PROMPT, FOEDRUM_MODE, ...terminal } = started[0]?.env ?? {};
    assert.deepEqual([PATH, GIT_TERMINAL_PROMPT, FOEDRUM_MODE], ['/bin', '0', 'coder']);
    assert.deepEqual(terminal, {
      Term: 'xterm',
      WT_SESSION: 'a-tab',
      TERM_PROGRAM_VERSION: '1.95',
      LC_CTYPE: 'UTF-8',
    });
  });

  it('refuses when stdin is not a terminal, and opens nothing', async () => {
    const result = await resume(undefined, { terminal: { tty: false } });
    assert.deepEqual(
      result,
      refused(
        'stdin is not a terminal, and claude needs one: run foedrum resume in a terminal (on Windows, a console window, or winpty in mintty)',
      ),
    );
    nothingOpened();
  });
});

describe("foedrum resume: where Claude Code keeps a session's transcript (ADR 0116)", () => {
  const home = join(sep, 'home', 'ada');
  /** A disk whose one transcript, of S2, is in the project folder D--work-b under `config`. */
  const diskWith = (config: string) => ({
    home,
    folders: (path: string) =>
      path === join(config, 'projects') ? ['D--work-a', 'D--work-b'] : [],
    exists: (path: string) => path === join(config, 'projects', 'D--work-b', `${S2}.jsonl`),
  });

  it('is CLAUDE_CONFIG_DIR, in any case on Windows, else .claude in the home folder', () => {
    const own = join(home, '.claude');
    const cases: [Record<string, string>, NodeJS.Platform, string][] = [
      [{ CLAUDE_CONFIG_DIR: '/cfg' }, 'linux', '/cfg'],
      [{ claude_config_dir: '/cfg' }, 'linux', own],
      [{ Claude_Config_Dir: 'C:\\cfg' }, 'win32', 'C:\\cfg'],
      [{ CLAUDE_CONFIG_DIR: '' }, 'linux', own],
      [{}, 'darwin', own],
    ];
    for (const [env, platform, config] of cases) {
      const machine = { ...diskWith(config), env, platform };
      assert.equal(claudeAgent.hasSession(S2, machine), true, JSON.stringify([env, platform]));
    }
  });

  it('is found as <id>.jsonl in any project folder under projects/', () => {
    const config = join(sep, 'cfg');
    const at = (folder: string) => ({
      ...diskWith(config),
      env: { CLAUDE_CONFIG_DIR: folder },
      platform: 'linux' as const,
    });
    assert.equal(claudeAgent.hasSession(S2, at(config)), true);
    assert.equal(claudeAgent.hasSession(S1, at(config)), false);
    assert.equal(claudeAgent.hasSession(S2, at(join(sep, 'elsewhere'))), false);
  });
});
