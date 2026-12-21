// Which of a Taster's findings name a file of the base's docs part: those that all name one send
// the round to the docs step. The rules are docs/design/recipes/tasting.md's.

import type { DocsPart } from '../engine/docs-step.ts';
import type { TastingFinding } from '../schemas/out-doc.ts';

/**
 * The numbers, from 0 and in order, of the `findings` whose file lies in the decisions folder of
 * `docs` or matches the `paths` of one of its pages. A finding's file, which a model wrote, and the
 * map's paths are compared in one form.
 */
export function docsFindings(
  findings: readonly Pick<TastingFinding, 'file'>[],
  docs: DocsPart,
  foldCase = false,
): number[] {
  void findings;
  void docs;
  void foldCase;
  throw new Error('not implemented');
}
