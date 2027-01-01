// What else follows a brewer step's agent: the program that is started, the plan and `foedrum resume`
// when models.jsonc has no such agent, a small fix, the login check and doctor's report. No process
// starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { AgentProgram, AttemptPlan } from '../../src/brewers/agent.ts';
import { programFor, programOf } from '../../src/brewers/agents.ts';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import {
  headlessRunner,
  interactiveBrewerRunner,
  interactiveBrewerRunnerWith,
} from '../../src/brewers/interactive-runner.ts';
import { agentAsksLogin } from '../../src/cli/agent-in-use.ts';
import { type DoctorFacts, diagnose, formatDiagnosis } from '../../src/cli/doctor.ts';
import { type ResumeSetup, runResume } from '../../src/cli/resume.ts';
import { checksOfAgents, type ServeRepository, serveSetup } from '../../src/cli/serve-config.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { BreweryFiles, StepBrewers } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import type { Agent } from '../../src/schemas/models.ts';
import { recipeFile } from '../helpers/brewery-files.ts';
import { linux } from '../helpers/doctor-facts.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { LATE_ID, lateIdAgent, sessionLine } from '../helpers/late-id-agent.ts';
import { modelUsed } from '../helpers/model-used.ts';
import { agentsFile, claudeModels } from '../helpers/models.ts';
import { attempt, clean, plan, report, runnerOf } from '../helpers/played-runner.ts';
import { planned, plansOver, SESSION, startedOn } from '../helpers/project-plans.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { config, serveInputs } from '../helpers/serve-brewery.ts';
import { claudeOnDisk, knowSecondAgent, OTHER_ID, sessionAgent } from '../helpers/session-agent.ts';
import { recipeBrewers } from '../helpers/step-limits.ts';

/** The default recipes' brewers, each step of theirs naming `agent`. */
const namingAgent = (agent: string): StepBrewers => ({
  ...recipeBrewers,
  find: (...step) => {
    const found = recipeBrewers.find(...step);
    return found === undefined ? undefined : { ...found, agent };
  },
});

const noProcess: ExecProcess = async () => assert.fail('no process runs');

describe("the program of a step's agent", () => {
  /** A plan of the second agent's kind that takes the session `session`. */
  const otherPlan = (session: 'new' | 'resume', more: Partial<AttemptPlan> = {}): AttemptPlan =>
    plan({
      kind: 'other',
      call: { ...plan().call, session: { kind: session, id: OTHER_ID } },
      ...more,
    });

  // The second agent fails to build a headless run, so no process starts.
  for (const { run, kind, says } of [
    { run: 'a new', kind: 'new', says: /no headless run is started/ },
    { run: 'a resumed', kind: 'resume', says: /no headless run is continued/ },
  ] as const) {
    it(`starts ${run} headless run with the program of the plan's kind`, async (t) => {
      knowSecondAgent(t);
      const runner = headlessRunner(
        '/opt/claude/bin/claude',
        noProcess,
      )(async () => otherPlan(kind));

      const { ending } = await runner.start(attempt).ended;

      assert.match('reason' in ending ? ending.reason : ending.kind, says);
    });
  }

  it("opens a session with the program of the plan's kind", async (t) => {
    knowSecondAgent(t, { openSession: () => assert.fail('no session of the second agent') });
    const runner = interactiveBrewerRunner({
      claude: '/opt/claude/bin/claude',
      plan: async () => otherPlan('resume'),
      setup: noProcess,
      foreground: () => assert.fail('no session is opened'),
      terminalEnv: {},
      platform: 'linux',
      say: () => {},
    });

    const { ending } = await runner.start(attempt).ended;

    assert.match(
      'reason' in ending ? ending.reason : ending.kind,
      /no session of the second agent/,
    );
  });

  /** The second agent's program for its kind, and no program for any other. */
  const pickOther = (other: AgentProgram) => (kind: string) =>
    kind === 'other' ? other : undefined;

  it("reads a headless run's output with the program of the plan's kind", async () => {
    const recorded: string[] = [];
    const { runner } = runnerOf(
      claudeAgent,
      otherPlan('new', { call: { ...plan().call, session: { kind: 'new', id: '' } } }),
      [{ lines: [sessionLine(LATE_ID)], result: clean }],
      { programOf: pickOther(lateIdAgent().agent) },
    );

    await runner.start({ ...attempt, recordSession: (id) => recorded.push(id) }).ended;

    assert.deepStrictEqual(recorded, [LATE_ID]);
  });

  it("asks the program of the plan's kind for the id of a session it opened", async () => {
    const recorded: string[] = [];
    const other = { ...lateIdAgent().agent, sessionId: () => LATE_ID };
    const runner = interactiveBrewerRunnerWith({
      claude: '/opt/other/bin/other',
      agent: claudeAgent,
      programOf: pickOther(other),
      plan: async () =>
        otherPlan('new', {
          call: { ...plan().call, session: { kind: 'new', id: '' } },
          interactive: { file: '/work/attempt/prompt.md', firstMessage: 'Read it.' },
        }),
      headless: () => assert.fail('no attempt runs headless'),
      foreground: async () => 0,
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
      // No timed ask: the one when the session closes is enough.
      wait: () => new Promise(() => {}),
    });

    await runner.start({ ...attempt, recordSession: (id) => recorded.push(id) }).ended;

    assert.deepStrictEqual(recorded, [LATE_ID]);
  });

  it('is the one the runner was given for a kind Foedrum does not know', () => {
    const { agent } = sessionAgent();

    assert.equal(programFor('no-such-kind', { agent, programOf }), agent);
  });
});

describe('a step whose agent models.jsonc no longer defines', () => {
  it('has no plan: it never runs with the default agent’s login', async () => {
    const plans = plansOver(startedOn('pint', 'implement'), namingAgent('nobody'));

    await assert.rejects(planned(plans, 'implement'), /agent "nobody" is not defined/);
  });

  it('is not resumed by foedrum resume, which opens and writes nothing', async (t) => {
    const store = openSqliteEventStore(':memory:');
    t.after(() => store.close());
    const recipes = fakeRecipes({ pint: fakeRecipe({ steps: ['implement'], maxAttempts: 1 }) });
    const log = createCommandLog({ store, recipes });
    const worktree = join('/work', 'attempt-1');
    const at = new Date('2026-10-22T12:00:00.000Z');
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
          session: { id: SESSION, agent: 'claude_sub', worktree },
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
    const setup: ResumeSetup = {
      workRoot: join('/work'),
      repositories: [
        {
          repo: 'acme/api',
          source: 'local',
          base: 'origin/main',
          clone: join('/clones', 'api'),
          tools: [],
        } as unknown as ServeRepository,
      ],
      models: claudeModels({ standard: 'claude-sonnet-5-5' }),
      brewers: namingAgent('nobody'),
      claude: join('/bin', 'claude'),
      sandbox: false,
      brewerEnv: { base: {}, forced: {} },
    };

    const result = await runResume(
      { batch: '31-1' },
      {
        ...claudeOnDisk,
        cwd: join('/brewery'),
        running: () => assert.fail('no running batch is taken over'),
        openStore: () => ({ ...store, close: () => {} }),
        setup: async () => ({ kind: 'ready', setup }),
        worktrees: () => assert.fail('no worktree is made'),
        writeSettings: () => assert.fail('no settings are written'),
        writeSystemPrompt: () => assert.fail('no system prompt is written'),
        terminal: { tty: true },
        env: {},
        platform: 'linux',
        claude: () => assert.fail('no session is opened'),
        now: () => at,
        heartbeat: () => () => {},
        say: () => {},
        pid: 1,
      },
    );

    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /batch 31-1: the agent "nobody" is not defined/);
  });
});

const ON_STRONG = { model: 'strong', effort: 'full' } as const;
const ON_LIGHT = { model: 'light', effort: 'small' } as const;
const EVERY_LEVEL = {
  models: { light: 'a-light', standard: 'a-standard', strong: 'a-strong' },
  efforts: { small: 'low', moderate: 'medium', full: 'xhigh' },
};
const OWN_LOGIN = { apiKeyHelper: '/home/ann/bin/key-helper' };

/** A Brewery whose `stout` has the cellarman's steps `first` and `second`, with their fields. */
const brewery = (
  first: Record<string, unknown>,
  second: Record<string, unknown> = ON_LIGHT,
): BreweryFiles => ({
  ...serveInputs().files.brewery,
  recipes: [
    recipeFile(
      'stout',
      [
        brewerStep('first', 'cellarman', first),
        brewerStep('second', 'cellarman', second),
        { action: 'openPullRequest' },
      ],
      { testFirst: false },
    ),
  ],
});

describe('a small fix of a brewer whose first step names another agent', () => {
  it("runs at the level and effort of its first step on the Brewery's agent", () => {
    const inputs = serveInputs();
    const models = agentsFile({ claude_sub: EVERY_LEVEL, claude_api: EVERY_LEVEL });
    const result = serveSetup({
      ...inputs,
      files: {
        ...inputs.files,
        models,
        brewery: brewery({ ...ON_STRONG, agent: 'claude_api' }),
      },
    });
    assert.ok(result.kind === 'ready', result.kind === 'refused' ? result.problems.join('\n') : '');

    const brewer = result.setup.fixBrewer('cellarman')?.brewer;

    assert.deepStrictEqual([brewer?.model, brewer?.effort], ['light', 'small']);
  });
});

describe("the program's own login, where a step names an agent", () => {
  const models = agentsFile({
    claude_sub: { ...EVERY_LEVEL, settings: OWN_LOGIN },
    claude_api: EVERY_LEVEL,
  });

  it('is asked for when that agent relies on it, though the default agent does not', () => {
    const named = brewery({ ...ON_LIGHT, agent: 'claude_api' });

    assert.equal(agentAsksLogin(config(), models, named), true);
  });

  it('is not asked for when no agent in use relies on it', () => {
    assert.equal(agentAsksLogin(config(), models, brewery(ON_LIGHT)), false);
  });

  it('goes by the default agent alone where the recipes do not load', () => {
    const named = brewery({ ...ON_LIGHT, agent: 'claude_api' });
    const broken = { ...named, recipes: [{ path: 'recipes/stout.jsonc', text: '{' }] };

    assert.equal(agentAsksLogin(config(), models, broken), false);
  });

  it('goes by the default agent alone where no Brewery files were read', () => {
    const relies = agentsFile({ claude_sub: EVERY_LEVEL });

    assert.equal(agentAsksLogin(config(), relies, undefined), true);
  });

  it('is not asked for where there is no foedrum.jsonc', () => {
    assert.equal(agentAsksLogin(undefined, models, brewery(ON_LIGHT)), false);
  });
});

describe('the checks of the agents in use', () => {
  it("count the level of a step that names no agent for the Brewery's agent alone", () => {
    const oneModel = (model: string) =>
      claudeModels({ light: model, standard: model, strong: model });

    const checks = checksOfAgents(
      [
        { name: 'claude_sub', agent: oneModel('a-sub') },
        { name: 'claude_api', agent: oneModel('a-api') },
      ],
      'claude_sub',
      [
        { model: 'light', agent: 'claude_api' },
        { model: 'standard', agent: 'claude_api' },
        { model: 'strong' },
      ],
      undefined,
      linux(),
    );

    assert.deepStrictEqual(
      checks?.lines.filter((line) => line.includes('the same as')),
      ['The agent claude_api runs standard on a-api, the same as light'],
    );
  });

  it('name the agent of each line that says two levels run on one model', () => {
    const agent = claudeModels({ light: 'a-model', standard: 'a-model' });

    const checks = checksOfAgents(
      [
        { name: 'claude_sub', agent },
        { name: 'claude_api', agent },
      ],
      'claude_sub',
      [
        { model: 'light' },
        { model: 'standard' },
        { model: 'light', agent: 'claude_api' },
        { model: 'standard', agent: 'claude_api' },
      ],
      undefined,
      linux(),
    );

    assert.deepStrictEqual(
      checks?.lines.filter((line) => line.includes('the same as')),
      [
        'The agent claude_sub runs standard on a-model, the same as light',
        'The agent claude_api runs standard on a-model, the same as light',
      ],
    );
  });

  it('say nothing of an agent of a kind Foedrum lacks', () => {
    const agent = { ...claudeModels({}), kind: 'no-such-kind' } as unknown as Agent;

    const checks = checksOfAgents(
      [{ name: 'other_sub', agent }],
      'other_sub',
      [],
      undefined,
      linux(),
    );

    assert.equal(checks, undefined);
  });
});

describe('foedrum doctor over the agents the steps name', () => {
  const facts = (over: Partial<DoctorFacts>): DoctorFacts => ({
    ...linux(),
    config: config(),
    ...over,
  });

  it('checks the program’s login for the agent that relies on it, and for no other', () => {
    const { problems } = diagnose(
      facts({
        models: agentsFile({
          claude_sub: { ...EVERY_LEVEL, settings: OWN_LOGIN },
          claude_api: EVERY_LEVEL,
        }),
        brewery: brewery({ ...ON_LIGHT, agent: 'claude_api' }),
        login: { exitCode: 2, output: '' },
      }),
    );

    assert.deepStrictEqual(
      problems.map(({ what }) => what).filter((what) => what.startsWith('the login of')),
      ['the login of the agent claude_api could not be checked'],
    );
  });

  it('says where the model traffic of each agent in use goes, and warns of a login in its env', () => {
    const gateway = (host: string, env: Record<string, string> = {}) => ({
      ...EVERY_LEVEL,
      settings: { env: { ANTHROPIC_BASE_URL: `https://${host}`, ...env } },
    });

    const { modelTraffic, problems } = diagnose(
      facts({
        models: agentsFile({
          claude_sub: gateway('first.example'),
          claude_api: gateway('second.example', { ANTHROPIC_AUTH_TOKEN: 'a login of the agent' }),
        }),
        brewery: brewery({ ...ON_LIGHT, agent: 'claude_api' }),
      }),
    );

    assert.match(modelTraffic ?? '', /first\.example.*claude_sub.*\n.*second\.example.*claude_api/);
    const warned = problems.filter(({ what }) => what.startsWith('the "env" of the agent'));
    assert.equal(warned.length, 1);
    assert.match(warned[0]?.what ?? '', /claude_api/);
  });

  for (const { agent, has } of [
    { agent: 'claude_api', has: 'no model for the level' },
    { agent: 'nobody', has: 'no block at all' },
  ]) {
    it(`says no model for the level of a step whose agent has ${has}`, () => {
      const report = formatDiagnosis(
        diagnose(
          facts({
            models: agentsFile({
              claude_sub: EVERY_LEVEL,
              claude_api: { models: {}, efforts: {} },
            }),
            brewery: brewery({ ...ON_STRONG, agent }),
          }),
        ),
      );

      assert.ok(
        report.includes(`  stout first: ${agent}, no model for the level "strong" (recipe)\n`),
        report,
      );
    });
  }

  it("holds a step's model against the tasted list of the agent the step names", () => {
    const entry = {
      brewer: 'cellarman',
      recipe: 'stout',
      level: 'light',
      effort: 'small',
      model: 'a-light',
      passed: 9,
      runs: 10,
      baseline: { passed: 8, runs: 10, model: 'a-strong' },
      tokensPerOrder: 412000,
      tokensPerOrderSplit: { output: 12000, cacheRead: 380000, cacheWrite: 19000, input: 1000 },
      date: '2026-11-20',
    };

    const { tasting } = diagnose(
      facts({
        models: agentsFile({
          claude_sub: EVERY_LEVEL,
          claude_api: { ...EVERY_LEVEL, tasted: [entry] },
        }),
        brewery: brewery({ ...ON_LIGHT, agent: 'claude_api' }),
        tasting: {
          used: [modelUsed({ recipe: 'stout', stepId: 'first', model: 'a-light' })],
          at: new Date('2026-11-30T12:00:00.000Z'),
        },
      }),
    );

    assert.match(tasting ?? '', /every model in use in the last \d+ days was tasted/);
  });

  it('finds nothing tasted for a step whose agent models.jsonc does not define', () => {
    const { tasting } = diagnose(
      facts({
        models: agentsFile({ claude_sub: EVERY_LEVEL }),
        brewery: brewery({ ...ON_LIGHT, agent: 'nobody' }),
        tasting: {
          used: [modelUsed({ recipe: 'stout', stepId: 'first', model: 'a-light' })],
          at: new Date('2026-11-30T12:00:00.000Z'),
        },
      }),
    );

    assert.match(tasting ?? '', /never tasted \(a-light for cellarman\)/);
  });
});
