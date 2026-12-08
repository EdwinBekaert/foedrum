// Doctor's Agent line says the last run's login was not recorded when its claude report holds no
// source, and judges no mismatch on it (ADR 1657).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { diagnose, formatDiagnosis } from '../../src/cli/doctor.ts';
import { linux } from '../helpers/doctor-facts.ts';
import { modelUsed } from '../helpers/model-used.ts';
import { agentsFile } from '../helpers/models.ts';
import { config, serveInputs } from '../helpers/serve-brewery.ts';

const at = new Date('2026-11-30T12:00:00.000Z');

const agentLineOf = (apiKeySource: string | undefined): string =>
  formatDiagnosis(
    diagnose({
      ...linux(),
      config: config({ agent: 'claude_sub' }),
      models: agentsFile({ claude_sub: {} }),
      brewery: serveInputs().files.brewery,
      tasting: { used: [modelUsed({ apiKeySource })], at },
    }),
  )
    .split('\n')
    .find((line) => line.startsWith('Agent:')) ?? '';

describe('formatDiagnosis: a last run whose login was not recorded (ADR 1657)', () => {
  it('ends the Agent line with "last run: login not recorded", and no mismatch', () => {
    assert.match(agentLineOf(undefined), /^Agent: claude_sub\b.*; last run: login not recorded$/);
  });

  it('shows a recorded source as it is: regression test', () => {
    assert.match(agentLineOf('none'), /; last run: login none$/);
  });
});
