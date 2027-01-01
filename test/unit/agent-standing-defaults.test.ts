// The standing read as the command line gives it its machine: with no runner and no resolver. The
// Brewery's models.jsonc does not read, so nothing is asked and no process starts.

import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { readStanding } from '../../src/cli/agent-standing.ts';
import { agentBrewery } from '../helpers/agent-checks.ts';

describe('the standing read with no runner and no resolver given', () => {
  const dir = agentBrewery({ files: { 'models.jsonc': '{' } });
  after(() => dir.remove());

  it('reads the Brewery’s files all the same, and says why they give no reading', async () => {
    const machine = { cwd: dir.path, env: {}, platform: process.platform, clock: () => new Date() };

    const { unread } = await readStanding(machine, [], false);

    assert.match(unread ?? '', /models\.jsonc/);
  });
});
