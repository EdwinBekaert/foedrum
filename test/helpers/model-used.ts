// The model an attempt's claude init reported, as doctor and the tasting suggestions read it.

import type { ModelUsed } from '../../src/engine/tasting-suggestions.ts';

/** One attempt's model: a finished brew step of nip. */
export const modelUsed = (over: Partial<ModelUsed> = {}): ModelUsed => ({
  recipe: 'nip',
  stepId: 'brew',
  model: 'claude-opus-5-6',
  agent: 'claude_sub',
  deadlineAt: new Date('2026-11-29T12:00:00.000Z'),
  ...over,
});
