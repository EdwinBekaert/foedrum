// The edges of an agent's backup chain: how a reset reads, how a chain that comes back to itself
// ends, what is asked of claude and for how long, and when a resumed session may change its login.
// Fake asks over an injected clock; no process starts.

import assert from 'node:assert/strict';
import { join, sep } from 'node:path';
import { describe, it } from 'node:test';
import type { AttemptPlan } from '../../src/brewers/agent.ts';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import {
  ASK_KEPT_MS,
  chainBackups,
  createAgentChain,
  defaultAgentFor,
  noneServes,
} from '../../src/cli/agent-chain.ts';
import { type ResumeSetup, runResume } from '../../src/cli/resume.ts';
import { mergedModels, type ServeRepository, serveSetup } from '../../src/cli/serve-config.ts';
import { serveShell } from '../../src/cli/serve-shell.ts';
import { createChainMemory, heldUntil, RETRY_MS } from '../../src/engine/agent-memory.ts';
import type { AttemptEnd } from '../../src/engine/brewer-runner.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import {
  agentsJustMet,
  resumeOf,
  unresumedOnAnotherAgent,
} from '../../src/engine/session-resume.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import type { Event, OutOfTokens } from '../../src/schemas/events.ts';
import { type Agents, backupProblems, chainOf } from '../../src/schemas/models.ts';
import { AUTH, answered } from '../helpers/agent-checks.ts';
import { brewerText, recipeFile, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, proofChosenEvent, recipeChosenBy } from '../helpers/events.ts';
import { unreachableOutcome } from '../helpers/failed-attempt.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { agentsFile, CLAUDE_EFFORTS, claudeModels } from '../helpers/models.ts';
import { projectGit } from '../helpers/project-git.ts';
import {
  brewery,
  FIRST,
  folder,
  PROJECT_SUB,
  projectCellar,
  projectSetup,
  succeeded,
  WEB_CLONE,
} from '../helpers/project-serve.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { fakeResumeShell } from '../helpers/resume-shell.ts';
import { brewer, serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import {
  batchOf,
  claude,
  crashed,
  fresh,
  id,
  plan,
  scheduled,
  worktree,
} from '../helpers/session-events.ts';

/** A moment of the first week of January 2027 in this machine's time zone; the 4th is a Monday. */
const local = (day: number, hour: number, minute = 0) => new Date(2027, 0, day, hour, minute);
const monday = local(4, 10).toISOString();

describe('how long a limit or a refused key is held', () => {
  const limit = (resets: string, at = monday) =>
    heldUntil({ at, outOfTokens: { kind: 'window', limit: 'weekly', resets } });
  const retried = local(4, 10).getTime() + RETRY_MS;

  it('is held for 15 minutes', () => {
    assert.equal(RETRY_MS, 15 * 60_000);
  });

  for (const [resets, opens] of [
    ['3pm', local(4, 15)],
    ['3:30 PM', local(4, 15, 30)],
    ['12:00am', local(5, 0)],
    ['12pm', local(4, 12)],
    ['8:30am', local(5, 8, 30)],
    ['Tue 9am', local(5, 9)],
    ['Mon 12:00am', local(11, 0)],
  ] as const) {
    it(`holds a window limit that resets ${resets} until that moment`, () => {
      assert.equal(limit(resets), opens.getTime());
    });
  }

  for (const resets of [
    '',
    '3',
    '13pm',
    '3:60pm',
    'Mon3pm',
    'Funday 3pm',
    'at 3pm',
    '3pm UTC',
    // Just past as the limit was met, up to a full hour.
    '9:30am',
    '9am',
  ]) {
    it(`holds a window limit that resets "${resets}" for 15 minutes`, () => {
      assert.equal(limit(resets), retried);
    });
  }

  for (const [resets, met, opens] of [
    ['6pm (Europe/Paris)', '2027-01-04T10:00:00.000Z', '2027-01-04T17:00:00.000Z'],
    ['1am (Asia/Tokyo)', '2027-01-04T10:00:00.000Z', '2027-01-04T16:00:00.000Z'],
    ['Mon 12:00am (America/New_York)', '2027-01-04T10:00:00.000Z', '2027-01-11T05:00:00.000Z'],
    [
      'Oct 13 at 10am (America/Buenos_Aires)',
      '2026-10-08T12:00:00.000Z',
      '2026-10-13T13:00:00.000Z',
    ],
    ['Jul 31, 2am (UTC)', '2026-07-29T12:00:00.000Z', '2026-07-31T02:00:00.000Z'],
    ['Dec 28, 2pm (UTC)', '2026-12-27T12:00:00.000Z', '2026-12-28T14:00:00.000Z'],
    // Over the turn of the year, without it and with it.
    ['Jan 2, 3:30pm (UTC)', '2026-12-30T12:00:00.000Z', '2027-01-02T15:30:00.000Z'],
    ['Jan 2, 2027, 3pm (UTC)', '2026-12-30T12:00:00.000Z', '2027-01-02T15:00:00.000Z'],
    // Summer time starts in between.
    ['Mar 29 at 9am (Europe/Brussels)', '2027-03-27T12:00:00.000Z', '2027-03-29T07:00:00.000Z'],
  ] as const) {
    it(`holds a window limit met at ${met} that resets ${resets} until ${opens}`, () => {
      assert.equal(new Date(limit(resets, met)).toISOString(), opens);
    });
  }

  for (const resets of [
    'when the moon is full',
    '6pm (Nowhere/Town)',
    '6pm ()',
    'Foo 5, 3pm (UTC)',
    'Jan 32, 3pm (UTC)',
    // Past as the limit was met, so the next one is a year away; then further than a week.
    'Jan 3, 2pm (UTC)',
    'Jan 14, 2pm (UTC)',
  ]) {
    it(`holds a window limit that resets "${resets}" for 15 minutes, never longer`, () => {
      const met = '2027-01-04T10:00:00.000Z';
      assert.equal(limit(resets, met), Date.parse(met) + RETRY_MS);
    });
  }

  it('holds a window limit until the moment the agent gave, unless no weekly window can end then', () => {
    const met = '2027-01-04T10:00:00.000Z';
    const given = (resetsAt: string) =>
      new Date(
        heldUntil({
          at: met,
          outOfTokens: { kind: 'window', limit: 'weekly', resets: '6pm (UTC)', resetsAt },
        }),
      ).toISOString();

    assert.equal(given('2027-01-06T08:30:00.000Z'), '2027-01-06T08:30:00.000Z');
    assert.equal(given('2027-01-04T09:00:00.000Z'), '2027-01-04T18:00:00.000Z');
    assert.equal(given('2057-01-04T09:00:00.000Z'), '2027-01-04T18:00:00.000Z');
  });

  it('holds a spend limit, a credit limit and a refused key for 15 minutes', () => {
    const spend = { kind: 'spend', limit: 'monthly spend limit' } as const;
    assert.equal(heldUntil({ at: monday, outOfTokens: spend }), retried);
    assert.equal(heldUntil({ at: monday, outOfTokens: { kind: 'credit' } }), retried);
    assert.equal(heldUntil({ at: monday, refusedKey: true }), retried);
  });
});

const ref = (attempt: number, batchId = 'b1') => ({ batchId, stepId: 'brew', attempt });
const ran = (attempt: number, agent: string, more: Record<string, unknown>): Event[] => [
  eventBuilders['step.started']({
    ...ref(attempt),
    at: monday,
    session: { id: '0f8fad5b-d9cb-469f-a165-708677289501', agent, worktree: 'work/b1/brew/1' },
  }),
  eventBuilders['step.finished']({ ...ref(attempt), at: monday, ...more }),
];
const numbered = (events: readonly Event[]) => (after: number) =>
  events.map((event, index) => ({ id: index + 1, event })).filter(({ id }) => id > after);

describe('what the chain remembers of a log read as it grows', () => {
  const resumed = (batchId: string) =>
    eventBuilders['batch.resumed']({ batchId, at: monday, action: 'retry' });

  it('reads each event once, and a retry frees a refused key for its own batch alone', () => {
    const events = ran(1, 'claude_sub', { refusedKey: true });
    const asked: number[] = [];
    const memory = createChainMemory((after) => {
      asked.push(after);
      return numbered(events)(after);
    });
    const heldFor = (batchId: string) => memory(local(4, 10, 1), batchId)('claude_sub').length;

    assert.equal(heldFor('b1'), 1);
    events.push(resumed('b1'));
    assert.deepEqual([heldFor('b1'), heldFor('b2')], [0, 1]);
    // A key refused after the retry keeps the agent out again.
    events.push(...ran(2, 'claude_sub', { refusedKey: true }));
    assert.equal(heldFor('b1'), 1);
    assert.deepEqual(asked, [0, 2, 3, 3]);
  });

  it('leaves out what is no longer held', () => {
    const memory = createChainMemory(numbered(ran(1, 'claude_sub', { refusedKey: true })));
    assert.deepEqual(memory(local(4, 10, 16))('claude_sub'), []);
    assert.deepEqual(memory(local(4, 10, 16))('claude_api'), []);
  });
});

const agents = (blocks: Record<string, string | undefined>): Agents =>
  Object.fromEntries(
    Object.entries(blocks).map(([name, backup]) => [
      name,
      { ...claudeModels({ light: `${name}-light` }), ...(backup === undefined ? {} : { backup }) },
    ]),
  );

describe('a chain of backups', () => {
  it('ends before an agent it lacks and before one it already holds', () => {
    assert.deepEqual(chainOf(agents({ a: 'gone' }), 'a'), ['a']);
    assert.deepEqual(chainOf(agents({ a: 'a' }), 'a'), ['a']);
    assert.deepEqual(chainOf(agents({ a: 'b', b: 'c', c: 'b' }), 'a'), ['a', 'b', 'c']);
    assert.deepEqual(chainOf(agents({}), 'a'), ['a']);
  });

  it('names every missing backup, and each ring once', () => {
    const problems = backupProblems(
      agents({ d: 'gone', in: 'b', b: 'c', c: 'b', self: 'self', plain: undefined }),
    );
    assert.equal(problems.length, 3, problems.join('\n'));
    assert.equal(
      problems[0],
      'models.jsonc: d: backup: the agent "gone" is not defined: models.jsonc defines b, c, d, in, plain, self',
    );
    // A ring has no first agent, so either reading of it names it.
    assert.match(problems[1] ?? '', /come back to themselves: (b → c → b|c → b → c)$/);
    assert.equal(problems[2], 'models.jsonc: the backups come back to themselves: self → self');
  });

  it('keeps the backup of a default agent unless the Brewery names another', () => {
    const block = (backup?: string) => ({
      models: { light: 'x' },
      efforts: { small: 'low' },
      ...(backup === undefined ? {} : { backup }),
    });
    const defaults = { path: 'defaults/models.jsonc', text: agentsFile({ one: block('two') }) };
    const backupWith = (own: Record<string, unknown>) =>
      mergedModels(agentsFile({ one: own }), defaults, [])?.one?.backup;

    assert.equal(backupWith(block()), 'two');
    assert.equal(backupWith(block('three')), 'three');
  });
});

/** An agent with a login of its own. */
const keyed = (backup?: string) => ({
  ...claudeModels({ light: 'keyed-light' }),
  settings: { apiKeyHelper: '/home/ann/bin/key-helper' },
  ...(backup === undefined ? {} : { backup }),
});
/** sub on claude's own login, then api, then spare. */
const TRIO: Agents = {
  sub: { ...claudeModels({ light: 'sub-light', strong: 'sub-strong' }), backup: 'api' },
  api: keyed('spare'),
  spare: keyed(),
};

const chainWith = (
  over: { events?: Event[]; version?: ReturnType<typeof answered>; login?: typeof AUTH.loggedIn },
  now = { at: local(4, 10) },
) => {
  const asks: string[] = [];
  const exec: ExecProcess = async (_file, args) => {
    asks.push(args.join(' '));
    if (args[0] === 'auth') return over.login ?? AUTH.loggedIn;
    return over.version ?? answered(0, '2.1.350 (Claude Code)\n');
  };
  const choose = createAgentChain({
    setup: { claude: '/bin/claude', workRoot: '/work', brewerEnv: { base: {}, forced: {} } },
    exec,
    clock: () => now.at,
    events: numbered(over.events ?? []),
  });
  return { choose, asks, now };
};
const light = (agent: { models: { light?: string | undefined } }) => agent.models.light;

describe('what the chain asks and passes over', () => {
  it('asks nothing for an agent without a backup', async () => {
    const { choose, asks } = chainWith({ login: AUTH.loggedOut });
    assert.deepEqual(await choose({ asked: 'spare', agents: TRIO, model: light }), {
      agent: 'spare',
      passed: [],
    });
    assert.deepEqual(asks, []);
  });

  it('passes over an agent with no model for the work', async () => {
    const { choose } = chainWith({});
    const picked = await choose({
      asked: 'sub',
      agents: TRIO,
      model: (agent) => agent.models.strong,
    });
    assert.deepEqual(picked, { agent: 'sub', passed: [] });
    const none = await choose({
      asked: 'sub',
      agents: TRIO,
      model: (agent) => agent.models.standard,
    });
    assert.equal(none.agent, undefined);
    assert.deepEqual(
      none.passed.map(({ why }) => why),
      Array(3).fill('it has no model for this work'),
    );
  });

  it('holds nothing against an agent when the version ask is cut off', async () => {
    const { choose } = chainWith({ version: { ...answered(null), killed: 'timed-out' } });
    assert.equal((await choose({ asked: 'sub', agents: TRIO, model: light })).agent, 'sub');
  });

  it('asks the version and login again once the answers are a minute old', async () => {
    const { choose, asks, now } = chainWith({});
    const pick = () => choose({ asked: 'sub', agents: TRIO, model: light });
    await pick();
    now.at = new Date(now.at.getTime() + ASK_KEPT_MS - 1);
    await pick();
    assert.equal(asks.length, 2);
    now.at = new Date(now.at.getTime() + 1);
    await pick();
    assert.equal(asks.length, 4);
    assert.equal(ASK_KEPT_MS, 60_000);
  });

  it('says how to mend an agent it passes over for what a person must fix', async () => {
    const { choose } = chainWith({ login: AUTH.loggedOut });

    assert.deepEqual(await choose({ asked: 'sub', agents: TRIO, model: light }), {
      agent: 'api',
      passed: [{ name: 'sub', why: 'claude is not logged in (run claude auth login)' }],
    });
  });

  it('gives no time to try again for a reason the log does not hold', async () => {
    const { choose } = chainWith({ version: answered(1, 'boom') });
    const { agent, passed } = await choose({ asked: 'sub', agents: TRIO, model: light });
    assert.equal(agent, undefined);
    assert.deepEqual(
      passed,
      ['sub', 'api', 'spare'].map((name) => ({ name, why: 'claude did not report a version' })),
    );
  });

  it('passes over an agent the step met a moment ago, and says when a held one is tried', async () => {
    const { choose } = chainWith({ events: ran(1, 'api', { refusedKey: true }) });
    const picked = await choose({
      asked: 'sub',
      agents: TRIO,
      model: light,
      met: new Set(['sub', 'spare']),
    });
    assert.equal(picked.agent, undefined);
    const said = noneServes('sub', picked.passed).split('\n');
    assert.equal(said.length, 4);
    assert.match(said[0] ?? '', /backup chain of sub/);
    assert.match(said[1] ?? '', /agent sub cannot serve: it met a limit or a refused key/);
    assert.match(said[2] ?? '', /agent api cannot serve: .*refused.*tried again after 2027-01-0/);
    assert.doesNotMatch(said[3] ?? '', /tried again/);
  });

  it('gives a session outside a recipe the block of the first that can serve, else throws', async () => {
    const setup = { agent: 'sub', agents: TRIO, models: claudeModels({ light: 'own' }) };
    const { choose: inFirst } = chainWith({});
    const { choose: inSecond } = chainWith({ login: AUTH.loggedOut });

    assert.equal(await defaultAgentFor(undefined, setup, light), setup.models);
    assert.equal(await defaultAgentFor(inFirst, setup, light), setup.models);
    assert.equal(await defaultAgentFor(inSecond, setup, light), TRIO.api);
    await assert.rejects(
      defaultAgentFor(inSecond, setup, (agent) => agent.models.standard),
      /no agent of the backup chain of sub can serve/,
    );
  });

  it('starts the asked agent on a step without a brewer, and backs only a chain', async () => {
    const { choose, asks } = chainWith({ login: AUTH.loggedOut });
    const said: string[] = [];
    const backups = chainBackups({
      choose,
      agents: () => TRIO,
      began: () => ({ agents: TRIO, level: undefined }),
      step: () => undefined,
      clock: () => t0,
      say: (line) => said.push(line),
    });

    assert.deepEqual(await backups.pick(ref(1), 'sub'), { agent: 'sub' });
    assert.deepEqual([asks, said], [[], []]);
    assert.deepEqual([backups.backed('sub'), backups.backed('spare')], [true, false]);
  });
});

describe('a small fix on a chain no agent of which can serve', () => {
  const f = serveFixture();

  /** serveShell over a claude that answers `auth` to its login, and the fix it is asked for. */
  const shellWith = (auth: typeof AUTH.loggedIn) => {
    const setup = projectSetup(f.dir.path, {
      models: agentsFile({
        claude_sub: { ...PROJECT_SUB, backup: 'claude_too' },
        claude_too: PROJECT_SUB,
      }),
    });
    const asks: string[] = [];
    const exec: ExecProcess = async (_file, args) => {
      asks.push(args.join(' '));
      return args[0] === 'auth' ? auth : answered(0, '2.1.350 (Claude Code)\n');
    };
    const { fixSession, openStore } = serveShell(setup, {
      root: 'brewery',
      git: () => assert.fail('no worktree is made'),
      out: () => {},
      listen: () => {},
      checkout: () => undefined,
      checks: { exec, platform: 'linux' },
    });
    assert.ok(fixSession, 'serveShell gives no fix session');
    const fix = () =>
      fixSession(
        {
          batchId: 'b1',
          pullRequest: 'https://github.com/acme/web/pull/1',
          head: 'a'.repeat(40),
          brewer: 'cellarman',
          order: 'one sentence in the help',
        },
        new AbortController().signal,
      );
    return { asks, openStore, fix };
  };

  it('asks the chain through the runner no sandbox holds, before serve opened its log', async () => {
    const { asks, fix } = shellWith(AUTH.loggedOut);
    await assert.rejects(fix(), /no agent of the backup chain of claude_sub can serve/);
    assert.deepEqual(asks, ['--version', 'auth status']);
  });

  it('holds against each agent what the log serve opened says of it', async () => {
    const { openStore, fix } = shellWith(AUTH.loggedIn);
    const store = openStore(join(f.dir.path, 'index.db'));
    const at = new Date().toISOString();
    store.withTransaction((tx) => {
      for (const [attempt, agent] of ['claude_sub', 'claude_too'].entries()) {
        const of = ref(attempt + 1);
        const session = { id: id(attempt), agent, worktree: 'work/b1/brew/1' };
        tx.append(eventBuilders['step.started']({ ...of, at, session }));
        tx.append(eventBuilders['step.finished']({ ...of, at, refusedKey: true }));
      }
    });

    await assert.rejects(fix(), /claude_sub cannot serve: .*refused/);
    store.close();
  });
});

describe('the agents a step just met', () => {
  const moved = (attempt: number, agent: string): Event[] => [
    scheduled(attempt, attempt > 1),
    eventBuilders['step.started']({
      ...plan(attempt),
      at: monday,
      session: { id: id(attempt), agent, worktree: worktree(attempt).path },
      worktree: worktree(attempt),
    }),
    eventBuilders['step.finished']({
      ...plan(attempt),
      at: monday,
      outcome: crashed,
      movedOn: true,
    }),
  ];

  it('are those of the moves right before it that ended within the window', () => {
    const batch = batchOf([...moved(1, 'sub'), ...moved(2, 'api'), scheduled(3)]);
    const step = batch.steps.get('plan');
    const met = (minute: number) => [...agentsJustMet(step, 3, local(4, 10, minute), RETRY_MS)];

    assert.deepEqual(met(14), ['api', 'sub']);
    assert.deepEqual(met(15), []);
    assert.deepEqual([...agentsJustMet(undefined, 3, local(4, 10), RETRY_MS)], []);
  });

  /** The agents met before attempt 3, when `second` followed a move off sub. */
  const metPast = (second: Event[]): string[] => {
    const batch = batchOf([...moved(1, 'sub'), scheduled(2), ...second, scheduled(3)]);
    return [...agentsJustMet(batch.steps.get('plan'), 3, local(4, 10, 1), RETRY_MS)];
  };
  const ended = (more: Partial<Parameters<(typeof eventBuilders)['step.finished']>[0]>): Event =>
    eventBuilders['step.finished']({ ...plan(2), at: monday, outcome: crashed, ...more });
  // The start of an attempt that ended before it had a session.
  const unrun = eventBuilders['step.started']({ ...plan(2), at: monday });
  const ranOnApi = (resumes: { resumes?: string }): Event =>
    eventBuilders['step.started']({
      ...plan(2),
      at: monday,
      session: { id: id(1), agent: 'api', worktree: worktree(1).path, ...resumes },
      worktree: worktree(1),
    });

  // The next try starts fresh at no cost, so ending the run of moves here would send it back.
  it('are still met past a resume another agent lost', () => {
    const lost = ended({ outcome: { ...crashed, lostSession: true } });
    assert.deepEqual(metPast([ranOnApi({ resumes: id(1) }), lost]), ['sub']);
  });

  it('are still met past a try that could not reach GitHub', () => {
    assert.deepEqual(metPast([unrun, ended({ outcome: unreachableOutcome() })]), ['sub']);
  });

  it('are forgotten past an attempt no agent could serve', () => {
    assert.deepEqual(metPast([unrun, ended({ unserved: true })]), []);
  });

  it('are forgotten past an attempt that ran and failed', () => {
    assert.deepEqual(metPast([ranOnApi({}), ended({})]), []);
  });
});

describe('a session an agent could not resume', () => {
  it('is judged by the latest agent that ran it', () => {
    const on = (n: number, agent: string): Event[] => [
      scheduled(n, n > 1),
      eventBuilders['step.started']({
        ...plan(n),
        session: {
          id: id(1),
          agent,
          worktree: worktree(1).path,
          ...(n === 1 ? {} : { resumes: id(1) }),
        },
        worktree: worktree(1),
      }),
      // Each run reports its program, so each is known to have held the session.
      eventBuilders['step.finished']({
        ...plan(n),
        outcome: { ...crashed, lostSession: true },
        program: claude,
      }),
    ];
    const step = batchOf([...on(1, 'sub'), ...on(2, 'api'), ...on(3, 'api')]).steps.get('plan');
    const onAnother = (n: number): boolean => {
      const attempt = step?.attempts.get(n);
      assert.ok(step && attempt?.phase === 'finished');
      return unresumedOnAnotherAgent(step, attempt);
    };

    assert.deepEqual([onAnother(2), onAnother(3)], [true, false]);
  });

  // An agent may report its program and still have lost the session.
  it('is not resumed again, though its run reported its program', () => {
    const next = (outcome: typeof crashed) =>
      resumeOf(batchOf([...fresh(1, outcome), scheduled(2)]), plan(2));

    assert.equal(next(crashed)?.kind, 'resume');
    assert.deepEqual(next({ ...crashed, lostSession: true }), {
      kind: 'fresh',
      why: 'plan#1 could not resume its session',
    });
  });
});

describe('a resumed session whose agent is another than before', () => {
  const f = serveFixture();

  it('gets no leave to switch the account when no chain holds the earlier agent', async () => {
    const other = { ...PROJECT_SUB, backup: 'claude_spare' };
    const files = brewery({
      recipes: [
        recipeFile(
          'stout',
          [
            brewerStep('brew', 'cellarman', { model: 'light', effort: 'small' }),
            { action: 'openPullRequest' },
          ],
          { testFirst: false },
        ),
      ],
      brewers: [
        {
          path: 'brewers/cellarman.md',
          text: brewer.replace('"maxAttempts": 1', '"maxAttempts": 2, "retryMode": "resume"'),
        },
      ],
    });
    const before = projectSetup(f.dir.path, { files });
    const after = projectSetup(f.dir.path, {
      files,
      models: agentsFile({ claude_new: other, claude_spare: PROJECT_SUB }),
      fields: { agent: 'claude_new' },
    });
    const cellar = projectCellar(f, {
      setup: before,
      project: projectGit({ [WEB_CLONE]: { [FIRST]: folder() } }),
    });
    const exec: ExecProcess = async (_file, args) =>
      args[0] === 'auth' ? AUTH.loggedIn : answered(0, '2.1.350 (Claude Code)\n');
    const lane = () => fold(cellar.events()).batches.get('12-1')?.lane.kind;
    cellar.order('12-1', { issue: 12 });
    await cellar.serve({
      overrides: { exec },
      play: ({ plan }): AttemptEnd => ({
        ending: {
          kind: 'blocked',
          blockerKind: 'environment',
          summary: 'out of tokens',
          outOfTokens: { kind: 'spend', limit: 'monthly spend limit' },
        },
        session: {
          sessionId: plan.call.session.id,
          model: plan.call.model,
          claudeVersion: '2.1.350',
        },
      }),
      until: () => lane() === 'stuck',
    });
    const retry = cellar
      .log()
      .issue({ kind: 'retry', batchId: '12-1', by: 'ann', via: 'terminal' }, cellar.now());
    assert.equal(retry.kind, 'accepted', JSON.stringify(retry));

    await cellar.serve({ setup: after, overrides: { exec }, until: () => lane() === 'on_tap' });

    const { args } = claudeAgent.runTask(cellar.session('12-1', 'brew', 2).plan);
    assert.ok(args.includes('--resume'), args.join(' '));
    assert.ok(!args.includes('--allow-account-switch'), args.join(' '));
  });
});

describe('a session that moves to a backup, by the claude that resumes it', () => {
  const f = serveFixture();

  /** claude_sub with claude_too behind it, which brings its own login. */
  const backed = (files?: ReturnType<typeof brewery>) => {
    const setup = projectSetup(f.dir.path, {
      ...(files === undefined ? {} : { files }),
      models: agentsFile({
        claude_sub: { ...PROJECT_SUB, backup: 'claude_too' },
        claude_too: { ...PROJECT_SUB, settings: { apiKeyHelper: '/home/ann/bin/key-helper' } },
      }),
    });
    return projectCellar(f, {
      setup,
      project: projectGit({ [WEB_CLONE]: { [FIRST]: folder() } }),
    });
  };
  const claudeOf =
    (version: string, login = AUTH.loggedIn): ExecProcess =>
    async (_file, args) =>
      args[0] === 'auth' ? login : answered(0, `${version} (Claude Code)\n`);

  // An older claude rejects the flag as unknown, and resumes another login's session without it.
  for (const [ran, resumes, leave] of [
    ['2.1.341', '2.1.340', false],
    ['2.1.340', '2.1.341', true],
  ] as const) {
    it(`${leave ? 'gets' : 'gets no'} leave to switch the account on claude ${resumes}`, async () => {
      const cellar = backed();
      const exec = claudeOf(resumes);
      cellar.order('12-1', { issue: 12 });

      await cellar.serve({
        overrides: { exec },
        play: (session) => {
          const { call } = session.plan;
          return session.ref.attempt === 1
            ? {
                ending: {
                  kind: 'blocked',
                  blockerKind: 'environment',
                  summary: 'out of tokens',
                  outOfTokens: { kind: 'credit' },
                },
                session: { sessionId: call.session.id, model: call.model, claudeVersion: ran },
              }
            : succeeded(session);
        },
        until: () => cellar.sessionsOf('12-1').length >= 2,
      });

      const { args } = claudeAgent.runTask(cellar.session('12-1', 'brew', 2).plan);
      assert.ok(args.includes('--resume'), args.join(' '));
      assert.equal(args.includes('--allow-account-switch'), leave, args.join(' '));
    });
  }

  it('gets leave to switch the account after a run that a restart cut off', async () => {
    const cellar = backed(
      brewery({
        brewers: [
          {
            path: 'brewers/cellarman.md',
            text: brewer.replace('"maxAttempts": 1', '"maxAttempts": 2'),
          },
        ],
      }),
    );
    cellar.order('12-1', { issue: 12 });

    // The first serve stops while the run goes on, so no report of it is ever recorded.
    await cellar.serve({
      overrides: { exec: claudeOf('2.1.350') },
      play: () => new Promise<AttemptEnd>(() => {}),
      until: () => cellar.sessionsOf('12-1').length === 1,
    });
    cellar.advance(60 * 60_000);
    await cellar.serve({
      overrides: { exec: claudeOf('2.1.350', AUTH.loggedOut) },
      until: () => cellar.sessionsOf('12-1').length === 2,
    });

    const { args } = claudeAgent.runTask(cellar.session('12-1', 'brew', 2).plan);
    assert.ok(args.includes('--resume'), args.join(' '));
    assert.ok(args.includes('--allow-account-switch'), args.join(' '));
  });

  const startedOn = (cellar: ReturnType<typeof backed>): string[] =>
    cellar
      .events()
      .flatMap((event) =>
        event.type === 'step.started' && event.session !== undefined ? [event.session.agent] : [],
      );
  /** The end of a run that met `limit` on the claude that answers 2.1.350. */
  const limited = (
    { plan: { call } }: Parameters<typeof succeeded>[0] & { plan: AttemptPlan },
    outOfTokens: OutOfTokens,
  ): AttemptEnd => ({
    ending: { kind: 'blocked', blockerKind: 'environment', summary: 'limit', outOfTokens },
    session: { sessionId: call.session.id, model: call.model, claudeVersion: '2.1.350' },
  });

  it('gets leave to switch the account past a start on the backup that reached no GitHub', async () => {
    const cellar = backed();
    cellar.order('12-1', { issue: 12 });

    await cellar.serve({
      overrides: { exec: claudeOf('2.1.350') },
      play: (session) => {
        if (session.ref.attempt === 1) return limited(session, { kind: 'credit' });
        return session.ref.attempt === 2 ? { ending: unreachableOutcome() } : succeeded(session);
      },
      until: () => cellar.sessionsOf('12-1').length >= 3,
    });

    assert.deepEqual(startedOn(cellar), ['claude_sub', 'claude_too', 'claude_too']);
    const { args } = claudeAgent.runTask(cellar.session('12-1', 'brew', 3).plan);
    assert.ok(args.includes('--resume'), args.join(' '));
    assert.ok(args.includes('--allow-account-switch'), args.join(' '));
  });

  it('gets leave to switch the account on the way back to the first agent', async () => {
    const cellar = backed();
    let login = AUTH.loggedOut;
    const exec: ExecProcess = (file, args, options) =>
      claudeOf('2.1.350', login)(file, args, options);
    cellar.order('12-1', { issue: 12 });

    await cellar.serve({
      overrides: { exec },
      play: (session) => {
        if (session.ref.attempt !== 1) return succeeded(session);
        login = AUTH.loggedIn;
        // Past the time an answer is kept.
        cellar.advance(ASK_KEPT_MS);
        return limited(session, { kind: 'credit' });
      },
      until: () => cellar.sessionsOf('12-1').length >= 2,
    });

    assert.deepEqual(startedOn(cellar), ['claude_too', 'claude_sub']);
    const { args } = claudeAgent.runTask(cellar.session('12-1', 'brew', 2).plan);
    assert.ok(args.includes('--resume'), args.join(' '));
    assert.ok(args.includes('--allow-account-switch'), args.join(' '));
  });

  it('asks about an agent through the runner meant for asking, not that of the checks', async () => {
    const cellar = backed();
    cellar.order('12-1', { issue: 12 });

    await cellar.serve({
      overrides: { asks: claudeOf('2.1.350', AUTH.loggedOut), exec: claudeOf('2.1.350') },
      until: () => cellar.sessionsOf('12-1').length >= 1,
    });

    assert.deepEqual(startedOn(cellar), ['claude_too']);
  });

  // The limit names Opus and the step's model is none, so only this step's own move keeps it off.
  it('moves a step off an agent that refused it, though the limit named another model', async () => {
    const cellar = backed();
    cellar.order('12-1', { issue: 12 });

    await cellar.serve({
      overrides: { exec: claudeOf('2.1.350') },
      play: (session) =>
        session.ref.attempt === 1
          ? limited(session, {
              kind: 'window',
              limit: 'weekly',
              resets: 'Mon 12:00am',
              models: 'opus',
            })
          : succeeded(session),
      until: () => cellar.sessionsOf('12-1').length >= 2,
    });

    assert.deepEqual(startedOn(cellar), ['claude_sub', 'claude_too']);
  });
});

describe('foedrum resume of an attempt that ran on a backup', () => {
  const S1 = '0f8fad5b-d9cb-469f-a165-70867728950e';
  const apiHelper = '/home/ann/bin/api-key-helper';

  it('opens it with the settings of the backup, whose login holds the session', async () => {
    const block = (name: string, more: Record<string, unknown>) => ({
      models: { light: `${name}-light` },
      efforts: CLAUDE_EFFORTS,
      ...more,
    });
    const inputs = serveInputs();
    const result = serveSetup({
      ...inputs,
      files: {
        ...inputs.files,
        models: agentsFile({
          claude_sub: block('sub', { backup: 'claude_api' }),
          claude_api: block('api', { settings: { apiKeyHelper: apiHelper } }),
        }),
        brewery: {
          ...inputs.files.brewery,
          recipes: [
            recipeFile(
              'pint',
              [
                brewerStep('plan', 'cellarman', { model: 'light', effort: 'small' }),
                { action: 'openPullRequest' },
              ],
              { testFirst: false },
            ),
          ],
        },
      },
    });
    assert.ok(result.kind === 'ready', result.kind === 'refused' ? result.problems.join('\n') : '');
    const workRoot = join(sep, 'work-root');
    const repository = {
      repo: 'acme/api',
      source: 'local',
      base: 'origin/main',
      clone: join(sep, 'clones', 'api'),
      tools: [],
    } as unknown as ServeRepository;
    // Without the repositories' own files, which no git is here to read.
    const { recipes: _recipes, projects: _projects, ...real } = result.setup;
    const setup = { ...real, workRoot, repositories: [repository] };
    const path = join(workRoot, 'attempts', '31-1', 'plan', '1');
    const store = openSqliteEventStore(':memory:');
    const log = createCommandLog({
      store,
      recipes: fakeRecipes({ pint: fakeRecipe({ steps: ['plan'], maxAttempts: 1 }) }),
    });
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
          session: { id: S1, agent: 'claude_api', asked: 'claude_sub', worktree: path },
          worktree: {
            repo: 'acme/api',
            path,
            branch: 'foedrum/31-1/plan/1',
            commit: '8'.repeat(40),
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
    const { shell, written } = fakeResumeShell(store, setup, async (of, commit) => ({
      path,
      branch: `foedrum/${of.batchId}/plan/1`,
      commit,
    }));

    const resumed = await runResume({ batch: '31-1' }, shell);
    store.close();

    assert.equal(resumed.exitCode, 0, resumed.stderr);
    assert.equal(written[0]?.apiKeyHelper, apiHelper);
  });

  it('opens a prove attempt with the backup it ran on, not the agent of what it proves', async () => {
    const loaded = loadRecipes({
      recipes: [
        { path: 'recipes/first.jsonc', text: recipeText('first', [brewerStep('brew', 'planner')]) },
        {
          path: 'recipes/learn.jsonc',
          text: recipeText('learn', [
            brewerStep('crop', 'cropper', { chooses: 'proposals' }),
            { id: 'prove', prove: 'crop' },
          ]),
        },
      ],
      brewers: [
        { path: 'brewers/planner.md', text: brewerText('planner') },
        {
          path: 'brewers/cropper.md',
          text: brewerText('cropper', { output: { doc: 'crop.md', schema: 'learningList' } }),
        },
      ],
    });
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    const { brewers } = loaded;
    const backup = {
      ...claudeModels({ standard: 'claude-sonnet-5-5' }),
      settings: { apiKeyHelper: apiHelper },
    };
    const workRoot = join(sep, 'work-root');
    const repository = { repo: 'acme/api', source: 'local', tools: [] };
    const setup: ResumeSetup = {
      workRoot,
      repositories: [repository as unknown as ServeRepository],
      models: claudeModels({ standard: 'claude-sonnet-5-5' }),
      agents: { claude_api: backup },
      brewers,
      claude: join(sep, 'bin', 'claude'),
      sandbox: true,
      brewerEnv: { base: {}, forced: {} },
    };
    const worktreeOf = (batchId: string, stepId: string) => ({
      repo: 'acme/api',
      path: join(workRoot, 'attempts', batchId, stepId, '1'),
      branch: `foedrum/${batchId}/${stepId}/1`,
      commit: 'a'.repeat(40),
    });
    const source = { batchId: '12-1', stepId: 'brew', attempt: 1 };
    const proof = { batchId: '13-1', stepId: 'prove', attempt: 1 };
    const path = worktreeOf('13-1', 'prove').path;
    const store = openSqliteEventStore(':memory:');
    store.withTransaction((tx) => {
      for (const event of [
        eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 } }),
        recipeChosenBy.label({ batchId: '12-1', recipe: 'first', reason: 'label' }),
        eventBuilders['step.scheduled'](source),
        eventBuilders['step.started'](source),
        eventBuilders['step.finished'](source),
        eventBuilders['batch.ordered']({ batchId: '13-1', order: { issue: 13 } }),
        recipeChosenBy.label({ batchId: '13-1', recipe: 'learn', reason: 'label' }),
        eventBuilders['step.scheduled'](proof),
        proofChosenEvent({ ...proof, source: { batch: '12-1', step: 'brew', attempt: 1 } }),
        eventBuilders['step.started']({
          ...proof,
          session: { id: S1, agent: 'claude_api', asked: 'claude_sub', worktree: path },
          worktree: worktreeOf('13-1', 'prove'),
        }),
        eventBuilders['step.finished'](proof),
        eventBuilders['batch.cancelled']({ batchId: '13-1' }),
      ]) {
        tx.append(event);
      }
    });
    const { shell, written } = fakeResumeShell(store, setup, async (of, commit) => ({
      ...worktreeOf(of.batchId, of.stepId),
      commit,
    }));

    const resumed = await runResume({ batch: '13-1', step: 'prove#1' }, shell);
    store.close();

    assert.equal(resumed.exitCode, 0, resumed.stderr);
    assert.equal(written[0]?.apiKeyHelper, apiHelper);
  });
});
