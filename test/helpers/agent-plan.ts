// An AttemptPlan the runner can start, with only what a test cares about.

import type { AttemptPlan } from '../../src/brewers/agent.ts';
import { assembleBrewerPrompt } from '../../src/brewers/prompt.ts';

export function agentPlan(more: Partial<AttemptPlan> = {}): AttemptPlan {
  const assembled = assembleBrewerPrompt('Make the tests pass.', []);
  if (assembled.kind !== 'assembled') throw new Error('the test prompt was refused');
  return {
    cwd: '/work/tree',
    env: { PATH: '/usr/bin' },
    prompt: assembled.prompt,
    call: {
      model: 'claude-haiku-5-5',
      effort: 'low',
      tools: ['Read'],
      session: { kind: 'new', id: '00000000-0000-4000-8000-000000000001' },
    },
    permissions: { allow: ['Read'], deny: [], sandbox: false },
    settingsFile: '/work/attempt/settings.json',
    ...more,
  };
}
