// Doctor's Agent line shows the last run's agent and no login of it, and judges no mismatch, whatever
// the agent models.jsonc defines or leaves undefined (ADR 1671d, amending ADR 1671a).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { diagnose, formatDiagnosis } from '../../src/cli/doctor.ts';
import { linux } from '../helpers/doctor-facts.ts';
import { modelUsed } from '../helpers/model-used.ts';
import { agentsFile } from '../helpers/models.ts';
import { config, serveInputs } from '../helpers/serve-brewery.ts';
import { linesOf } from '../helpers/unicode-lines.ts';

const at = new Date('2026-11-30T12:00:00.000Z');
// A run whose claude report still holds a login: built apart, so the line could show it.
const ran = { ...modelUsed({ model: 'claude-haiku-5-5' }), apiKeySource: 'ANTHROPIC_API_KEY' };

const bare = (agent: string): string =>
  `Agent: ${agent} (every brewer step runs on it; its tasted list is the one below, ADR 1597)`;
// The run's agent is the helper's, claude_sub; the line ends with it and shows nothing of the login.
const lastRun = (agent: string): string => `${bare(agent)}; last run: claude_sub`;

const lineOf = (agent: string, models: string, withBrewery = true): string =>
  formatDiagnosis(
    diagnose({
      ...linux(),
      config: config({ agent }),
      models,
      ...(withBrewery ? { brewery: serveInputs().files.brewery } : {}),
      tasting: { used: [ran], at },
    }),
  )
    .split('\n')
    .find((line) => line.startsWith('Agent:')) ?? '';

describe('formatDiagnosis: the Agent line shows the last run’s agent, no login (ADR 1671d)', () => {
  it('ends with the last run’s agent for an agent models.jsonc does not define', () => {
    assert.equal(lineOf('ghost', agentsFile({ claude_sub: {} })), lastRun('ghost'));
  });

  it('ends with the last run’s agent when models.jsonc does not load', () => {
    const line = lineOf('claude_sub', '{ "claude_sub": { "kind": "claude", "tasted": [{}] } }');
    assert.equal(line, lastRun('claude_sub'));
  });

  it('judges no mismatch for an agent it can read, whose source is the other kind', () => {
    assert.equal(lineOf('claude_sub', agentsFile({ claude_sub: {} })), lastRun('claude_sub'));
  });

  it('judges no mismatch when doctor read no Brewery files', () => {
    assert.equal(
      lineOf('claude_sub', agentsFile({ claude_sub: {} }), false),
      lastRun('claude_sub'),
    );
  });
});

// The source is claude's own text: the report is not shown, so it forges no line of its own.
describe('formatDiagnosis: a login source that holds a line break (ADR 1671a)', () => {
  for (const [name, lineBreak] of [
    ['a line feed', '\n'],
    ['U+2028', String.fromCodePoint(0x2028)],
    ['U+2029', String.fromCodePoint(0x2029)],
  ] as const) {
    it(`shows nothing of a source holding ${name}`, () => {
      const forged = { ...ran, apiKeySource: `none${lineBreak}FORGED: a line` };
      const text = formatDiagnosis(
        diagnose({
          ...linux(),
          config: config({ agent: 'claude_sub' }),
          models: agentsFile({ claude_sub: {} }),
          brewery: serveInputs().files.brewery,
          tasting: { used: [forged], at },
        }),
      );
      const lines = linesOf(text);
      assert.equal(
        lines.find((line) => line.startsWith('Agent:')),
        lastRun('claude_sub'),
      );
      assert.equal(
        lines.some((line) => line.includes('FORGED')),
        false,
      );
    });
  }
});
