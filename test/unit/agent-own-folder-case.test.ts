// An agent's own folder is matched as a checkout reads it, however the object writes its name.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AgentProgram } from '../../src/brewers/agent.ts';
import { AGENTS } from '../../src/brewers/agents.ts';
import { inClaudeFolder } from '../../src/schemas/claude-folder.ts';
import { sessionAgent } from '../helpers/session-agent.ts';

describe("an agent's own folder", () => {
  it('is matched in any case when the object writes it with capitals', (t) => {
    const known = AGENTS as AgentProgram[];
    const agent: AgentProgram = { ...sessionAgent().agent, ownFolders: ['.Other'] };
    known.push(agent);
    t.after(() => {
      known.splice(known.indexOf(agent), 1);
    });
    assert.equal(inClaudeFolder('.other/rules/demo.md'), true);
  });

  it('is found behind a .. or a doubled slash, as a finding may write its path', () => {
    assert.equal(inClaudeFolder('src/../.claude/settings.json'), true);
    assert.equal(inClaudeFolder('.//.claude/settings.json'), true);
    assert.equal(inClaudeFolder('.claude/../src/server.ts'), false);
  });
});
