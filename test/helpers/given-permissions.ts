// claude's object answering rules of a test's own in the place of its brewer's: a caller that holds
// them took them from `permissions(rights)`.

import type { TestContext } from 'node:test';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';

/** Rules that no brewer's own would give. */
export const given = {
  allow: ['Read(given/**)'],
  deny: ['AskUserQuestion', 'WebSearch'],
  tools: ['Read', 'WebSearch'],
};

/** claude's object answering `given` for the test `t`; returns the rights it was asked for. */
export const answeringGiven = (t: TestContext) => {
  const asked = t.mock.method(claudeAgent, 'permissions', () => given).mock;
  return () => asked.calls.map(({ arguments: [rights] }) => [rights?.allow, rights?.deny]);
};
