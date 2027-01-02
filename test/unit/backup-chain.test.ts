// An agent's `backup` in models.jsonc: each attempt starts on the first agent of that chain that
// can serve, goes back by itself, and a move to a backup costs no try. serve runs over an injected
// clock, a fake claude that answers its version and login, and fake sessions. No process starts.

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { describe, it } from 'node:test';
import type { AttemptPlan } from '../../src/brewers/agent.ts';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import { type Opened, wireDriver } from '../../src/cli/driver-wiring.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import { type ServeShellOptions, serveShell } from '../../src/cli/serve-shell.ts';
import {
  type AttemptEnd,
  type AttemptFacts,
  settleAttempt,
} from '../../src/engine/brewer-runner.ts';
import { FOEDRUM_DEFAULTS } from '../../src/engine/brewery-files.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { fold } from '../../src/engine/fold.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { stateWorktreePath } from '../../src/workspace/attempt-worktrees.ts';
import type { Git } from '../../src/workspace/git.ts';
import { AUTH, agentBrewery, answered, machine, serveStart } from '../helpers/agent-checks.ts';
import { fakeGit, ok } from '../helpers/attempt-worktrees.ts';
import { recipeFile } from '../helpers/brewery-files.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { agentsFile, CLAUDE_EFFORTS } from '../helpers/models.ts';
import { INJECTION } from '../helpers/order-cleaning.ts';
import { projectGit } from '../helpers/project-git.ts';
import {
  BREWERY,
  brewery,
  FIRST,
  folder,
  PROJECT_SUB,
  projectCellar,
  projectSetup,
  type Session,
  succeeded,
  WEB_CLONE,
} from '../helpers/project-serve.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { verdictBrewery, webConfig } from '../helpers/review-verdict.ts';
import { brewer, local, serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { lensFile } from '../helpers/shelf.ts';

/** The remote of acme/web, whose base holds no `.foedrum/` files of its own. */
const emptyGit = () => projectGit({ [WEB_CLONE]: { [FIRST]: folder() } });

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** An agent with a login of its own, whose models carry its `prefix`. */
const keyed = (prefix: string, more: Record<string, unknown> = {}) => ({
  models: {
    light: `${prefix}-light`,
    standard: `${prefix}-standard`,
    strong: `${prefix}-strong`,
  },
  efforts: PROJECT_SUB.efforts,
  settings: { apiKeyHelper: `/home/ann/bin/${prefix}-key-helper` },
  ...more,
});
/** claude_sub, on claude's own login, with claude_api behind it. */
const PAIR = { claude_sub: { ...PROJECT_SUB, backup: 'claude_api' }, claude_api: keyed('api') };
const TRIO = {
  claude_sub: PAIR.claude_sub,
  claude_api: keyed('api', { backup: 'claude_spare' }),
  claude_spare: keyed('spare'),
};

type StepSpec = [id: string, fields?: { model?: 'strong'; agent?: string }];
const stoutOf = (steps: readonly StepSpec[]) =>
  recipeFile(
    'stout',
    [
      ...steps.map(([id, fields]) =>
        brewerStep(id, 'cellarman', { model: 'light', effort: 'small', ...fields }),
      ),
      { action: 'openPullRequest' },
    ],
    { testFirst: false },
  );

/** A claude that answers its version and its own login, as `loggedIn` says at each ask. */
const fakeClaude = () => {
  const asks: string[] = [];
  const state = { loggedIn: true };
  const exec: ExecProcess = async (file, args) => {
    if (basename(file) !== 'claude') throw new Error(`no ${basename(file)} runs here`);
    asks.push(args.join(' '));
    if (args[0] !== 'auth') return answered(0, '2.1.350 (Claude Code)\n');
    return state.loggedIn ? AUTH.loggedIn : AUTH.loggedOut;
  };
  return { asks, state, exec };
};

const usage = { inputTokens: 9, outputTokens: 7, cacheReadTokens: 0, cacheWriteTokens: 0 };
const report = ({ plan }: Session) => ({
  sessionId: plan.call.session.id,
  model: plan.call.model,
  claudeVersion: '2.1.350',
});
const replied = (session: Session): AttemptEnd => ({
  ...succeeded(session),
  usage,
  session: report(session),
});
/**
 * The end the runner would record of a run that showed `facts`. A key is refused before claude
 * opens the session, so that run reports none, unless it `opened` one first.
 */
const stopped = (
  session: Session,
  facts: Partial<AttemptFacts>,
  opened = facts.refusedKey !== true,
): AttemptEnd => ({
  ending: settleAttempt(
    {
      exit: { kind: 'unstartable', reason: 'claude ended' },
      outDoc: undefined,
      denials: 0,
      deniedTools: [],
      turns: 0,
      ...facts,
    },
    session.limits,
  ),
  ...(opened ? { session: report(session) } : {}),
});

/** `at` as claude writes a reset, in this machine's time zone. */
const clockText = (at: Date): string =>
  `${at.getHours() % 12 || 12}:${String(at.getMinutes()).padStart(2, '0')}${at.getHours() < 12 ? 'am' : 'pm'}`;
const resetsIn = (ms: number) => clockText(new Date(t0.getTime() + ms));
/** The same with the time zone it is in, and with the date before it when `dated`. */
const zonedResetIn = (ms: number, timeZone: string, dated = false) => {
  const at = new Date(t0.getTime() + ms);
  const shown = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat('en-US', { timeZone, ...options }).format(at);
  const date = dated ? `${shown({ month: 'short', day: 'numeric' })}, ` : '';
  const time = shown({ hour: 'numeric', minute: '2-digit', hour12: true });
  return `${date}${time.replace(/\s/, '').toLowerCase()} (${timeZone})`;
};
const windowLimit = (resets: string, models?: string) =>
  ({
    kind: 'window',
    limit: 'weekly',
    resets,
    ...(models === undefined ? {} : { models }),
  }) as const;
const spendLimit = { kind: 'spend', limit: 'monthly spend limit' } as const;

describe('a step and its agent’s backup chain', () => {
  const f = serveFixture();

  const cellarWith = (
    models: Parameters<typeof agentsFile>[0] = PAIR,
    steps: readonly StepSpec[] = [['brew']],
    brewers: { path: string; text: string }[] = [],
  ) => {
    const claude = fakeClaude();
    const setup = projectSetup(f.dir.path, {
      models: agentsFile(models),
      files: brewery({ recipes: [stoutOf(steps)], brewers }),
    });
    const cellar = projectCellar(f, { setup, project: emptyGit() });

    const started = (batchId: string) =>
      cellar
        .events()
        .flatMap((event) =>
          event.type === 'step.started' && event.batchId === batchId && event.session !== undefined
            ? [{ ...event.session, stepId: event.stepId, attempt: event.attempt }]
            : [],
        );
    const agents = (batchId: string) => started(batchId).map(({ agent }) => agent);
    const agentOf = ({ ref }: Session): string =>
      started(ref.batchId).find((s) => s.stepId === ref.stepId && s.attempt === ref.attempt)
        ?.agent ?? '';
    const lane = (batchId: string) => fold(cellar.events()).batches.get(batchId)?.lane;

    /** serve until `batchId` is on tap or stuck, each session ending as `play` says or replying. */
    const run = async (
      batchId: string,
      play: (session: Session, agent: string) => AttemptEnd | undefined = () => undefined,
    ) => {
      await cellar.serve({
        overrides: { exec: claude.exec },
        play: (session) => play(session, agentOf(session)) ?? replied(session),
        until: () => ['on_tap', 'stuck'].includes(lane(batchId)?.kind ?? ''),
      });
    };
    /** Orders issue `issue` and runs it. */
    const brew = async (issue: 12 | 13 | 14, play?: Parameters<typeof run>[1]) => {
      cellar.order(`${issue}-1`, { issue });
      await run(`${issue}-1`, play);
    };
    const onTap = (batchId: string) => assert.equal(lane(batchId)?.kind, 'on_tap', cellar.story());

    return { cellar, claude, started, agents, lane, run, brew, onTap };
  };

  it('a step runs on the backup while its agent is out', async () => {
    const c = cellarWith();
    c.claude.state.loggedIn = false;

    await c.brew(12);

    assert.deepStrictEqual(c.agents('12-1'), ['claude_api']);
    const { plan } = c.cellar.session('12-1', 'brew');
    assert.equal(plan.call.model, 'api-light');
    assert.deepStrictEqual(plan.permissions.agentSettings, {
      apiKeyHelper: '/home/ann/bin/api-key-helper',
    });
    c.onTap('12-1');
  });

  it('the next step is back on the first agent once it can serve', async () => {
    const c = cellarWith(PAIR, [['brew'], ['polish']]);
    c.claude.state.loggedIn = false;

    await c.brew(12, ({ ref }) => {
      if (ref.stepId === 'brew') {
        c.claude.state.loggedIn = true;
        // Past the time an answer is kept.
        c.cellar.advance(6 * MINUTE);
      }
      return undefined;
    });

    assert.deepStrictEqual(c.agents('12-1'), ['claude_api', 'claude_sub']);
  });

  it('a step that names no agent stays on the default while another agent is out', async () => {
    const models = {
      claude_sub: PROJECT_SUB,
      claude_api: TRIO.claude_api,
      claude_spare: TRIO.claude_spare,
    };
    const c = cellarWith(models, [['brew', { agent: 'claude_api' }], ['polish']]);

    await c.brew(12, (session, agent) =>
      agent === 'claude_api' ? stopped(session, { refusedKey: true }) : undefined,
    );

    assert.deepStrictEqual(c.agents('12-1'), ['claude_api', 'claude_spare', 'claude_sub']);
  });

  it('the step that met the limit goes on on the backup and costs no try', async () => {
    const c = cellarWith();

    // The cellarman has one attempt, so a second one runs only when the first cost no try.
    await c.brew(12, (session, agent) =>
      agent === 'claude_sub'
        ? stopped(session, { outOfTokens: windowLimit(resetsIn(2 * HOUR)) })
        : undefined,
    );

    assert.deepStrictEqual(c.agents('12-1'), ['claude_sub', 'claude_api']);
    const [first, second] = c.started('12-1');
    assert.equal(second?.id, first?.id);
    assert.equal(second?.resumes, first?.id);
    const { args } = claudeAgent.runTask(c.cellar.session('12-1', 'brew', 2).plan);
    assert.ok(args.includes('--resume'), args.join(' '));
    assert.ok(args.includes('--allow-account-switch'), args.join(' '));
    // The out doc the attempt that met the limit left goes on with the session.
    const { settingsFile } = c.cellar.session('12-1', 'brew', 1).plan;
    assert.equal(
      c.cellar.session('12-1', 'brew', 2).plan.outDocFrom,
      join(dirname(settingsFile), '1.out.md'),
    );
    c.onTap('12-1');
  });

  it('goes on with the session of the first agent past a backup whose key was refused at its start', async () => {
    const c = cellarWith(TRIO);

    await c.brew(12, (session, agent) => {
      if (agent === 'claude_sub') {
        return stopped(session, { outOfTokens: windowLimit(resetsIn(2 * HOUR)) });
      }
      return agent === 'claude_api' ? stopped(session, { refusedKey: true }) : undefined;
    });

    assert.deepStrictEqual(c.agents('12-1'), ['claude_sub', 'claude_api', 'claude_spare']);
    const [first, , third] = c.started('12-1');
    assert.equal(third?.id, first?.id);
    assert.equal(third?.resumes, first?.id);
    const { args } = claudeAgent.runTask(c.cellar.session('12-1', 'brew', 3).plan);
    assert.ok(args.includes('--allow-account-switch'), args.join(' '));
    c.onTap('12-1');
  });

  it('starts a new session on the backup when the first agent never opened one', async () => {
    const c = cellarWith();

    await c.brew(12, (session, agent) =>
      agent === 'claude_sub' ? stopped(session, { refusedKey: true }) : undefined,
    );

    const [first, second] = c.started('12-1');
    assert.equal(second?.resumes, undefined);
    assert.notEqual(second?.id, first?.id);
    c.onTap('12-1');
  });

  it('a chain of three uses the first that can serve', async () => {
    const c = cellarWith(TRIO);
    c.claude.state.loggedIn = false;

    await c.brew(12, (session, agent) =>
      agent === 'claude_api' ? stopped(session, { refusedKey: true }) : undefined,
    );
    await c.brew(13);

    assert.deepStrictEqual(c.agents('12-1'), ['claude_api', 'claude_spare']);
    assert.deepStrictEqual(c.agents('13-1'), ['claude_spare']);
  });

  it('when no agent can serve the order stops and names each reason', async () => {
    const c = cellarWith();
    const resets = resetsIn(2 * HOUR);

    await c.brew(12, (session, agent) =>
      stopped(
        session,
        agent === 'claude_sub' ? { outOfTokens: windowLimit(resets) } : { refusedKey: true },
      ),
    );

    // The second order finds both agents held and has no attempt of its own to quote.
    await c.brew(13);

    assert.deepStrictEqual(c.agents('12-1'), ['claude_sub', 'claude_api']);
    assert.deepStrictEqual(c.agents('13-1'), []);
    for (const issue of [12, 13]) {
      const lane = c.lane(`${issue}-1`);
      assert.equal(lane?.kind, 'stuck', c.cellar.story());
      const said = [
        JSON.stringify(lane).replaceAll('\\n', '\n'),
        ...(f.api.comments.get(`${BREWERY}#${issue}`) ?? []).map(({ body }) =>
          body.replace(/[`*\\]/g, ''),
        ),
      ].join('\n');
      assert.match(said, new RegExp(`claude_sub[^\\n]*${resets}`));
      assert.match(said, /claude_api[^\n]*key[^\n]*refused/);
    }
    // The agents are why nothing runs, so serve's output never blames the network for it.
    const printed = f.lines.join('\n');
    assert.match(printed, /the agent claude_sub cannot serve: /);
    assert.doesNotMatch(printed, /GitHub cannot be reached/);
  });

  it('a refused key moves on to the backup, and serve says the key was refused', async () => {
    const c = cellarWith();

    await c.brew(12, (session, agent) =>
      agent === 'claude_sub' ? stopped(session, { refusedKey: true }) : undefined,
    );

    assert.deepStrictEqual(c.agents('12-1'), ['claude_sub', 'claude_api']);
    const said = f.lines.filter((line) => line.includes('claude_sub') && /refused/.test(line));
    assert.match(said.join('\n'), /key/, f.lines.join('\n'));
    c.onTap('12-1');
  });

  it('tries a refused key again with a real step after 15 minutes, and stays once it is mended', async () => {
    const c = cellarWith(PAIR, [['brew'], ['polish']]);
    let mended = false;
    const play = (session: Session, agent: string) =>
      agent === 'claude_sub' && !mended ? stopped(session, { refusedKey: true }) : undefined;

    await c.brew(12, play);
    mended = true;
    c.cellar.advance(12 * MINUTE);
    await c.brew(13, play);
    c.cellar.advance(5 * MINUTE);
    await c.brew(14, play);

    assert.deepStrictEqual(c.agents('13-1'), ['claude_api', 'claude_api']);
    assert.deepStrictEqual(c.agents('14-1'), ['claude_sub', 'claude_sub']);
  });

  it('moves to the backup at no try when the key is still refused, and waits 15 minutes again', async () => {
    const c = cellarWith();
    const play = (session: Session, agent: string) =>
      agent === 'claude_sub' ? stopped(session, { refusedKey: true }) : undefined;

    await c.brew(12, play);
    c.cellar.advance(16 * MINUTE);
    await c.brew(13, play);
    c.cellar.advance(12 * MINUTE);
    await c.brew(14, play);

    assert.deepStrictEqual(c.agents('13-1'), ['claude_sub', 'claude_api']);
    c.onTap('13-1');
    assert.deepStrictEqual(c.agents('14-1'), ['claude_api']);
  });

  it('tries an agent with a refused key again at once on foedrum retry', async () => {
    // Two tries: a second one is left after the retry only when the unserved attempt cost none.
    const twoTries = brewer.replace('"maxAttempts": 1', '"maxAttempts": 2');
    const c = cellarWith(PAIR, [['brew']], [{ path: 'brewers/cellarman.md', text: twoTries }]);
    await c.brew(12, (session, agent) =>
      stopped(session, { refusedKey: true }, agent === 'claude_sub'),
    );
    assert.equal(c.lane('12-1')?.kind, 'stuck', c.cellar.story());

    const decision = c.cellar
      .log()
      .issue({ kind: 'retry', batchId: '12-1', by: 'ann', via: 'terminal' }, c.cellar.now());
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    // Attempt 3 is the one no agent could serve, so the retry's is attempt 4.
    await c.run('12-1', (session) =>
      session.ref.attempt === 4
        ? {
            ending: { kind: 'failed', retryable: true, reason: 'it fell over' },
            session: report(session),
          }
        : undefined,
    );

    assert.deepStrictEqual(c.agents('12-1'), [
      'claude_sub',
      'claude_api',
      'claude_sub',
      'claude_sub',
    ]);
    const [first, , retried] = c.started('12-1');
    assert.equal(retried?.id, first?.id);
    assert.equal(retried?.resumes, first?.id);
    c.onTap('12-1');
  });

  it('an Opus limit moves only the steps whose model is an Opus one', async () => {
    const c = cellarWith(PAIR, [
      ['brew', { model: 'strong' }],
      ['polish'],
      ['finish', { model: 'strong' }],
    ]);

    await c.brew(12, (session, agent) =>
      agent === 'claude_sub' && session.ref.stepId === 'brew'
        ? stopped(session, { outOfTokens: windowLimit('Mon 12:00am', 'opus') })
        : undefined,
    );

    assert.deepStrictEqual(
      c.started('12-1').map(({ stepId, agent }) => `${stepId} ${agent}`),
      ['brew claude_sub', 'brew claude_api', 'polish claude_sub', 'finish claude_api'],
    );
  });

  for (const [form, resets] of [
    ['a time', resetsIn(2 * HOUR)],
    ['a time and its zone', zonedResetIn(2 * HOUR, 'Europe/Brussels')],
    ['a date, a time and its zone', zonedResetIn(2 * HOUR, 'UTC', true)],
  ] as const) {
    it(`holds a limit until its reset, given as ${form}`, async () => {
      const c = cellarWith();
      let limited = true;
      const play = (session: Session, agent: string) =>
        agent === 'claude_sub' && limited
          ? stopped(session, { outOfTokens: windowLimit(resets) })
          : undefined;

      await c.brew(12, play);
      limited = false;
      c.cellar.advance(HOUR);
      await c.brew(13, play);
      c.cellar.advance(2 * HOUR);
      await c.brew(14, play);

      assert.deepStrictEqual(c.agents('13-1'), ['claude_api'], resets);
      assert.deepStrictEqual(c.agents('14-1'), ['claude_sub'], resets);
    });
  }

  for (const [what, outOfTokens] of [
    ['a spend limit', spendLimit],
    ['a window whose reset cannot be read', windowLimit('when the moon is full')],
  ] as const) {
    it(`tries an agent again with a real step 15 minutes after ${what}`, async () => {
      const c = cellarWith();
      let limited = true;
      const play = (session: Session, agent: string) =>
        agent === 'claude_sub' && limited ? stopped(session, { outOfTokens }) : undefined;

      await c.brew(12, play);
      limited = false;
      c.cellar.advance(12 * MINUTE);
      await c.brew(13, play);
      c.cellar.advance(5 * MINUTE);
      await c.brew(14, play);

      assert.deepStrictEqual(c.agents('13-1'), ['claude_api']);
      assert.deepStrictEqual(c.agents('14-1'), ['claude_sub']);
    });
  }

  it('asks the version and login once for several starts in a short time, and no model', async () => {
    const c = cellarWith(PAIR, [['brew'], ['polish'], ['finish']]);

    await c.brew(12);

    assert.deepStrictEqual(c.agents('12-1'), ['claude_sub', 'claude_sub', 'claude_sub']);
    assert.deepStrictEqual([...c.claude.asks].sort(), ['--version', 'auth status']);
  });

  it('records on step.started the agent an attempt ran on and the one it asked for', async () => {
    const c = cellarWith();
    c.claude.state.loggedIn = false;

    await c.brew(12);

    const [session] = c.started('12-1');
    assert.equal(session?.agent, 'claude_api');
    assert.equal((session as { asked?: string } | undefined)?.asked, 'claude_sub');
  });

  it('starts a new session on a backup that cannot resume the old one, at no try', async () => {
    const c = cellarWith();

    await c.brew(12, (session, agent) => {
      if (agent === 'claude_sub') {
        return stopped(session, { outOfTokens: windowLimit(resetsIn(2 * HOUR)) });
      }
      return session.ref.attempt === 2
        ? stopped(session, { unresumed: 'No conversation found' })
        : undefined;
    });

    assert.deepStrictEqual(c.agents('12-1'), ['claude_sub', 'claude_api', 'claude_api']);
    const [first, second, third] = c.started('12-1');
    assert.equal(second?.resumes, first?.id);
    assert.equal(third?.resumes, undefined);
    assert.notEqual(third?.id, first?.id);
    c.onTap('12-1');
  });

  it('the sanitizer runs on the default’s backup while the default is out', async () => {
    const claude = fakeClaude();
    claude.state.loggedIn = false;
    const setup = projectSetup(f.dir.path, {
      models: agentsFile(PAIR),
      files: brewery({
        recipes: [
          recipeFile(
            'stout',
            [
              brewerStep('brew', 'cellarman', { model: 'light', effort: 'small' }),
              brewerStep('taste', 'taster', {
                model: 'light',
                effort: 'small',
                lens: 'diff/malt',
                onFindings: { goto: 'brew', maxRounds: 1 },
              }),
              { action: 'openPullRequest' },
            ],
            { testFirst: false },
          ),
        ],
        lenses: [lensFile('diff/malt', 'Mind the malt.\n')],
      }),
    });
    const cellar = projectCellar(f, { setup, project: emptyGit() });
    cellar.order('12-1', { issue: 12 });

    await cellar.serve({
      overrides: { exec: claude.exec },
      until: () => cellar.sessionsOf('12-1').length >= 2,
    });

    assert.deepStrictEqual(
      cellar.sessionsOf('12-1').map(({ ref, plan }) => `${ref.stepId} ${plan.call.model}`),
      ['brew api-light', 'taste api-light'],
    );

    const api = fakeGitHubApi({
      login: 'ann',
      issues: {
        'acme/brewery': [{ number: 12, labels: [], author: 'ann', title: 'T', body: 'B' }],
        'acme/web': [
          {
            number: 21,
            labels: [],
            author: 'alice',
            title: 'Dark theme',
            body: `Please add one.\n${INJECTION}`,
          },
        ],
      },
    });
    const log = createCommandLog({ store: f.store, recipes: setup.recipes });
    log.issue({ kind: 'order', batchId: 'web-21', order: { issue: 21, repo: 'acme/web' } }, t0);
    log.issue(
      { kind: 'route', batchId: 'web-21', recipe: 'stout', reason: 'label', source: 'label' },
      t0,
    );
    // The serve run above ended on its controller's signal, and let its lock go.
    f.controller = new AbortController();
    f.lock = fakeLock('cellar');
    const { sanitize: _, ...shell } = f.shell({ fetch: api.fetch, exec: claude.exec });
    const opened: Opened = { lock: f.lock };
    const wired = await wireDriver(setup, shell, opened, {
      takes: (batchId) => batchId === 'web-21',
      say: () => {},
      report: () => {},
    });
    await wired.driver.tick();

    const sanitizing = f.plans.find(({ cwd }) => cwd.includes('sanitizer'));
    assert.match(sanitizing?.call.model ?? '', /^api-/);
    assert.deepStrictEqual(sanitizing?.permissions.agentSettings, {
      apiKeyHelper: '/home/ann/bin/api-key-helper',
    });
  });

  it('gives a session resumed on its own agent no leave to switch the account', async () => {
    const claude = fakeClaude();
    const setup = projectSetup(f.dir.path, {
      models: agentsFile(PAIR),
      files: brewery({
        recipes: [stoutOf([['brew']])],
        brewers: [
          {
            path: 'brewers/cellarman.md',
            text: brewer.replace('"maxAttempts": 1', '"maxAttempts": 2, "retryMode": "resume"'),
          },
        ],
      }),
    });
    const cellar = projectCellar(f, { setup, project: emptyGit() });
    cellar.order('12-1', { issue: 12 });

    await cellar.serve({
      overrides: { exec: claude.exec },
      play: (session) =>
        session.ref.attempt === 1
          ? {
              ending: { kind: 'failed', retryable: true, reason: 'it fell over' },
              session: report(session),
            }
          : replied(session),
      until: () => cellar.sessionsOf('12-1').length >= 2,
    });

    const { args } = claudeAgent.runTask(cellar.session('12-1', 'brew', 2).plan);
    assert.ok(args.includes('--resume'), args.join(' '));
    assert.ok(!args.includes('--allow-account-switch'), args.join(' '));
  });
});

// A small fix and a review are sessions of their own, no recipe steps: serve runs them through the
// sessions serveShell builds.
describe('a session beside the recipe while the default agent is out', () => {
  const w = verdictBrewery();
  const API_SETTINGS = { apiKeyHelper: '/home/ann/bin/api-key-helper' };

  const out = () => {
    const claude = fakeClaude();
    claude.state.loggedIn = false;
    const inputs = serveInputs();
    const made = serveSetup({
      ...inputs,
      files: {
        ...inputs.files,
        config: webConfig(),
        local: local({ workRoot: w.f.dir.path }),
        models: agentsFile(PAIR),
        brewery: {
          ...inputs.files.brewery,
          brewers: [
            ...inputs.files.brewery.brewers,
            {
              path: 'brewers/finer-fine.md',
              text: readFileSync(join(FOEDRUM_DEFAULTS, 'brewers', 'finer-fine.md'), 'utf8'),
            },
          ],
        },
      },
    });
    assert.ok(made.kind === 'ready', made.kind === 'refused' ? made.problems.join('\n') : '');
    const workRoot = w.f.dir.path;
    w.f.setup = { ...made.setup, workRoot, stateWorktree: stateWorktreePath(workRoot) };
    /** Answers an ask of claude's version or login, and any other command with nothing. */
    const exec: ExecProcess = async (file, args, options) =>
      args[0] === 'auth' || args[0] === '--version'
        ? claude.exec('claude', args, options)
        : answered(0, '');
    return { exec };
  };

  /** serveShell over `git`, every process and brewer of it a fake. */
  const shellOf = (git: Git, more: Partial<ServeShellOptions>, exec: ExecProcess) =>
    serveShell(w.f.setup, {
      root: 'brewery',
      git,
      out: () => {},
      listen: () => {},
      checkout: () => undefined,
      gh: async () => answered(1, ''),
      checks: {
        exec,
        platform: 'linux',
        findBwrap: () => '/usr/bin/bwrap',
        realPath: (path: string) => path,
        gitDirOf: () => undefined,
        home: '/home/brewer',
      },
      ...more,
    });

  it('a small fix runs on the default’s backup while the default is out', async () => {
    const { exec } = out();
    const plans: AttemptPlan[] = [];
    const git: Git = async (cwd, args) => {
      if (args.includes('--show-object-format')) return ok(`${join(cwd, '.git')}\nsha1\n`);
      if (args.includes('--git-common-dir')) return ok(`${join(cwd, '.git')}\n`);
      if (args.includes('--show-toplevel')) return ok(`${cwd}\n`);
      if (args.includes('worktree') && args.includes('add')) {
        const path = args.find((arg) => isAbsolute(arg));
        if (path !== undefined) mkdirSync(path, { recursive: true });
      }
      return args.includes('rev-parse') ? ok(`${w.head()}\n`) : ok();
    };
    const { fixSession } = shellOf(
      git,
      {
        headless: () => (plan) => ({
          start: (attempt) => ({
            ended: plan(attempt).then((made) => {
              plans.push(made);
              return { ending: { kind: 'failed', retryable: false, reason: 'no fix' } };
            }),
            stop: () => {},
          }),
          progress: () => undefined,
        }),
      },
      exec,
    );
    assert.ok(fixSession, 'serveShell gives no fix session');
    await w.serve({ exec });
    const ordered = await w.cli(['fix', w.target(), 'finer-fine', 'one sentence in the help'], {
      brewers: () => ({
        brewers: [{ name: 'finer-fine', path: join(FOEDRUM_DEFAULTS, 'brewers', 'finer-fine.md') }],
        step: () => undefined,
      }),
    });
    assert.equal(ordered.exitCode, 0, ordered.stderr);

    let running: ReturnType<typeof fixSession> | undefined;
    await w.serve(
      {
        exec,
        fixSession: (request, signal) => {
          running = fixSession(request, signal);
          return running;
        },
      },
      {
        each: async () => {
          await running;
        },
      },
    );

    const [plan] = plans;
    assert.match(plan?.call.model ?? '', /^api-/, w.f.lines.join('\n'));
    assert.deepStrictEqual(plan?.permissions.agentSettings, API_SETTINGS);
  });

  it('a review runs on the default’s backup while the default is out', async () => {
    const { exec } = out();
    const runs: { model: string | undefined; apiKeyHelper: unknown }[] = [];
    const { git } = fakeGit((cwd, args) => {
      if (args.includes('--git-common-dir')) return ok(`${join(cwd, '.git')}\n`);
      if (args.includes('merge-base') || args.includes('rev-parse')) return ok(`${w.head()}\n`);
      return undefined;
    });
    const { reviewSession } = shellOf(
      git,
      {
        review: async (file, args, options) => {
          if (args[0] === 'auth' || args[0] === '--version') return exec(file, args, options);
          const settingsFile = args[args.indexOf('--settings') + 1] ?? '';
          const settings = JSON.parse(readFileSync(settingsFile, 'utf8')) as {
            apiKeyHelper?: string;
          };
          runs.push({
            model: args[args.indexOf('--model') + 1],
            apiKeyHelper: settings.apiKeyHelper,
          });
          return answered(1, '');
        },
      },
      exec,
    );
    assert.ok(reviewSession, 'serveShell gives no review session');
    await w.serve({ exec });
    await w.review();

    let running: ReturnType<typeof reviewSession> | undefined;
    await w.serve(
      {
        exec,
        reviewSession: (request, signal) => {
          running = reviewSession(request, signal);
          return running;
        },
      },
      {
        each: async () => {
          await running;
        },
      },
    );

    assert.deepStrictEqual(
      runs,
      [{ model: 'api-strong', apiKeyHelper: API_SETTINGS.apiKeyHelper }],
      w.f.lines.join('\n'),
    );
  });
});

/** What serve's setup says of a Brewery whose models.jsonc holds `agents`. */
const refusals = (agents: Parameters<typeof agentsFile>[0]): string[] => {
  const inputs = serveInputs();
  const result = serveSetup({ ...inputs, files: { ...inputs.files, models: agentsFile(agents) } });
  return result.kind === 'refused' ? result.problems : assert.fail('serve was not refused');
};
const LIGHT_ONLY = {
  models: { light: 'claude-haiku-5-5' },
  efforts: { small: 'low' },
};

describe('serve’s start over the backup chains', () => {
  it('a chain that comes back to itself refuses the start', () => {
    const problems = refusals({
      claude_sub: { ...LIGHT_ONLY, backup: 'claude_api' },
      claude_api: { ...LIGHT_ONLY, backup: 'claude_spare' },
      claude_spare: { ...LIGHT_ONLY, backup: 'claude_api' },
    });

    const said = problems.join('\n');
    assert.doesNotMatch(said, /unrecognized/i);
    assert.match(said, /claude_api/);
    assert.match(said, /claude_spare/);
  });

  it('a backup without a model for a level in use refuses the start', () => {
    const problems = refusals({
      claude_sub: { ...LIGHT_ONLY, backup: 'claude_api' },
      claude_api: { models: { strong: 'claude-opus-5-5' }, efforts: { small: 'low' } },
    });

    assert.match(problems.join('\n'), /"light".*"claude_api".*model/);
  });

  it('refuses a backup that models.jsonc does not define, naming the agent that names it', () => {
    const problems = refusals({ claude_sub: { ...LIGHT_ONLY, backup: 'nobody' } });

    assert.match(problems.join('\n'), /claude_sub.*"nobody".*not defined/);
  });
});

describe('serve’s start while the first agent is not logged in', () => {
  const spare = {
    models: {
      light: 'spare-light',
      standard: 'spare-standard',
      strong: 'spare-strong',
      extreme: 'spare-extreme',
    },
    efforts: CLAUDE_EFFORTS,
  };
  const startWith = async (backup: Record<string, unknown>) => {
    const dir = agentBrewery({
      models: { claude_sub: { backup: 'claude_spare' }, claude_spare: backup },
    });
    try {
      return await serveStart(dir.path, machine(AUTH.loggedOut).exec);
    } finally {
      dir.remove();
    }
  };

  it('starts when its backup can serve', async () => {
    const settings = { apiKeyHelper: '/home/ann/bin/spare-key-helper' };

    const { started, refusals } = await startWith({ ...spare, settings });

    assert.equal(started, true, refusals.join('\n'));
  });

  it('says at its start what is wrong with the agent its backup stands in for', async () => {
    const settings = { apiKeyHelper: '/home/ann/bin/spare-key-helper' };

    const { lines } = await startWith({ ...spare, settings });

    assert.match(
      lines.join('\n'),
      /the agent claude_sub cannot serve: claude is not logged in: run claude auth login/,
    );
  });

  it('is refused when none of the chain can serve', async () => {
    const { started, refusals } = await startWith(spare);

    assert.equal(started, false);
    assert.match(
      refusals.join('\n'),
      /claude_sub[\s\S]*not logged in|not logged in[\s\S]*claude_sub/,
    );
    assert.match(refusals.join('\n'), /claude_spare/);
  });
});
