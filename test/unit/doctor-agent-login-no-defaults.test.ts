// Doctor's Agent line carries the last run's agent and no verdict on its login, whether the Brewery's
// files hold Foedrum defaults that models.jsonc merges over or none (ADR 1671d, amending ADR 1671a).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { diagnose, formatDiagnosis } from '../../src/cli/doctor.ts';
import { linux } from '../helpers/doctor-facts.ts';
import { modelUsed } from '../helpers/model-used.ts';
import { agentsFile } from '../helpers/models.ts';
import { config } from '../helpers/serve-brewery.ts';

// A run whose claude report still holds a login: built apart, so the line could show it.
const ran = { ...modelUsed({ model: 'claude-haiku-5-5' }), apiKeySource: 'ANTHROPIC_API_KEY' };
const other = { ...ran, apiKeySource: 'none' };

const agentLine = (text: string): string =>
  text.split('\n').find((l) => l.startsWith('Agent:')) ?? '';

const bare = (agent: string): string =>
  `Agent: ${agent} (every brewer step runs on it; its tasted list is the one below, ADR 1597)`;

describe('formatDiagnosis: the Agent line, with a Brewery read (ADR 1671d)', () => {
  it('judges no mismatch from a Foedrum default models.jsonc that models.jsonc merges over', () => {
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
          used: [other],
          at: new Date('2026-11-30T12:00:00.000Z'),
        },
      }),
    );
    assert.equal(agentLine(text), `${bare('claude_api')}; last run: claude_sub`);
  });

  it('judges no mismatch for an agent models.jsonc defines, with no defaults read', () => {
    const text = formatDiagnosis(
      diagnose({
        ...linux(),
        config: config({ agent: 'claude_sub' }),
        models: agentsFile({ claude_sub: {} }),
        brewery: { recipes: [], brewers: [] },
        tasting: { used: [ran], at: new Date('2026-11-30T12:00:00.000Z') },
      }),
    );
    assert.equal(agentLine(text), `${bare('claude_sub')}; last run: claude_sub`);
  });
});
