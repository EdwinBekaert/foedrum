// Writes one guidance line into a recipe's JSONC text, keeping its comments (ADR 1190c).

import type { RecipeGuidance } from '../schemas/recipe.ts';

/** One of the three lines of a recipe's guidance. */
export type GuidanceField = keyof RecipeGuidance;

/**
 * The recipe text with `line` as the value of `guidance.<field>`: replaced when the field is
 * there, added when it is missing, with the guidance object added too when the recipe has none.
 */
export function editGuidance(_text: string, _field: GuidanceField, _line: string): string {
  throw new Error('not implemented');
}
