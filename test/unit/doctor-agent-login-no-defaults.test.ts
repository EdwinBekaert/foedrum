// Doctor's Agent line judges the last run's login from models.jsonc alone when the Brewery's files
// were read but hold no Foedrum defaults, and from the merge over defaults/models.jsonc when they do (#1637).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { diagnose, formatDiagnosis } from '../../src/cli/doctor.ts';
import type { ModelUsed } from '../../src/engine/tasting-suggestions.ts';
import { linux } from '../helpers/doctor-facts.ts';
import { agentsFile } from '../helpers/models.ts';
import { config } from '../helpers/serve-brewery.ts';

const ran: ModelUsed = {
  recipe: 'nip',
  stepId: 'brew',
  model: 'claude-haiku-5-5',
  apiKeySource: 'ANTHROPIC_API_KEY',
  deadlineAt: new Date('2026-11-29T12:00:00.000Z'),
};

const agentLine = (text: string): string =>
  text.split('\n').find((l) => l.startsWith('Agent:')) ?? '';

describe('formatDiagnosis: the login of the last run, with a Brewery read (#1637)', () => {
  it('takes the agent from a Foedrum default models.jsonc that models.jsonc merges over', () => {
    const text = formatDiagnosis(
      diagnose({
        ...linux(),
        config: config({ agent: 'claude_api' }),
        models: agentsFile({ claude_api: {} }),
        brewery: {
          recipes: [],
          brewers: [],
          defaults: {
            models: {
              path: 'defaults/models.jsonc',
              text: agentsFile({
                claude_api: { settings: { apiKeyHelper: 'node key-helper.mjs' } },
              }),
            },
          },
        },
        tasting: {
          used: [{ ...ran, apiKeySource: 'none' }],
          at: new Date('2026-11-30T12:00:00.000Z'),
        },
      }),
    );
    assert.match(
      agentLine(text),
      /last run: login none \(mismatch: claude_api expects apiKeyHelper\)$/,
    );
  });

  it('shows the mismatch for an agent models.jsonc defines, with no defaults read', () => {
    const text = formatDiagnosis(
      diagnose({
        ...linux(),
        config: config({ agent: 'claude_sub' }),
        models: agentsFile({ claude_sub: {} }),
        brewery: { recipes: [], brewers: [] },
        tasting: { used: [ran], at: new Date('2026-11-30T12:00:00.000Z') },
      }),
    );
    assert.match(
      agentLine(text),
      /last run: login ANTHROPIC_API_KEY \(mismatch: claude_sub expects none\)$/,
    );
  });
});
