// The recipe choice out doc: the question of a step that chooses the batch's recipe,
// whose options are among the Brewery's recipes it may offer. Built per step from those names, as
// a Taster's is from its lenses.

import { OutDocFrontmatter as Contract, type OutDocFrontmatter } from './out-doc.ts';
import type { z } from './zod.ts';

/** The name of a recipe choice's out doc schema (`output.schema`). */
export const RECIPE_CHOICE = 'recipeChoice';

/** What the outside questions of a recipe choice are held to. */
export interface OutsideBounds {
  /** The most questions the step takes. */
  most: number;
  /** The owners, names and aliases of the Brewery's repositories, none of which a question holds. */
  names: readonly string[];
}

/**
 * The out doc of a step that chooses among `choices`: `needs_input` with one question
 * whose options are among them, or `blocked` or `failed` as for any brewer; never `done`, since
 * only a person's answer chooses. Each of the `verdicts`, the choices whose recipe has a verdict
 * step, is added to the question's options when it lacks it, so a person can always choose it.
 * With `outside`, its outside questions are held to those bounds.
 */
export const recipeChoiceOutDocOf = (
  choices: readonly string[],
  verdicts: readonly string[] = [],
  outside?: OutsideBounds,
): z.ZodType<OutDocFrontmatter> => {
  if (outside !== undefined) throw new Error('not implemented');
  return Contract.superRefine((doc, ctx) => {
    if (doc.status === 'done') {
      ctx.addIssue({
        code: 'custom',
        message: 'Must be needs_input: a person chooses the recipe by answering its question',
        path: ['status'],
      });
      return;
    }
    if (doc.status !== 'needs_input') return;
    if (doc.questions.length !== 1) {
      ctx.addIssue({
        code: 'custom',
        message: 'Must ask exactly one question: which recipe brews the order',
        path: ['questions'],
      });
    }
    for (const [at, { options }] of doc.questions.entries()) {
      for (const [n, option] of options.entries()) {
        if (choices.includes(option)) continue;
        ctx.addIssue({
          code: 'custom',
          message: `Must be one of the Brewery's recipes to offer, ${choices.join(', ')}: it has no ${option}`,
          path: ['questions', at, 'options', n],
        });
      }
    }
  }).transform((doc) =>
    doc.status === 'needs_input'
      ? {
          ...doc,
          questions: doc.questions.map((question) => ({
            ...question,
            options: [
              ...question.options,
              ...verdicts.filter((v) => !question.options.includes(v)),
            ],
          })),
        }
      : doc,
  );
};
