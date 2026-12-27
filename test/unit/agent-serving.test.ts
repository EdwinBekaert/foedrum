// The cases of the agent's checks beyond their main ones: the reasons canServe gives, what a later
// attempt clears and which levels doctor asks about. No process starts.

import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import type { Remembered, ServeFacts } from '../../src/brewers/agent.ts';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import { agentChecks } from '../../src/cli/doctor-agent.ts';
import { rememberedByAgent } from '../../src/engine/agent-memory.ts';
import type { Agent } from '../../src/schemas/models.ts';
import {
  agentBrewery,
  type BreweryParts,
  doctorOn,
  machine,
  OPUS_LIMIT,
  type Ran,
  WEEKLY_LIMIT,
} from '../helpers/agent-checks.ts';
import { linux } from '../helpers/doctor-facts.ts';
import { eventBuilders } from '../helpers/events.ts';

const dirs: { remove: () => void }[] = [];
after(() => {
  for (const dir of dirs) dir.remove();
});
const linesOn = async (parts: BreweryParts) => {
  const dir = agentBrewery(parts);
  dirs.push(dir);
  return (await doctorOn(dir.path, machine().exec)).lines;
};

const at = '2026-12-08T10:15:00.000Z';
const facts = (over: Partial<ServeFacts> = {}): ServeFacts => ({
  version: { exitCode: 0, output: '2.1.310 (Claude Code)\n' },
  login: { exitCode: 0, output: '' },
  remembered: [],
  ...over,
});
const whyNot = (model: string, known: ServeFacts): string => {
  const answer = claudeAgent.canServe(model, known);
  return answer.serves ? '' : answer.why;
};

describe("the reasons of claude's canServe", () => {
  it('says no when claude did not report a version', () => {
    const version = { exitCode: 1, output: 'boom\n' };
    assert.match(whyNot('sonnet', facts({ version })), /did not report a version/);
  });

  it('names a spend limit and low credit, each beside a refused key', () => {
    const remembered: Remembered[] = [
      { at, refusedKey: true },
      { at, outOfTokens: { kind: 'spend', limit: 'monthly spend limit' } },
      { at, outOfTokens: { kind: 'credit' } },
    ];
    const why = whyNot('sonnet', facts({ remembered }));
    assert.match(why, /key was refused/);
    assert.match(why, /monthly spend limit/);
    assert.match(why, /credit/);
  });

  it('holds an Opus limit for opusplan, which plans on opus, and not for haiku', () => {
    const remembered: Remembered[] = [{ at, outOfTokens: OPUS_LIMIT }];
    assert.match(whyNot('opusplan', facts({ remembered })), /Opus/);
    assert.equal(whyNot('haiku', facts({ remembered })), '');
  });
});

describe('what is remembered of the attempts', () => {
  const ref = (attempt: number) => ({ batchId: 'b1', stepId: 'brew', attempt });
  const started = (attempt: number, agent: string) =>
    eventBuilders['step.started']({
      ...ref(attempt),
      at,
      session: { id: '0f8fad5b-d9cb-469f-a165-708677289501', agent, worktree: 'work/b1/brew/1' },
    });
  const usage = { inputTokens: 1, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 };

  it('keeps a family limit after an answered attempt that names no model, and drops the rest', () => {
    const remembered = rememberedByAgent([
      started(1, 'claude_sub'),
      eventBuilders['step.finished']({ ...ref(1), at, outOfTokens: OPUS_LIMIT }),
      started(2, 'claude_sub'),
      eventBuilders['step.finished']({ ...ref(2), at, outOfTokens: WEEKLY_LIMIT }),
      started(3, 'claude_sub'),
      eventBuilders['step.finished']({ ...ref(3), at, usage }),
    ]);
    assert.deepEqual(remembered.get('claude_sub'), [{ at, outOfTokens: OPUS_LIMIT }]);
  });

  it('leaves out an attempt that started no session, such as a check step', () => {
    const remembered = rememberedByAgent([
      eventBuilders['step.finished']({ ...ref(1), at, refusedKey: true }),
    ]);
    assert.equal(remembered.size, 0);
  });
});

describe("doctor's checks of an agent whose object says little", () => {
  const block = (kind: string): Agent => ({
    kind: kind as Agent['kind'],
    models: { standard: 'sonnet' },
    efforts: {},
    tasted: [],
  });

  it('asks nothing of a kind of agent Foedrum has no object for', () => {
    assert.equal(agentChecks('odd', block('nokind'), ['standard'], linux()), undefined);
  });

  it('prints no heading for an agent that cannot say what it cannot do', (t) => {
    t.mock.method(claudeAgent, 'cannot', () => []);
    const checked = agentChecks('claude_sub', block('claude'), ['standard'], linux());
    assert.deepEqual(checked?.lines, []);
  });
});

describe('the levels doctor asks about', () => {
  const refused: Ran = { at, refusedKey: true };
  const cannotServe = (lines: readonly string[]) =>
    lines.filter((line) => line.includes('cannot serve'));
  // The defaults' steps use light, standard and strong; the Barkeeper asks for extreme here.
  const extreme = { barkeeper: { model: 'extreme' } };

  it('leaves out the level of a Barkeeper that is turned off or runs on another agent', async () => {
    const own = await linesOn({ runs: [refused], config: extreme });
    assert.match(cannotServe(own).join('\n'), /\bextreme\b/);
    const off = await linesOn({
      runs: [refused],
      config: { ...extreme, turnedOff: { brewers: ['barkeeper'] } },
    });
    assert.ok(cannotServe(off).length > 0);
    assert.doesNotMatch(cannotServe(off).join('\n'), /\bextreme\b/);
    const whole = {
      models: { light: 'haiku', standard: 'sonnet', strong: 'opus', extreme: 'fable' },
      efforts: { small: 'low', moderate: 'medium', larger: 'high', full: 'xhigh' },
    };
    const other = await linesOn({
      runs: [refused],
      config: { barkeeper: { model: 'extreme', agent: 'claude_api' } },
      models: { claude_api: whole },
    });
    assert.ok(cannotServe(other).length > 0);
    assert.doesNotMatch(cannotServe(other).join('\n'), /\bextreme\b/);
  });

  it('passes over a level the agent maps no model for', async () => {
    const lines = await linesOn({
      runs: [{ ...refused, agent: 'bare' }],
      config: { agent: 'bare' },
      models: { bare: {} },
    });
    assert.deepEqual(cannotServe(lines), []);
    assert.ok(lines.includes('The agent bare cannot:'), lines.join('\n'));
  });

  it('asks only about the Barkeeper’s level where the recipes do not load', async () => {
    const lines = await linesOn({ runs: [refused], files: { 'recipes/broken.jsonc': '{' } });
    assert.equal(cannotServe(lines).length, 1);
    assert.match(cannotServe(lines)[0] ?? '', /\bstrong\b/);
  });
});
