// What serve, brew, resume, review and the checks take from the object of the agent of another kind
// than claude: its rules' tool names, its login variables, its session ids and its program. The
// agents are test doubles and no process starts.

import assert from 'node:assert/strict';
import { join, sep } from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { planAttempt } from '../../src/brewers/attempt-plan.ts';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import { checksEnv } from '../../src/checks/setup.ts';
import { runBrew } from '../../src/cli/brew.ts';
import { type ResumeSetup, type ResumeShell, runResume } from '../../src/cli/resume.ts';
import { runServe } from '../../src/cli/serve.ts';
import type { ServeRepository, ServeSetup } from '../../src/cli/serve-config.ts';
import { reviewSessionOf } from '../../src/cli/serve-review.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Git } from '../../src/workspace/git.ts';
import { brewFixture, request } from '../helpers/brew-fixture.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders } from '../helpers/events.ts';
import { behave } from '../helpers/fake-brewer-runner.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { lateIdAgent } from '../helpers/late-id-agent.ts';
import { claudeModels, otherModels } from '../helpers/models.ts';
import type { ProgramPaths } from '../helpers/played-runner.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { brewer, workRootSetup } from '../helpers/serve-brewery.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';
import {
  claudeOnDisk,
  knowSecondAgent,
  OTHER_ID,
  onClaude,
  sessionAgent,
} from '../helpers/session-agent.ts';
import { makeTempDir } from '../helpers/temp-dir.ts';

/** `setup` with the Brewery's agent of the second kind. */
const onOther = (setup: ServeSetup): ServeSetup => ({
  ...setup,
  models: otherModels(),
  agents: { [setup.agent]: otherModels() },
});

const loaded = loadRecipes({
  recipes: [
    { path: 'recipes/pint.jsonc', text: recipeText('pint', [brewerStep('implement', 'coder')]) },
  ],
  brewers: [
    {
      path: 'brewers/coder.md',
      text: brewerText('coder', {
        access: 'write',
        tools: { allow: ['read', 'edit', 'run(npm test)'], deny: [] },
      }),
    },
  ],
});
assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));

/** The line of the engine's fixed rules that names the tools files are written with. */
const writersLine = (text: string | undefined): string | undefined =>
  text?.split('\n').find((line) => line.startsWith('- Write and change files with '));

describe("an attempt's fixed rules", () => {
  it("name the tools of the agent's object", (t) => {
    knowSecondAgent(t, lateIdAgent().agent);
    const found = loaded.brewers.find('pint', 'implement') ?? assert.fail('no brewer');

    const planned = planAttempt({
      brewer: found.brewer,
      instructions: found.instructions,
      worktree: join(sep, 'work', 'tree'),
      inputs: [],
      models: otherModels(),
      repoTools: [],
      sandbox: false,
      settingsFile: join(sep, 'work', 'settings.json'),
      sessionId: '',
      env: { base: {}, forced: {}, platform: 'linux' },
    });

    assert.match(writersLine(planned.systemPrompt?.text) ?? '', /with other-shell,/);
  });

  it("ask claude's object for no more than the brewer's rights", (t) => {
    const asked: unknown[] = [];
    const { permissions } = claudeAgent;
    onClaude(t, 'permissions', (rights: Parameters<typeof permissions>[0]) => {
      asked.push(rights);
      return permissions(rights);
    });
    const found = loaded.brewers.find('pint', 'implement') ?? assert.fail('no brewer');

    const planned = planAttempt({
      brewer: found.brewer,
      instructions: found.instructions,
      worktree: join(sep, 'work', 'tree'),
      inputs: [],
      models: claudeModels({ standard: 'claude-sonnet-5-5' }),
      repoTools: [],
      sandbox: false,
      settingsFile: join(sep, 'work', 'settings.json'),
      sessionId: '0f8fad5b-d9cb-469f-a165-70867728950e',
      env: { base: {}, forced: {}, platform: 'linux' },
    });

    assert.deepStrictEqual(asked, [planned.permissions]);
  });
});

describe('the environment of a check or a setup', () => {
  it('holds the login variables of no kind of agent', (t) => {
    knowSecondAgent(t);

    const env = checksEnv(
      { base: { PATH: '/bin', OTHER_HOME: '/home/ann/.other', OTHER_KEY_A: 'x' }, forced: {} },
      'linux',
    );

    assert.deepStrictEqual(env, { PATH: '/bin' });
  });
});

/** The sessions on the starts of the attempts `store` holds. */
const sessionsOf = (store: EventStore) =>
  store
    .eventsAfter(0)
    .flatMap(({ event }: { event: Event }) =>
      event.type === 'step.started' && event.session !== undefined ? [event.session] : [],
    );

describe('serve with an agent that picks its own session ids', () => {
  const f = serveFixture();

  it('serves with new sessions that carry no id', async (t) => {
    knowSecondAgent(t, lateIdAgent().agent);

    await runServe(onOther(f.setup), f.shell());

    const sessions = sessionsOf(f.store);
    assert.ok(sessions.length > 0, f.lines.join('\n'));
    assert.deepStrictEqual(
      sessions.filter((session) => 'id' in session),
      [],
    );
  });
});

describe('brew with an agent that picks its own session ids', () => {
  const f = brewFixture();

  it('brews with new sessions that carry no id', async (t) => {
    knowSecondAgent(t, lateIdAgent().agent);
    // The step alone names the second agent: the Brewery's stays claude.
    const named = loadRecipes({
      recipes: [
        {
          path: 'recipes/stout.jsonc',
          text: recipeText(
            'stout',
            [
              brewerStep('brew', 'cellarman', {
                model: 'light',
                effort: 'small',
                agent: 'other_sub',
              }),
              { action: 'openPullRequest' },
            ],
            { testFirst: false },
          ),
        },
      ],
      brewers: [{ path: 'brewers/cellarman.md', text: brewer }],
    });
    assert.ok(named.valid, named.valid ? '' : named.problems.join('\n'));
    const setup: ServeSetup = {
      ...f.setup,
      agents: { ...f.setup.agents, other_sub: otherModels() },
      recipes: named.recipes,
      brewers: named.brewers,
    };

    await runBrew(setup, f.shell(behave.succeed()), request);

    const sessions = sessionsOf(f.store);
    assert.ok(sessions.length > 0, f.lines.join('\n'));
    assert.deepStrictEqual(
      sessions.map((session) => ({ agent: session.agent, id: 'id' in session })),
      sessions.map(() => ({ agent: 'other_sub', id: false })),
    );
  });
});

describe('foedrum resume of a session of an agent of another kind', () => {
  const at = new Date('2026-10-22T12:00:00.000Z');
  const recipes = fakeRecipes({ pint: fakeRecipe({ steps: ['implement'], maxAttempts: 1 }) });
  const worktree = join(sep, 'work', 'attempt-1');
  const claude = join(sep, 'bin', 'claude');

  const setupOf = (models: ResumeSetup['models']): ResumeSetup => ({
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
    agents: { claude_sub: models, other_sub: otherModels() },
    brewers: loaded.brewers,
    claude,
    sandbox: false,
    brewerEnv: { base: {}, forced: {} },
  });

  /** Resumes an attempt whose session is `id`, on the agent `models`, and what it did. */
  const resume = async (
    t: TestContext,
    id: string,
    models: ResumeSetup['models'],
    programPath: NonNullable<ProgramPaths['programPath']>,
    session: { agent: string; asked?: string } = { agent: 'claude_sub' },
  ) => {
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
          session: { id, ...session, worktree },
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
      assert.equal(log.issue(command, at).kind, 'accepted', JSON.stringify(command));
    }
    const started: string[][] = [];
    const written: { file: string; settings: unknown }[] = [];
    const rules: string[] = [];
    const shell: ResumeShell & ProgramPaths = {
      ...claudeOnDisk,
      cwd: join(sep, 'brewery'),
      running: () => assert.fail('no running batch is taken over'),
      openStore: () => ({ ...store, close: () => {} }),
      setup: async () => ({ kind: 'ready', setup: setupOf(models) }),
      worktrees: async () => ({
        recreate: async (_ref, commit) => ({ path: worktree, branch: 'b', commit }),
        checkout: () => assert.fail('no Brewery order is resumed here'),
      }),
      writeSettings: (file, settings) => {
        written.push({ file, settings });
      },
      writeSystemPrompt: (_file, text) => {
        rules.push(text);
      },
      terminal: { tty: true },
      env: {},
      platform: 'linux',
      claude: async (program, args) => {
        started.push([program, ...args]);
        return 0;
      },
      now: () => at,
      heartbeat: () => () => {},
      say: () => {},
      pid: 1,
      programPath,
    };
    const result = await runResume({ batch: '31-1' }, shell);
    return { result, started, written, rules };
  };

  const otherPath = (name: string) => (name === 'other' ? '/opt/other/bin/other' : undefined);

  it("opens it with that agent's object and program, and writes the settings the object wrote", async (t) => {
    const text = 'may = ["read"]\n';
    const { agent, looked } = sessionAgent();
    knowSecondAgent(t, {
      ...agent,
      openSession: (opening) => ({
        ...agent.openSession(opening),
        settings: { file: 'settings.other', content: text as unknown as object },
      }),
    });
    const claudeSub = claudeModels({ standard: 'claude-sonnet-5-5' });

    // The Brewery's agent is claude: the session ran on the backup of the second kind.
    const { result, started, written } = await resume(t, OTHER_ID, claudeSub, otherPath, {
      agent: 'other_sub',
      asked: 'claude_sub',
    });

    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepStrictEqual(looked, [OTHER_ID]);
    assert.deepStrictEqual(started, [
      ['/opt/other/bin/other', 'talk', 'resume', OTHER_ID, 'o-standard', 'normal'],
    ]);
    assert.deepStrictEqual(written, [{ file: 'settings.other', settings: text }]);
  });

  it("gives it rules that name the tools of that agent's object", async (t) => {
    knowSecondAgent(t);

    const { result, rules } = await resume(t, OTHER_ID, otherModels(), otherPath);

    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(writersLine(rules[0]) ?? '', /with other-shell,/);
  });

  it('opens nothing where its program is not installed, which it names', async (t) => {
    knowSecondAgent(t);

    const { result, started } = await resume(t, OTHER_ID, otherModels(), () => undefined);

    assert.deepStrictEqual(started, []);
    assert.equal(result.exitCode, 1);
    // The agent's name alone, not the recorded session id that starts with it.
    assert.match(result.stderr, /\bother\b(?!-)/);
    assert.doesNotMatch(result.stderr, /session id/);
  });

  it('opens a session of claude with the program of its setup', async (t) => {
    const session = '0f8fad5b-d9cb-469f-a165-70867728950e';

    const { result, started } = await resume(
      t,
      session,
      claudeModels({ standard: 'claude-sonnet-5-5' }),
      () => '/found/on/path/claude',
    );

    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(started[0]?.[0], claude);
  });
});

describe('a review with an agent of another kind than claude in use', () => {
  const noProcess: ExecProcess = async () => assert.fail('no process runs');
  const head = '12'.repeat(20);

  /** Runs one review session on `setup`, and what it ran. */
  const review = async (
    t: TestContext,
    more: (setup: ServeSetup) => Partial<Parameters<typeof reviewSessionOf>[0]>,
  ) => {
    const dir = makeTempDir('agent-by-kind-review');
    t.after(() => dir.remove());
    const setup = workRootSetup(dir.path);
    const gitRuns: (readonly string[])[] = [];
    const git: Git = async (_cwd, args) => {
      gitRuns.push(args);
      return { code: 1, stdout: '', stderr: 'no git here' };
    };
    const session = reviewSessionOf({
      setup,
      git,
      exec: noProcess,
      setupExec: noProcess,
      platform: 'linux',
      ...more(setup),
    });
    const result = await session(
      {
        inputs: { issue: 'Add a flag.', pullRequest: 'Adds it.', comments: [], brief: '' },
        batchId: '12-1',
        pullRequest: 'https://github.com/acme/web/pull/1',
        head,
      },
      new AbortController().signal,
    );
    return { result, gitRuns };
  };

  const refused = (result: Awaited<ReturnType<typeof review>>['result']) => {
    assert.equal(result.kind, 'failed');
    const reason = result.kind === 'failed' ? result.reason : '';
    assert.match(reason, /\bother\b/);
    assert.match(reason, /\bclaude\b/);
  };

  it("starts nothing where the Brewery's agent is of that kind, and says why", async (t) => {
    knowSecondAgent(t);

    const { result, gitRuns } = await review(t, (setup) => ({ setup: onOther(setup) }));

    assert.deepStrictEqual(gitRuns, []);
    refused(result);
  });

  it('starts nothing where the backup chain picks an agent of that kind, and says why', async (t) => {
    knowSecondAgent(t);

    const { result, gitRuns } = await review(t, (setup) => ({
      setup: { ...setup, agents: { ...setup.agents, other_sub: otherModels() } },
      choose: async () => ({ agent: 'other_sub', passed: [] }),
    }));

    assert.deepStrictEqual(gitRuns, []);
    refused(result);
  });

  it('goes on to the repository where claude is in use', async (t) => {
    knowSecondAgent(t);

    // An agent of the second kind is listed, as a backup or a step's would be, and not picked.
    const { gitRuns } = await review(t, (setup) => ({
      setup: { ...setup, agents: { ...setup.agents, other_sub: otherModels() } },
    }));

    assert.ok(gitRuns.length > 0);
  });
});
