// Brewer frontmatter: a reusable agent role. docs/design/recipes/brewers.md owns each field.

import { HouseYeastSetting } from './house-yeast.ts';
import { LensName, PathSafeId } from './ids.ts';
import { lineOf } from './out-doc.ts';
import {
  BrewerAllowedTool,
  BrewerDeniedTool,
  Duration,
  Effort,
  ModelLevel,
  neverGiven,
  RelativePath,
} from './primitives.ts';
import { NonEmpty } from './step-outcome.ts';
import { z } from './zod.ts';

const Count = z.int().positive();

/** A camelCase name: a `{variable}` in the prompt, or a declared field. */
const Identifier = z.string().regex(/^[a-z][A-Za-z0-9]*$/, 'Must be a camelCase name');

/** An out-doc schema's name: a camelCase name, or a built-in name with a dash. */
const SchemaName = z
  .string()
  .regex(
    /^(?:[a-z][A-Za-z0-9]*|stocktake-plan|threat-model)$/,
    'Must be a camelCase name, stocktake-plan or threat-model',
  );

// What each source holds, and when it is left out, is on the brewers page.
const source =
  /^(?:order|repositories|recipes|sub-order-lines|sub-order-most-lines|earlier-sections|plan|plan-entry|plan-lenses|first-plan-lines|release|checks|test-line|test-changed|older-tests|learnings|orders|open-pull-requests|earlier-findings|changed-files|stocktake-findings|docs-part|hunters|outside-questions|outside-answers|step:(.+)|group:(.+)|file:(.+)|lens:(.+))$/;

const Input = z.strictObject({
  name: Identifier,
  from: z
    .string()
    .regex(
      source,
      'Must be "order", "repositories", "recipes", "sub-order-lines", "sub-order-most-lines", "earlier-sections", "earlier-findings", "changed-files", "stocktake-findings", "docs-part", "hunters", "outside-questions", "outside-answers", "plan-lenses", "first-plan-lines", "plan", "plan-entry", "release", "checks", "test-line", "test-changed", "older-tests", "learnings", "orders", "open-pull-requests", "step:<step id>", "group:<group step id>", "file:<path in the repository>" or "lens:<folder>/<lens name>"',
    )
    .refine((from) => {
      const [, step, group, file, lens] = source.exec(from) ?? [];
      const id = step ?? group;
      if (id !== undefined) return PathSafeId.safeParse(id).success;
      // Several lenses joined by commas are one input, as a Taster step's lenses are: no lens name
      // holds a comma.
      if (lens !== undefined)
        return lens.split(',').every((each) => LensName.safeParse(each).success);
      return file === undefined || RelativePath.safeParse(file).success;
    }, 'Must name a path-safe step id, lenses as diff/<name> or plan/<name>, joined by commas, or a relative path'),
  // Untrusted input goes between per-prompt nonce tags, as data. Every source is
  // untrusted for now: out docs of earlier steps read the order, so they carry its text.
  trusted: z
    .literal(false, 'Every input is untrusted for now (brewers-and-recipes §1.1)')
    .default(false),
});

// Names that would undo the brewer's minimal environment, its sandbox or its credentials, in any
// case. The runner applies its own variables last, which is the real guarantee; this list only
// catches mistakes when the brewer is loaded.
const reservedEnv =
  /^(?:(?:node|npm_config|anthropic|claude|git|ssh|ld|dyld)_.*|path|pathext|comspec|systemroot|home|userprofile|appdata|bash_env|env|.*_proxy)$/i;

// The GitHub tokens, in any case: a push could carry one, and Foedrum never holds one.
const gitHubToken = /^(?:gh|github)(?:_enterprise)?_token$/i;

/** Whether `name` is a GitHub token variable, which no agent may set. */
export const isGitHubTokenName = (name: string): boolean => gitHubToken.test(name);

/** Whether the runner forces `name` on a brewer or a push could carry it: no agent may set it. */
export const isRunnerEnvName = (name: string): boolean =>
  reservedEnv.test(name) || gitHubToken.test(name);

const EnvName = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'Must be letters, digits and "_", not starting with a digit')
  .refine((name) => !reservedEnv.test(name), 'Reserved: the brewer runner sets this variable')
  .refine((name) => !gitHubToken.test(name), 'Reserved: a GitHub token, which a push could carry');

const Guard = z.enum([
  'requiresOutDoc',
  'requiresCommits',
  'testsNotRemoved',
  'testsUnchanged',
  'scope',
  'diffLimits',
  // The attempt's commits change the test map only: the Maltster's.
  'testMapOnly',
  // The attempt's commits change documentation only: the docs step's.
  'docsOnly',
]);

/** The most values a field that is a fixed list names, and the longest one. */
const MOST_FIELD_VALUES = 50;
const MAX_FIELD_VALUE = 100;

const fieldValue = lineOf(MAX_FIELD_VALUE);

/**
 * One field a brewer declares for its out doc (`output.fields`): a fixed list of values, a number or
 * yes/no, never free text. One with a `default` may be left out of the out doc; any other is
 * required.
 */
const FieldDeclaration = z
  .discriminatedUnion('type', [
    z.strictObject({
      type: z.literal('enum'),
      values: z
        .array(fieldValue)
        .min(1)
        .max(MOST_FIELD_VALUES)
        .refine(
          (values) => new Set(values).size === values.length,
          'Each value may be listed once',
        ),
      default: fieldValue.exactOptional(),
    }),
    z.strictObject({ type: z.literal('number'), default: z.number().exactOptional() }),
    z.strictObject({ type: z.literal('boolean'), default: z.boolean().exactOptional() }),
  ])
  .superRefine((field, ctx) => {
    if (
      field.type === 'enum' &&
      field.default !== undefined &&
      !field.values.includes(field.default)
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'The default must be one of the values',
        path: ['default'],
      });
    }
  });
export type FieldDeclaration = z.infer<typeof FieldDeclaration>;

const FieldDeclarations = z.record(Identifier, FieldDeclaration);
export type FieldDeclarations = z.infer<typeof FieldDeclarations>;

// `setup` is not a brewer field: it depends on the repository, so it is in foedrum.jsonc.
const shared = {
  name: PathSafeId,
  description: NonEmpty,
  version: Count,
  doneWhen: NonEmpty.optional(),
  inputs: z
    .array(Input)
    .default([])
    .refine(
      (inputs) => new Set(inputs.map((input) => input.name)).size === inputs.length,
      'Each input name may be used once',
    ),
  houseYeast: HouseYeastSetting.default(false),
  toolbox: NonEmpty.optional(),
  output: z.strictObject({
    doc: PathSafeId,
    schema: SchemaName,
    fields: FieldDeclarations.exactOptional(),
  }),
  produces: z.enum(['commits', 'report', 'comment', 'none']),
  // Role-level tools only; the repository adds its toolchain commands.
  tools: z.strictObject({
    allow: z.array(BrewerAllowedTool),
    deny: z.array(BrewerDeniedTool).default([]),
  }),
  skills: z.array(NonEmpty).default([]),
  mcp: z.array(NonEmpty).default([]),
  context: z.enum(['lean', 'repo']).default('lean'),
  env: z
    .record(EnvName, z.string())
    .default({})
    .refine(
      (env) =>
        new Set(Object.keys(env).map((name) => name.toUpperCase())).size ===
        Object.keys(env).length,
      'Each name may be used once, in any case: Windows does not tell them apart',
    ),
  deadline: Duration,
  maxTurns: Count.optional(),
  // A hung process: no line from the agent's stream for `minutes`. The agent's own stop at
  // `maxTurns` is the only turn limit.
  stall: z.strictObject({ minutes: Count }).optional(),
  maxAttempts: Count,
  // The helper's alone: a recipe's step names them for every other brewer.
  model: ModelLevel.optional(),
  effort: Effort.optional(),
  // What a retry after a failure does; an answer resumes the session that asked either way.
  retryMode: z.enum(['resume', 'fresh']).default('fresh'),
  maxDenials: Count.optional(),
  // Once a session that committed ends done, the runner runs the repository's quick checks and
  // sends a failure back to the same session once.
  checksBeforeEnd: z.literal(true).optional(),
  guards: z
    .array(Guard)
    .default([])
    .refine((guards) => new Set(guards).size === guards.length, 'Each guard may be listed once'),
};

export const BrewerFrontmatter = z
  .discriminatedUnion('access', [
    z.strictObject({
      access: z.literal('read'),
      tree: z.enum(['task', 'integration', 'checkout', 'scratch']),
      ...shared,
    }),
    z.strictObject({
      access: z.literal('write'),
      // A fresh checkout is read-only.
      tree: z.enum(['task', 'integration', 'scratch']),
      git: z.strictObject({ commit: z.boolean() }).default({ commit: false }),
      ...shared,
    }),
  ])
  .superRefine((brewer, ctx) => {
    const commits = brewer.access === 'write' && brewer.git.commit;
    if (brewer.produces === 'commits' && !commits) {
      ctx.addIssue({
        code: 'custom',
        message: 'A brewer that produces commits needs write access and git.commit',
        path: ['produces'],
      });
    }
    if (brewer.guards.includes('requiresCommits') && brewer.produces !== 'commits') {
      ctx.addIssue({
        code: 'custom',
        message: 'requiresCommits needs a brewer that produces commits',
        path: ['guards'],
      });
    }
    for (const key of ['model', 'effort'] as const) {
      if (brewer[key] === undefined || brewer.name === 'helper') continue;
      ctx.addIssue({
        code: 'custom',
        message: `${key} is read of the brewer helper alone: a recipe's step names it for "${brewer.name}"`,
        path: [key],
      });
    }
    brewer.tools.allow.forEach((rule, index) => {
      const never = neverGiven(rule);
      if (never === undefined) return;
      ctx.addIssue({
        code: 'custom',
        message: `The brewer "${brewer.name}" allows "${rule}", which its session never has: ${never.why} (${never.flag})`,
        path: ['tools', 'allow', index],
      });
    });
  });
export type BrewerFrontmatter = z.infer<typeof BrewerFrontmatter>;
