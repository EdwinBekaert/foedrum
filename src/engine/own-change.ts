// Whether a merge left the batch's own change as it was, which decides if the steps after green run
// again after the Blender (ADR 1402).

/** The measure of the merge in `output`, the output of a succeeded attempt; none when it holds none. */
export function ownChangeOf(_output: unknown): 'same' | 'differs' | undefined {
  throw new Error('not implemented');
}

/** `output`, the out doc of a succeeded attempt, with the measure of its merge added. */
export function withOwnChange(_output: unknown, _ownChange: 'same' | 'differs'): never {
  throw new Error('not implemented');
}

/**
 * Whether the batch's own change is the same in `before` and `after`: each is the diff of the batch
 * against its base, taken before and after the merge that brought the moved base in.
 */
export function sameOwnChange(_before: string, _after: string): boolean {
  throw new Error('not implemented');
}
