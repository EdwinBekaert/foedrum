// The out doc of a done pilot's scope, for the tests that put a batch at its review.

/** A done scope of `points`, numbered in their order, each a text and its token hint. */
export const scopeDoc = (...points: readonly (readonly [text: string, tokenHint: string])[]) => ({
  status: 'done' as const,
  summary: 'Scoped the pilot',
  assumptions: [],
  points: points.map(([text, tokenHint], at) => ({ number: at + 1, text, tokenHint })),
});
