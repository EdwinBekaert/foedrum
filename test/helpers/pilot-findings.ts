// The out doc of a pilot's trial, for the tests of its findings.

/** A done trial of `findings`, each keyed by the number of its point, with `fields` set over it. */
export const findingsDoc = (
  findings: readonly unknown[],
  fields: Record<string, unknown> = {},
) => ({
  status: 'done',
  summary: 'Tried the pilot',
  assumptions: [],
  findings,
  ...fields,
});
