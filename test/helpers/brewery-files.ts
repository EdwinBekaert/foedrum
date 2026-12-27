// Recipe and brewer files for the recipe loader's tests: a brewer with every required field, and
// a recipe of brewer steps, each changed by the fields given.

/** The text of `brewers/<name>.md`: a read-only brewer, with `fields` on top. */
export const brewerText = (name: string, fields: Record<string, unknown> = {}): string =>
  `---\n${JSON.stringify(
    {
      name,
      description: `The ${name}.`,
      version: 1,
      output: { doc: 'out.md', schema: 'outDoc' },
      produces: 'report',
      tools: { allow: ['read', 'search'] },
      access: 'read',
      tree: 'task',
      deadline: '30m',
      maxAttempts: 2,
      ...fields,
    },
    null,
    2,
  )}\n---\nDo the work of the ${name}.\n`;

/**
 * The file `brewers/<name>.md` of a read-only brewer, `fields` on top, with `body` as its
 * instructions when one is given.
 */
export const brewerFile = (
  name: string,
  fields: Record<string, unknown> = {},
  body?: string,
): { path: string; text: string } => {
  const text = brewerText(name, fields);
  return {
    path: `brewers/${name}.md`,
    text:
      body === undefined ? text : text.replace(`Do the work of the ${name}.\n`, () => `${body}\n`),
  };
};

/** The file `brewers/<name>.md` of a brewer that commits in its task's worktree, `fields` on top. */
export const writerFile = (
  name: string,
  fields: Record<string, unknown> = {},
): { path: string; text: string } => ({
  path: `brewers/${name}.md`,
  text: brewerText(name, {
    access: 'write',
    tree: 'task',
    git: { commit: true },
    produces: 'commits',
    ...fields,
  }),
});

/** Guidance for a test recipe: every recipe offered as a choice carries some. */
export const testGuidance = {
  chooseWhen: 'An order a test brews',
  notWhen: 'An order no test brews',
  bestUsed: 'In a test',
};

/**
 * `steps` with a model level and an effort on every brewer step that names neither, its own kept,
 * in a parallel group too: every brewer step names both.
 */
export const withStepLevels = (steps: readonly unknown[]): unknown[] =>
  steps.map((step) => {
    if (typeof step !== 'object' || step === null) return step;
    const { parallel } = step as { parallel?: unknown };
    if (Array.isArray(parallel)) return { ...step, parallel: withStepLevels(parallel) };
    return 'brewer' in step ? { model: 'standard', effort: 'moderate', ...step } : step;
  });

/**
 * The text of `recipes/<name>.jsonc`, with a comment and guidance, as a Brewery writes it, every
 * brewer step on `standard` at `moderate` unless it names its own.
 */
export const recipeText = (
  name: string,
  steps: readonly unknown[],
  fields: Record<string, unknown> = {},
): string =>
  `// The ${name} recipe.\n${JSON.stringify({ name, type: 'brew', description: `The ${name}.`, guidance: testGuidance, steps: withStepLevels(steps), ...fields }, null, 2)}\n`;

/** The file `recipes/<name>.jsonc` of `steps`, `fields` on top. */
export const recipeFile = (
  name: string,
  steps: readonly unknown[],
  fields: Record<string, unknown> = {},
): { path: string; text: string } => ({
  path: `recipes/${name}.jsonc`,
  text: recipeText(name, steps, fields),
});
