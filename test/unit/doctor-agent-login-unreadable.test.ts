// Doctor's Agent line is the same whether models.jsonc reads or cannot be read: it shows no login
// and no verdict either way, and ends with the last run's agent (ADR 1671d, amending ADR 1671a).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { diagnose, formatDiagnosis } from '../../src/cli/doctor.ts';
import { linux } from '../helpers/doctor-facts.ts';
import { modelUsed } from '../helpers/model-used.ts';
import { agentsFile } from '../helpers/models.ts';
import { config } from '../helpers/serve-brewery.ts';

// A run whose claude report still holds a login: built apart, so the line could show it.
const ran = { ...modelUsed(), apiKeySource: 'apiKeyHelper' };

const agentLine = (modelsUnreadable: string | undefined): string =>
  formatDiagnosis(
    diagnose({
      ...linux(),
      config: config({ agent: 'claude_sub' }),
      models: agentsFile({ claude_sub: {} }),
      ...(modelsUnreadable === undefined ? {} : { modelsUnreadable }),
      tasting: { used: [ran], at: new Date('2026-11-30T12:00:00.000Z') },
    }),
  )
    .split('\n')
    .find((line) => line.startsWith('Agent:')) ?? '';

const bare =
  'Agent: claude_sub (every brewer step runs on it; its tasted list is the one below, ADR 1597)';

describe('formatDiagnosis: the Agent line, with a models.jsonc that cannot be read (ADR 1671d)', () => {
  it('shows the last run’s agent, no source and no verdict', () => {
    assert.equal(agentLine('EACCES: permission denied'), `${bare}; last run: claude_sub`);
  });

  it('shows the last run’s agent, no source and no verdict once the file reads either', () => {
    assert.equal(agentLine(undefined), `${bare}; last run: claude_sub`);
  });
});
