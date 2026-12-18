// Token counts added and taken apart, where a run's usage is the session's less what the runs
// before it recorded (docs/design/recipes/how-a-brewer-runs.md).

import type { Usage } from '../schemas/events.ts';

export const NO_USAGE: Usage = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
};

/** `a` and `b` added, each of the four counts on its own. */
export const addUsage = (a: Usage, b: Usage): Usage => ({
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
  cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
});

/** `whole` less `part`, each count held at zero: an event holds no negative count. */
export const minusUsage = (whole: Usage, part: Usage): Usage => ({
  inputTokens: Math.max(0, whole.inputTokens - part.inputTokens),
  outputTokens: Math.max(0, whole.outputTokens - part.outputTokens),
  cacheReadTokens: Math.max(0, whole.cacheReadTokens - part.cacheReadTokens),
  cacheWriteTokens: Math.max(0, whole.cacheWriteTokens - part.cacheWriteTokens),
});
