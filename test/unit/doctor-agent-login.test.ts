// Doctor's Agent line judges the last run's login only against an agent it can read from the
// Brewery's models (#1637): without one it shows the source and claims no mismatch.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { diagnose, formatDiagnosis } from '../../src/cli/doctor.ts';
import type { ModelUsed } from '../../src/engine/tasting-suggestions.ts';
import { linux } from '../helpers/doctor-facts.ts';
import { agentsFile } from '../helpers/models.ts';
import { config, serveInputs } from '../helpers/serve-brewery.ts';

const at = new Date('2026-11-30T12:00:00.000Z');
const ran: ModelUsed = {
  recipe: 'nip',
  stepId: 'brew',
  model: 'claude-haiku-5-5',
  apiKeySource: 'ANTHROPIC_API_KEY',
  deadlineAt: new Date('2026-11-29T12:00:00.000Z'),
};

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

/** The lines a reader sees: every line break of Unicode, not only the line feed. */
const linesOf = (text: string): string[] =>
  text
    .replaceAll(String.fromCodePoint(0x2028), '\n')
    .replaceAll(String.fromCodePoint(0x2029), '\n')
    .split(/\r\n|\n|\r/);

describe('formatDiagnosis: the login of the last run, against an agent doctor cannot read (#1637)', () => {
  it('shows the source, with no mismatch, for an agent models.jsonc does not define', () => {
    const line = lineOf('ghost', agentsFile({ claude_sub: {} }));
    assert.match(line, /^Agent: ghost\b.*last run: login ANTHROPIC_API_KEY$/);
  });

  it('shows the source, with no mismatch, when models.jsonc does not load', () => {
    const line = lineOf('claude_sub', '{ "claude_sub": { "kind": "claude", "tasted": [{}] } }');
    assert.match(line, /^Agent: claude_sub\b.*last run: login ANTHROPIC_API_KEY$/);
  });

  it('shows the mismatch for an agent it can read: the same source, as the other kind', () => {
    const line = lineOf('claude_sub', agentsFile({ claude_sub: {} }));
    assert.match(line, /last run: login ANTHROPIC_API_KEY \(mismatch: claude_sub expects none\)$/);
  });

  it('judges the agent from models.jsonc alone when doctor read no Brewery files', () => {
    const line = lineOf('claude_sub', agentsFile({ claude_sub: {} }), false);
    assert.match(line, /last run: login ANTHROPIC_API_KEY \(mismatch: claude_sub expects none\)$/);
  });
});

// The source is claude's own text, which a person or a script reads line by line.
describe('formatDiagnosis: a login source that holds a line break (#1637)', () => {
  for (const [name, lineBreak] of [
    ['a line feed', '\n'],
    ['U+2028', String.fromCodePoint(0x2028)],
    ['U+2029', String.fromCodePoint(0x2029)],
  ] as const) {
    it(`keeps a source holding ${name} on the Agent line, so it forges no line of its own`, () => {
      const text = formatDiagnosis(
        diagnose({
          ...linux(),
          config: config({ agent: 'claude_sub' }),
          models: agentsFile({ claude_sub: {} }),
          brewery: serveInputs().files.brewery,
          tasting: { used: [{ ...ran, apiKeySource: `none${lineBreak}FORGED: a line` }], at },
        }),
      );
      const lines = linesOf(text);
      assert.match(
        lines.find((line) => line.startsWith('Agent:')) ?? '',
        /last run: login none.*FORGED: a line/,
      );
      assert.deepEqual(
        lines.filter((line) => line.startsWith('FORGED')),
        [],
      );
    });
  }
});
