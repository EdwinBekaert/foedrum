// The edges of what `status`, the overview and the Barkeeper's session say of the agents, and of the
// days `foedrum brewers` counts. A fake machine, fake claude and fake git: no process starts.

import assert from 'node:assert/strict';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { brewerReport } from '../../src/cli/brewer-report.ts';
import { fold } from '../../src/engine/fold.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { utcMinute } from '../../src/engine/wall-clock.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import {
  AUTH,
  agentBrewery,
  answered,
  type BreweryParts,
  commandOn,
  eventsOfRuns,
  keyedAgent,
  machine,
  OPUS_LIMIT,
  type Ran,
  wholeAgent,
} from '../helpers/agent-checks.ts';
import { append } from '../helpers/barkeeper.ts';
import { barkeeperSession, flagValue } from '../helpers/barkeeper-session.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { agentsFile } from '../helpers/models.ts';

const removals: { remove: () => void }[] = [];
after(() => {
  for (const each of removals) each.remove();
});

const now = () => new Date().toISOString();
const spend = { kind: 'spend', limit: 'monthly spend limit' } as const;

describe('what the commands say of the agents', () => {
  const breweryOf = (parts: BreweryParts = {}): string => {
    const dir = agentBrewery({ runs: [], ...parts });
    removals.push(dir);
    return dir.path;
  };
  const overviewOf = async (brewery: string, exec: ExecProcess = machine().exec) =>
    JSON.parse(await commandOn(brewery, ['barkeeper', '--json'], exec)) as {
      waits: { agent?: string; why?: string; fix?: string }[];
      agentsOut?: { said: string; why: string }[];
      agentsUnread?: string;
    };
  const waiting = async (brewery: string, exec?: ExecProcess) =>
    (await overviewOf(brewery, exec)).waits.flatMap(({ agent }) => agent ?? []);
  const backed = { claude_sub: { backup: 'claude_api' }, claude_api: keyedAgent() };

  it('names the levels an agent is out for, when a limit of one model family holds', async () => {
    const brewery = breweryOf({
      models: backed,
      runs: [{ at: now(), outOfTokens: OPUS_LIMIT }],
    });

    const out = await commandOn(brewery, ['status'], machine().exec);

    assert.match(out, /^claude_sub is out for strong, running on claude_api$/m);
  });

  it('names each limit and its own retry time, when those of two model families hold', async () => {
    const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
    const [sonnetEnds, opusEnds] = [inHours(2), inHours(5)];
    const limit = { kind: 'window', resets: 'Jan 5, 3:45pm (Europe/Brussels)' } as const;
    const brewery = breweryOf({
      models: backed,
      runs: [
        {
          at: now(),
          outOfTokens: { ...limit, limit: 'Opus', models: 'opus', resetsAt: opusEnds },
        },
        {
          at: now(),
          outOfTokens: { ...limit, limit: 'Sonnet', models: 'sonnet', resetsAt: sonnetEnds },
        },
      ],
    });

    const { agentsOut = [] } = await overviewOf(brewery);

    assert.deepEqual(
      agentsOut.map(({ said, why }) => [said, /(Opus|Sonnet).* after (.*)$/.exec(why)?.slice(1)]),
      [
        [
          'claude_sub is out for standard, running on claude_api',
          ['Sonnet', utcMinute(sonnetEnds)],
        ],
        ['claude_sub is out for strong, running on claude_api', ['Opus', utcMinute(opusEnds)]],
      ],
    );
  });

  it('asks claude nothing for status where no agent has a backup', async () => {
    const asked = machine(AUTH.loggedOut);

    await commandOn(breweryOf(), ['status'], asked.exec);

    assert.deepEqual(asked.logins(), []);
  });

  it('says that the agents could not be read, and why', async () => {
    const brewery = breweryOf({ files: { 'models.jsonc': '{' } });

    const status = await commandOn(brewery, ['status'], machine().exec);
    const overview = await overviewOf(brewery);

    assert.match(status, /^the agents could not be read: .*models\.jsonc/m);
    assert.match(overview.agentsUnread ?? '', /models\.jsonc/);
  });

  it('says nothing of the agents in a folder with no foedrum.jsonc', async () => {
    const brewery = breweryOf({ models: backed });
    rmSync(join(brewery, 'foedrum.jsonc'));

    const status = await commandOn(brewery, ['status'], machine(AUTH.loggedOut).exec);

    assert.match(status, /\bb1\b/);
    assert.doesNotMatch(status, /agents|is out/);
  });

  it('asks claude in the work root once it is there, and in the Brewery before', async () => {
    const brewery = breweryOf();
    const askedIn = async () => {
      const asked = machine();
      await overviewOf(brewery, asked.exec);
      return [...new Set(asked.logins().map(({ options }) => options.cwd))];
    };

    const before = await askedIn();
    mkdirSync(join(brewery, 'work'));

    assert.deepEqual([before, await askedIn()], [[brewery], [join(brewery, 'work')]]);
  });

  it("counts the Barkeeper's agent as in use only while its session is not turned off", async () => {
    const parts: BreweryParts = {
      models: { solo: keyedAgent() },
      runs: [{ at: now(), agent: 'solo', refusedKey: true }],
    };
    const barkeeper = { agent: 'solo' };

    const on = breweryOf({ ...parts, config: { barkeeper } });
    const off = breweryOf({
      ...parts,
      config: { barkeeper, turnedOff: { brewers: ['barkeeper'] } },
    });

    assert.deepEqual([await waiting(on), await waiting(off)], [['solo'], []]);
  });

  it('lists a refused key, and nothing else, where claude reports no version', async () => {
    const noVersion: ExecProcess = async (file, args, options) =>
      args[0] === '--version' ? answered(0, 'claude\n') : machine().exec(file, args, options);

    const refused = await overviewOf(
      breweryOf({ runs: [{ at: now(), refusedKey: true }] }),
      noVersion,
    );
    const fine = await waiting(breweryOf(), noVersion);

    assert.match(refused.waits[0]?.why ?? '', /key was refused/);
    assert.deepEqual(fine, []);
  });

  it('lists an agent whose claude is older than its object needs, until it is updated', async () => {
    const claudeAt =
      (version: string): ExecProcess =>
      async (file, args, options) =>
        file.endsWith('claude') && args[0] === '--version'
          ? answered(0, `${version} (Claude Code)\n`)
          : machine().exec(file, args, options);
    const brewery = breweryOf();

    const { waits } = await overviewOf(brewery, claudeAt('2.1.294'));
    const updated = await waiting(brewery, claudeAt('2.1.295'));

    assert.deepEqual(
      waits.flatMap(({ agent, why, fix }) => (agent === undefined ? [] : [[agent, why, fix]])),
      [
        [
          'claude_sub',
          'claude 2.1.294 is older than 2.1.295, which Foedrum needs',
          'update claude to 2.1.295 or later',
        ],
      ],
    );
    assert.deepEqual(updated, []);
  });
});

describe("the Barkeeper's session on a chain with no easy pick", () => {
  const opened = async (
    models: Record<string, Record<string, unknown>>,
    runs: readonly Ran[],
    loggedIn: boolean,
  ) => {
    const made = barkeeperSession({}, { models: agentsFile(models), loggedIn });
    removals.push(made);
    const store = openSqliteEventStore(join(made.brewery, '.foedrum', 'index.db'));
    try {
      append(store, eventsOfRuns(runs));
    } finally {
      store.close();
    }
    return made.open();
  };

  it("passes over a backup that has no word for the session's effort, and names the one it runs on", async () => {
    const start = await opened(
      {
        claude_sub: { backup: 'thin' },
        thin: keyedAgent({ efforts: { small: 'low' }, backup: 'spare' }),
        spare: keyedAgent({ models: { standard: 'spare-mid', strong: 'spare-strong' } }),
      },
      [],
      false,
    );

    assert.equal(flagValue(start.args, '--model'), 'spare-strong');
    assert.match(start.prompt, /^- claude_sub is out for the Barkeeper, running on spare: /m);
  });

  it('opens on its own agent when none of the chain can serve, and says that it is out', async () => {
    const start = await opened(
      {
        claude_sub: { backup: 'claude_api' },
        claude_api: wholeAgent({ settings: { apiKeyHelper: '/home/ann/bin/api-key-helper' } }),
      },
      [
        { at: now(), outOfTokens: spend },
        { at: now(), batch: 'b2', agent: 'claude_api', outOfTokens: spend },
      ],
      true,
    );

    assert.equal(flagValue(start.args, '--model'), 'opus');
    assert.match(start.prompt, /^- claude_sub is out: it hit its monthly spend limit/m);
    assert.doesNotMatch(start.prompt, /running on/);
  });
});

describe('the days foedrum brewers counts', () => {
  const ref = { batchId: 'b1', stepId: 'plan', attempt: 1 };
  const ordered = [
    eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 1 } }),
    recipeChosenBy.label({ batchId: 'b1', recipe: 'pint', reason: 'label' }),
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: '2026-10-23T10:00:00.000Z' }),
  ];
  const source = {
    brewers: [{ name: 'planner', path: 'brewers/planner.md' }],
    step: () => ({ brewer: 'planner' }),
  };

  it("are those of the engineer's zone, not of UTC", () => {
    const state = fold([
      ...ordered,
      eventBuilders['step.started']({ ...ref, at: '2026-10-09T12:00:00.000Z' }),
    ]);
    const attempts = (zone: string) =>
      brewerReport(state, source, new Map(), { since: '2026-10-10', zone }).brewers[0]?.attempts;

    // 12:00 UTC on the 9th is 01:00 on the 10th in Auckland.
    assert.deepEqual([attempts('Pacific/Auckland'), attempts('UTC')], [1, 0]);
  });

  it('keep a step the files no longer have, whose attempt never started', () => {
    const report = brewerReport(fold(ordered), { ...source, step: () => undefined }, new Map(), {
      since: '2026-10-10',
      zone: 'UTC',
    });

    assert.deepEqual(
      report.gone.map(({ stepId, attempts }) => [stepId, attempts]),
      [['plan', 0]],
    );
  });
});
