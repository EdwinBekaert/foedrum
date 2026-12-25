// The plan a Brewmaster of a mash writes, as its out doc holds it: sub-orders and the cut's
// alternatives, each valid as the plan schema takes them.

/** A sub-order, as the Brewmaster's plan names it. */
export const subOrder = (id: string, recipe = 'pint') => ({
  id,
  title: `The ${id}`,
  repo: 'acme/web',
  size: { lines: 200, mechanism: `one ${id}` },
  doneWhen: [`a test reads the ${id}`],
  touches: [{ path: `src/${id}.ts`, new: true }],
  recipe,
  why: 'small and test-first',
  ready: true,
});

export const alternatives = {
  considered: [{ cut: 'one sub-order', whyNot: 'past a thousand lines' }],
  whyThis: 'each part merges alone',
};
