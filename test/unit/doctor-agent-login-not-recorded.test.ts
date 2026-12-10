// Doctor's Agent line says nothing of the last run's login, recorded or not: no "last run: login
// not recorded" and no source; its "last run" part is the run's agent (ADR 1671d, amending ADR 1671a).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { diagnose, formatDiagnosis } from '../../src/cli/doctor.ts';
import { linux } from '../helpers/doctor-facts.ts';
import { modelUsed } from '../helpers/model-used.ts';
import { agentsFile } from '../helpers/models.ts';
import { config, serveInputs } from '../helpers/serve-brewery.ts';

const at = new Date('2026-11-30T12:00:00.000Z');
const bare =
  'Agent: claude_sub (every brewer step runs on it; its tasted list is the one below, ADR 1597)';

const agentLineOf = (apiKeySource: string | undefined): string => {
  // Built apart from the helper's own fields: a run whose report holds a source, or none.
  const ran = { ...modelUsed(), apiKeySource };
  return (
    formatDiagnosis(
      diagnose({
        ...linux(),
        config: config({ agent: 'claude_sub' }),
        models: agentsFile({ claude_sub: {} }),
        brewery: serveInputs().files.brewery,
        tasting: { used: [ran], at },
      }),
    )
      .split('\n')
      .find((line) => line.startsWith('Agent:')) ?? ''
  );
};

describe('formatDiagnosis: a last run whose login was not recorded (ADR 1671d)', () => {
  it('ends the Agent line with the last run’s agent, with no "login not recorded"', () => {
    assert.equal(agentLineOf(undefined), `${bare}; last run: claude_sub`);
  });

  it('shows no recorded source either', () => {
    assert.equal(agentLineOf('none'), `${bare}; last run: claude_sub`);
  });
});
