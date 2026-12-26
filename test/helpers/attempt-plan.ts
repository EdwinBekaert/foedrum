// The plan of one headless attempt, as a runner test hands it to the runner.

import type { AttemptPlan } from '../../src/brewers/agent.ts';
import { assembleBrewerPrompt } from '../../src/brewers/prompt.ts';

const assembled = assembleBrewerPrompt('Make the tests pass.', []);
if (assembled.kind !== 'assembled') throw new Error('the test prompt was refused');
const { prompt } = assembled;

export const attemptPlan = (more: Partial<AttemptPlan> = {}): AttemptPlan => ({
  cwd: '/work/tree',
  env: { PATH: '/usr/bin' },
  prompt,
  call: {
    model: 'claude-haiku-5-5',
    effort: 'low',
    tools: ['Read'],
    session: { kind: 'new', id: '00000000-0000-4000-8000-000000000001' },
  },
  permissions: { allow: ['Read'], deny: [], sandbox: false },
  settingsFile: '/work/attempt/settings.json',
  ...more,
});
