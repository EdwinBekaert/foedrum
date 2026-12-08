// The model and login an attempt's claude init reported, as doctor and the tasting suggestions read it.

import type { ModelUsed } from '../../src/engine/tasting-suggestions.ts';

/** One attempt's model and login: a finished brew step of nip, on the subscription login. */
export const modelUsed = (over: Partial<ModelUsed> = {}): ModelUsed => ({
  recipe: 'nip',
  stepId: 'brew',
  model: 'claude-opus-5-6',
  apiKeySource: 'none',
  deadlineAt: new Date('2026-11-29T12:00:00.000Z'),
  ...over,
});
