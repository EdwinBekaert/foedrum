// Doctor's line about an old claude, which `foedrum barkeeper` opens whatever agents are in use.

import assert from 'node:assert/strict';
import { describe, it, type TestContext } from 'node:test';
import type { AgentProgram } from '../../src/brewers/agent.ts';
import { AGENTS } from '../../src/brewers/agents.ts';
import { diagnose } from '../../src/cli/doctor.ts';
import { linux, ran } from '../helpers/doctor-facts.ts';
import { agentsFile, claudeModels } from '../helpers/models.ts';
import { sessionAgent } from '../helpers/session-agent.ts';

/** What doctor says of the needed version, of a claude 2.1.294 and a Brewery on claude_sub. */
const saidOfOldClaude = () =>
  diagnose({
    ...linux({ claude: ran('/usr/bin/claude', '2.1.294 (Claude Code)\n') }),
    config: '{ "repositories": {} }',
    models: agentsFile({
      claude_sub: { ...claudeModels({ standard: 'claude-sonnet-5-5' }) },
    }),
  })
    .problems.filter(({ what }) => what.includes('2.1.295'))
    .map(({ required, what }) => ({ required, what }));

const OLD = 'claude 2.1.294 is older than 2.1.295, which Foedrum needs';

describe('doctor on a claude older than its object needs', () => {
  it("says it once, by the agent's check, where the agent in use is claude's", () => {
    assert.deepStrictEqual(saidOfOldClaude(), [
      { required: true, what: `the agent claude_sub cannot serve: ${OLD}` },
    ]);
  });

  it("says it for the Barkeeper, stopping no start, where no agent in use is claude's object", (t: TestContext) => {
    // Found before claude's own under its kind's name, the one kind models.jsonc takes: the agent
    // in use then runs on another object than the Barkeeper's.
    const known = AGENTS as AgentProgram[];
    known.unshift({ ...sessionAgent().agent, name: 'claude', canServe: () => ({ serves: true }) });
    t.after(() => {
      known.shift();
    });

    assert.deepStrictEqual(saidOfOldClaude(), [{ required: false, what: OLD }]);
  });
});
