// Doctor's Agent line says nothing of a fit when models.jsonc exists but cannot be read (#1637):
// the unread file may give the agent an apiKeyHelper that the defaults alone do not.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { diagnose, formatDiagnosis } from '../../src/cli/doctor.ts';
import { linux } from '../helpers/doctor-facts.ts';
import { modelUsed } from '../helpers/model-used.ts';
import { agentsFile } from '../helpers/models.ts';
import { config } from '../helpers/serve-brewery.ts';

const agentLine = (modelsUnreadable: string | undefined): string =>
  formatDiagnosis(
    diagnose({
      ...linux(),
      config: config({ agent: 'claude_sub' }),
      models: agentsFile({ claude_sub: {} }),
      ...(modelsUnreadable === undefined ? {} : { modelsUnreadable }),
      tasting: {
        used: [modelUsed({ apiKeySource: 'apiKeyHelper' })],
        at: new Date('2026-11-30T12:00:00.000Z'),
      },
    }),
  )
    .split('\n')
    .find((line) => line.startsWith('Agent:')) ?? '';

describe('formatDiagnosis: the login of the last run, with a models.jsonc that cannot be read (#1637)', () => {
  it('shows the source and no verdict', () => {
    assert.match(agentLine('EACCES: permission denied'), /last run: login apiKeyHelper$/);
  });

  it('judges the same run against the agent once the file reads', () => {
    assert.match(
      agentLine(undefined),
      /last run: login apiKeyHelper \(mismatch: claude_sub expects none\)$/,
    );
  });
});
