// The recipe choice out doc: the question of a step that chooses the batch's recipe,
// whose options are among the Brewery's recipes it may offer. Built per step from those names, as
// a Taster's is from its lenses.

import { findSecrets } from '../formats/secrets.ts';
import { lineOf, type OutDocFrontmatter, outDocFrontmatter } from './out-doc.ts';
import { z } from './zod.ts';

/** The name of a recipe choice's out doc schema (`output.schema`). */
export const RECIPE_CHOICE = 'recipeChoice';

/** The longest outside question. */
const MAX_OUTSIDE_QUESTION = 300;

const OutsideQuestion = lineOf(MAX_OUTSIDE_QUESTION).regex(
  /^[^\u2028\u2029]*$/,
  'Must be one line',
);

const Contract = outDocFrontmatter({ outside: z.array(OutsideQuestion).exactOptional() });

/** What the outside questions of a recipe choice are held to. */
export interface OutsideBounds {
  /** The most questions the step takes. */
  most: number;
  /** The owners, names and aliases of the Brewery's repositories, none of which a question holds. */
  names: readonly string[];
}

/** Whether `text` holds `name` as a word of its own, in any case. */
const holdsName = (text: string, name: string): boolean => {
  const literal = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\p{L}\\p{N}])${literal}(?![\\p{L}\\p{N}])`, 'iu').test(text);
};

/**
 * Why the outside questions `asked` break `bounds`, one entry for each problem. A question leaves
 * the Brewery, so none names what is its own, and no reason repeats a question.
 */
const outsideProblems = (asked: readonly string[], { most, names }: OutsideBounds) => {
  const problems: { path: (string | number)[]; message: string }[] = [];
  if (asked.length > most) {
    const message = `Must hold at most ${most} outside questions`;
    problems.push({ path: ['outside'], message });
  }
  for (const [at, question] of asked.entries()) {
    const path = ['outside', at];
    const name = names.find((each) => holdsName(question, each));
    if (name !== undefined) {
      const message = `Must not hold ${name}, an owner, name or alias of a repository of the Brewery`;
      problems.push({ path, message });
    }
    // No commit is known here, so a full commit hash counts as a secret too.
    if (findSecrets(question, () => false).length > 0) {
      problems.push({ path, message: 'Must not hold what looks like a secret' });
    }
  }
  return problems;
};

/**
 * The out doc of a step that chooses among `choices`: `needs_input` with one question
 * whose options are among them, or `blocked` or `failed` as for any brewer; never `done`, since
 * only a person's answer chooses. Each of the `verdicts`, the choices whose recipe has a verdict
 * step, is added to the question's options when it lacks it, so a person can always choose it.
 * With `outside`, its outside questions are held to those bounds, and the question carries them.
 * The question says where each option of `origins` comes from, its options staying recipe names.
 */
export const recipeChoiceOutDocOf = (
  choices: readonly string[],
  verdicts: readonly string[] = [],
  outside?: OutsideBounds,
  origins: ReadonlyMap<string, string> = new Map(),
): z.ZodType<OutDocFrontmatter> =>
  Contract.superRefine((doc, ctx) => {
    if (doc.status === 'done') {
      ctx.addIssue({
        code: 'custom',
        message: 'Must be needs_input: a person chooses the recipe by answering its question',
        path: ['status'],
      });
      return;
    }
    if (doc.status !== 'needs_input') return;
    if (outside !== undefined) {
      for (const problem of outsideProblems(doc.outside ?? [], outside)) {
        ctx.addIssue({ code: 'custom', ...problem });
      }
    }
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
          questions: doc.questions.map((question) => {
            const options = [
              ...question.options,
              ...verdicts.filter((v) => !question.options.includes(v)),
            ];
            const from = options.flatMap((option) => origins.get(option) ?? []);
            return {
              ...question,
              q: from.length === 0 ? question.q : `${question.q} (${from.join(', ')})`,
              options,
              ...(doc.outside?.length ? { outside: doc.outside } : {}),
            };
          }),
        }
      : doc,
  );
