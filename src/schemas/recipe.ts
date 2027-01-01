// Recipes: brewers, checks and actions in order, with loops (docs/design/recipes/recipes.md).

import { HouseYeastSetting } from './house-yeast.ts';
import { LensName, PathSafeId } from './ids.ts';
import { Effort, ModelLevel } from './models.ts';
import { CheckName, CommandObject, Duration } from './primitives.ts';
import { NonEmpty } from './step-outcome.ts';
import { z } from './zod.ts';

/**
 * The most checks any sub-order's `doneWhen` lists: the sub-issue GitHub opens for a sub-order takes at
 * most 65,536 characters, and 50 checks of 200 characters still fit when escaping makes each five times longer.
 */
export const MOST_DONE_WHEN_CHECKS = 50;

/** A step id: a file name on the state branch; `recipe` names the recipe's settings. */
const StepId = PathSafeId.refine(
  (id) => id !== 'recipe',
  '"recipe" is reserved: expressions read the recipe settings through it',
);

// `<step>.<field>`, optionally compared with a quoted value: `tasting.verdict != 'approve'`. A
// field may hold a `-`: a Watchman's fields are its recipe's to name, as `supply-chain`.
const expression =
  /^([a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?)\.([A-Za-z][A-Za-z0-9-]*)(?:\s*(==|!=)\s*'([^'\r\n]*)')?$/;

/** An expression's parts: what it reads, and the value it compares that with, if any. */
export interface ExpressionParts {
  /** The step it reads, or `recipe` for the recipe's settings. */
  step: string;
  field: string;
  compare?: { op: '==' | '!='; value: string };
}

/** The parts of an expression the schema accepted, or `undefined` for any other text. */
export function readExpression(text: string): ExpressionParts | undefined {
  const [, step, field, op, value] = expression.exec(text) ?? [];
  if (step === undefined || field === undefined) return undefined;
  if (op !== '==' && op !== '!=') return { step, field };
  return { step, field, compare: { op, value: value ?? '' } };
}

const Expression = z
  .string()
  .regex(
    expression,
    'Must be <step>.<field>, optionally followed by == or != and a value in single quotes',
  );

/** Back to an earlier step, at most `maxRounds` times; after that the batch becomes Stuck. */
const Route = z.strictObject({ goto: StepId, maxRounds: z.int().positive() });

/** A blocking step's findings route: one round back when `maxRounds` is left out. */
const BlockedRoute = z.strictObject({
  goto: StepId,
  maxRounds: z.int().positive().default(1),
});

const when = Expression.optional().describe('Run the step only when this expression is true');

/** A person's choice that schedules a step of its own. */
export const ChosenBy = z.enum(['lauter']);
export type ChosenBy = z.infer<typeof ChosenBy>;

const CHOSEN_INTERACTIVE = 'Only an interactive step is chosen by a person';

/** The longest prompt of an interactive step, in UTF-16 units: about 4 KiB. */
const MAX_PROMPT_LENGTH = 4096;

const BrewerStep = z
  .strictObject({
    id: StepId.optional().describe('Defaults to the brewer name'),
    brewer: PathSafeId,
    when,
    lens: LensName.optional().describe(
      'Taster (out doc schema tasting), required unless lenses names several, or Stocktaker (stocktaking): the lens that sets the focus, diff/<name> or plan/<name> for a Taster, one diff/<name> for a Stocktaker',
    ),
    lenses: z
      .array(LensName)
      .min(2)
      .refine((lenses) => new Set(lenses).size === lenses.length, 'Each lens may be named once')
      .optional()
      .describe(
        'Taster only, instead of lens: two or more lenses of one folder that one Taster reviews through together, in one attempt and one out doc whose findings each name their lens',
      ),
    classes: z
      .array(NonEmpty)
      .min(1)
      .optional()
      .describe(
        'Stocktaker only: the attack classes of its lens that the step hunts, each a bold heading under "## Look for", named once; left out, the step reads its whole lens',
      ),
    blocking: z
      .boolean()
      .optional()
      .describe(
        'Taster: a changes verdict blocks the step; Brett: surviving mutants block the verdict',
      ),
    // Only findings are routed: an environment, divergence or unchanged blocker makes the batch Stuck, but a blend's unchanged whose merge was concluded already succeeds.
    onBlocked: z.strictObject({ findings: BlockedRoute }).optional(),
    onlyWhenSent: z
      .literal(true)
      .optional()
      .describe(
        "Runs only when a route sends the batch to it, as a conflict route sends it to the Blender's step, and is passed over in the normal order",
      ),
    onFindings: Route.optional().describe(
      "A Taster's step on its own: where its findings send the batch back, and how often",
    ),
    everyRound: z
      .boolean()
      .optional()
      .describe(
        "A Taster's step in a parallel group with onFindings: runs again after every round back, whatever it found; the group's other children run again only when they found something",
      ),
    onSendBack: Route.optional().describe(
      "A panel's step (out doc schema pilotPanel), required there: where an answer that wants more trials or a rebrew sends the batch back, and how often",
    ),
    deadline: Duration.optional().describe("Overrides the brewer's deadline"),
    houseYeast: HouseYeastSetting.optional().describe(
      "Overrides the brewer's houseYeast: the house-yeast rules that match the change (true), only those whose scope is every file (everywhere), or none (false)",
    ),
    doneWhenChecks: z
      .int()
      .positive()
      .optional()
      .describe(
        "A step whose brewer writes a plan only: the most checks a sub-order's doneWhen lists, which the recipe loader refuses past 50, the ceiling that holds when it is not set; more mean the sub-order is too big",
      ),
    outsideQuestions: z
      .int()
      .positive()
      .optional()
      .describe(
        'A step that chooses the recipe (out doc schema recipeChoice) only: the most outside questions its out doc lists for the Hop scout; none when it is not set',
      ),
    // Required on every brewer step: the recipe loader refuses a step without one, naming the step
    // and the field, which a union of step kinds cannot.
    model: ModelLevel.optional().describe(
      'Required: the model level the step runs on, which models.jsonc translates for the agent; every brewer step names one, and a brewer file none',
    ),
    effort: Effort.optional().describe(
      'Required: how hard the step thinks, which models.jsonc translates for the agent; every brewer step names one, and a brewer file none',
    ),
    agent: PathSafeId.optional().describe(
      "The agent of models.jsonc the step runs on; left out, foedrum.jsonc's",
    ),
    interactive: z
      .literal(true)
      .optional()
      .describe("Runs as a person's session in `foedrum brew`'s terminal; needs a prompt"),
    prompt: z
      .string()
      .min(1)
      .max(MAX_PROMPT_LENGTH)
      .optional()
      .describe("An interactive step's first message to its session"),
    chosenBy: ChosenBy.optional().describe(
      "Only a person's choice of this option schedules the step, and no step continues to it; for an interactive step",
    ),
    chooses: z
      .enum(['recipe', 'proposals', 'verdict'])
      .optional()
      .describe(
        "The answer to the step's question chooses the batch's recipe (`recipe`, for a brewer whose out doc schema is recipeChoice), accepts proposals by their numbers (`proposals`, for learningList) or closes a bug report or brews it anyway (`verdict`, for infectionVerdict); required there",
      ),
  })
  .refine(({ lens, lenses }) => lens === undefined || lenses === undefined, {
    message: 'Name "lens" or "lenses", not both',
    path: ['lenses'],
  })
  .refine(
    (step) => (step.interactive === undefined) === (step.prompt === undefined),
    'An interactive step needs a prompt, and only an interactive step has one',
  )
  .refine((step) => step.chosenBy === undefined || step.interactive === true, CHOSEN_INTERACTIVE);

/** A named check, or in a Brewery's own recipe a literal command. */
const CheckRef = z.union([CheckName, CommandObject]);
export type CheckRef = z.infer<typeof CheckRef>;

const checkLabel = (check: CheckRef): string => (typeof check === 'string' ? check : check.run);

const CheckStep = z.strictObject({
  id: StepId,
  check: z
    .union([CheckRef, z.array(CheckRef).min(1)])
    .refine(
      (check) => !Array.isArray(check) || new Set(check.map(checkLabel)).size === check.length,
      'Each check may be listed once',
    ),
  expect: z.literal('pass').default('pass'),
  of: StepId.optional().describe(
    'The survey whose test map this check reads against one run: a step whose brewer answers with the out doc schema "survey"',
  ),
  when,
  onFail: Route.optional(),
  onConflict: Route.optional().describe(
    "The step that merges the base: where a conflict at its base merge sends the batch, and how often, apart from onFail's rounds",
  ),
  deadline: Duration.optional(),
});

/** The check that measures a change to text a model reads, in place of a repository's commands. */
export const MEASURE_TEXT = 'measureText';

/**
 * The check that runs the system of a proven Dependabot bump, as the repository's `systemRun` says:
 * a claimed pull request only, in place of a repository's checks.
 */
export const SYSTEM_RUN = 'systemRun';

/**
 * A check whose commands Foedrum owns: it measures the batch's change to text a model reads with
 * the tasting comparison, or ends the batch when it changed more than text; or it runs the system.
 */
const OwnCheckStep = z.strictObject({
  id: StepId,
  check: z.enum([MEASURE_TEXT, SYSTEM_RUN]),
  when,
  onFail: Route.optional(),
  deadline: Duration.optional(),
});

/** A red proof reads the structured test report, so it only runs the `test` check. */
const RedProofStep = z.strictObject({
  id: StepId,
  check: z.literal('test'),
  expect: z.literal('fail'),
  of: StepId.describe('The step whose committed tests must fail'),
  when,
  onFail: Route.optional(),
  deadline: Duration.optional(),
});

/** Proves each rule of the list an earlier step asks, before that list is asked. */
const ProveStep = z.strictObject({
  id: StepId,
  prove: StepId.describe(
    'The earlier step that chooses proposals: each rule of its list is proved before the list is asked',
  ),
  when,
});

const ParallelStep = z.strictObject({
  id: StepId,
  parallel: z.array(BrewerStep).min(1).describe('Brewers that run side by side'),
  onFindings: Route.optional().describe(
    "Where its Tasters' findings send the batch back once every child ended, and how often, the rounds shared by its children",
  ),
  when,
});

const LoopStep = z.strictObject({
  id: StepId,
  loop: z.strictObject({
    maxRounds: z.int().positive(),
    until: Expression,
    get steps(): z.ZodArray<typeof Step> {
      return z.array(Step).min(1);
    },
  }),
  onExhausted: z.literal('stuck').default('stuck'),
  when,
});

const GateStep = z.strictObject({ id: StepId, gate: z.literal('human'), when, deadline: Duration });

const ActionStep = z.strictObject({
  id: StepId.optional().describe('Defaults to the action name in kebab case'),
  action: z.enum([
    'openPullRequest',
    'comment',
    'label',
    'blend',
    'archive',
    'deleteArchives',
    'deleteTemporary',
    'writeLearnings',
    'writeReport',
    'writeFindings',
  ]),
  olderThan: Duration.optional().describe(
    'deleteArchives and deleteTemporary only: how old what the step deletes is',
  ),
  when,
  onPullRequestFail: Route.optional().describe(
    'openPullRequest only: where a failing check on the open pull request sends the batch, and how often',
  ),
  onConflict: Route.optional().describe(
    "openPullRequest only: where the open pull request's conflict with its base sends the batch, and how often, apart from onPullRequestFail's rounds",
  ),
});

const FanOutStep = z.strictObject({
  id: StepId,
  fanOut: z.strictObject({
    recipe: PathSafeId.optional().describe('The recipe of every sub-order; the router picks one'),
    approval: z.boolean().default(true).describe('Brew only after /foedrum approve'),
    bottling: z.enum(['perSubOrder', 'perRepo', 'manual']).default('perSubOrder'),
  }),
  when,
});

/** Whether `input` is a `session` step: no step kind, so it is refused with the step to write. */
const retiredSession = (input: unknown): boolean =>
  typeof input === 'object' && input !== null && 'session' in input;

/** Whether `input` is a step chosen by a person that is not interactive, which is refused. */
const unchosen = (input: unknown): boolean =>
  typeof input === 'object' &&
  input !== null &&
  'chosenBy' in input &&
  !('interactive' in input && input.interactive === true);

/** Whether `input` is a brewer step whose `lens`, or one of its `lenses`, is no `diff/` or `plan/` name. */
function unfolderedLens(input: unknown): boolean {
  if (typeof input !== 'object' || input === null || !('brewer' in input)) return false;
  const lens = 'lens' in input ? [input.lens] : [];
  const lenses = 'lenses' in input && Array.isArray(input.lenses) ? input.lenses : [];
  return [...lens, ...lenses].some((name) => !LensName.safeParse(name).success);
}

export const Step = z
  .xor(
    [
      BrewerStep,
      CheckStep,
      OwnCheckStep,
      RedProofStep,
      ParallelStep,
      LoopStep,
      GateStep,
      ActionStep,
      FanOutStep,
      ProveStep,
    ],
    {
      error: (issue) => {
        if (retiredSession(issue.input)) {
          return 'The session step is gone: write a brewer step with "interactive": true and a "prompt"';
        }
        if (unchosen(issue.input)) return CHOSEN_INTERACTIVE;
        return unfolderedLens(issue.input)
          ? 'A "lens", and each of "lenses", must be diff/<name> or plan/<name>'
          : undefined;
      },
    },
  )
  .meta({
    id: 'step',
    description: 'Exactly one of brewer, check, parallel, loop, gate, action, fanOut or prove',
  });
export type Step = z.infer<typeof Step>;

export type StepKind =
  'brewer' | 'check' | 'parallel' | 'loop' | 'gate' | 'action' | 'fanOut' | 'prove';

/** The kind of a step: the one field that says what it does. */
export function stepKind(step: Step): StepKind {
  if ('brewer' in step) return 'brewer';
  if ('check' in step) return 'check';
  if ('parallel' in step) return 'parallel';
  if ('loop' in step) return 'loop';
  if ('gate' in step) return 'gate';
  if ('action' in step) return 'action';
  if ('fanOut' in step) return 'fanOut';
  if ('prove' in step) return 'prove';
  const unknown: never = step;
  throw new Error(`Unknown step kind: ${JSON.stringify(unknown)}`);
}

/** The step's id; a brewer step defaults to its brewer, an action to its name in kebab case. */
export function stepId(step: Step): string {
  if (step.id !== undefined) return step.id;
  if ('brewer' in step) return step.brewer;
  if ('action' in step)
    return step.action.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
  throw new Error(`Step without an id: ${JSON.stringify(step)}`);
}

/** The brewer a step runs: a brewer step's own; none for other steps. */
export function stepBrewerName(step: Step): string | undefined {
  return 'brewer' in step ? step.brewer : undefined;
}

type Path = (string | number)[];

/** Every step with its path in the recipe, nested loop and parallel steps included. */
export function* walk(steps: readonly Step[], path: Path): Generator<{ step: Step; path: Path }> {
  for (const [index, step] of steps.entries()) {
    const at = [...path, index];
    yield { step, path: at };
    if ('loop' in step) yield* walk(step.loop.steps, [...at, 'loop', 'steps']);
    if ('parallel' in step) yield* walk(step.parallel, [...at, 'parallel']);
  }
}

/**
 * How a step refers to another: reads its result, goes back to it, proves its tests red, or proves
 * the rules of its list.
 */
type Reference = { id: string; path: Path; kind: 'read' | 'route' | 'proof' | 'prove' };

/** The step ids a step refers to, with the path of each reference within the step. */
function references(step: Step): Reference[] {
  const found: Reference[] = [];
  const read = (text: string | undefined, path: Path): void => {
    const id = text === undefined ? undefined : expression.exec(text)?.[1];
    if (id !== undefined && id !== 'recipe') found.push({ id, path, kind: 'read' });
  };
  read(step.when, ['when']);
  if ('loop' in step) read(step.loop.until, ['loop', 'until']);
  if ('of' in step && step.of !== undefined) {
    found.push({ id: step.of, path: ['of'], kind: 'proof' });
  }
  if ('prove' in step) found.push({ id: step.prove, path: ['prove'], kind: 'prove' });
  if ('onFail' in step && step.onFail) {
    found.push({ id: step.onFail.goto, path: ['onFail', 'goto'], kind: 'route' });
  }
  if ('onConflict' in step && step.onConflict) {
    found.push({ id: step.onConflict.goto, path: ['onConflict', 'goto'], kind: 'route' });
  }
  if ('onBlocked' in step && step.onBlocked) {
    const path = ['onBlocked', 'findings', 'goto'];
    found.push({ id: step.onBlocked.findings.goto, path, kind: 'route' });
  }
  if ('onFindings' in step && step.onFindings) {
    found.push({ id: step.onFindings.goto, path: ['onFindings', 'goto'], kind: 'route' });
  }
  if ('onSendBack' in step && step.onSendBack) {
    found.push({ id: step.onSendBack.goto, path: ['onSendBack', 'goto'], kind: 'route' });
  }
  if ('onPullRequestFail' in step && step.onPullRequestFail) {
    const path = ['onPullRequestFail', 'goto'];
    found.push({ id: step.onPullRequestFail.goto, path, kind: 'route' });
  }
  return found;
}

/** Where a step is: its position in walk order, the path of the list that holds it, and whether it is a prove step. */
type Place = { order: number; list: Path; proves: boolean };

const encloses = (outer: Path, inner: Path): boolean =>
  outer.length <= inner.length && outer.every((part, index) => inner[index] === part);

/** Why a reference from `from` to `to` is not allowed, or undefined when it is. */
function misplaced(kind: Reference['kind'], from: Place, to: Place): string | undefined {
  switch (kind) {
    case 'read':
      return undefined;
    case 'proof':
      return to.order < from.order
        ? undefined
        : 'A red proof reads the tests, and a survey check the test map, of an earlier step';
    case 'prove':
      return to.order < from.order
        ? undefined
        : 'A prove step proves the list of an earlier step, which is asked after it';
    case 'route':
      if (to.proves) {
        return 'A route never goes to a prove step: only the end of the list it proves schedules it';
      }
      return to.order < from.order && encloses(to.list, from.list)
        ? undefined
        : 'A route goes back to an earlier step at the same level or in an enclosing loop';
    default: {
      const unknown: never = kind;
      throw new Error(`Unknown reference kind: ${String(unknown)}`);
    }
  }
}

/**
 * What kind of work a recipe does: `mash` chooses a recipe or makes a plan and builds
 * nothing, `brew` builds. A type arrives with the first recipe that uses it.
 */
export const RecipeType = z.enum(['mash', 'brew']);
export type RecipeType = z.infer<typeof RecipeType>;

/** The longest line of a recipe's guidance, in code points. */
export const MAX_GUIDANCE_LINE = 300;

// One line: a line break would forge a line of the recipes input it is shown in.
const GuidanceLine = NonEmpty.max(MAX_GUIDANCE_LINE).regex(
  /^[^\r\n\u2028\u2029]*$/,
  'Must be one line',
);

/** When to choose a recipe, when not, and how it is best used: what a model choosing it reads. */
export const RecipeGuidance = z
  .strictObject({
    chooseWhen: GuidanceLine.describe('The orders the recipe is for'),
    notWhen: GuidanceLine.describe('The orders it is not for, and what to choose for them'),
    bestUsed: GuidanceLine.describe('How it is best used'),
  })
  .describe(
    'What a model choosing a recipe reads beside its description; required for every recipe offered as a choice, each one line of at most 300 characters',
  );
export type RecipeGuidance = z.infer<typeof RecipeGuidance>;

const RecipeFields = z.strictObject({
  $schema: z.string().optional().describe('The JSON Schema of this file, for editors'),
  name: PathSafeId,
  type: z
    .enum(RecipeType.options, {
      error: (issue) =>
        issue.input === undefined
          ? 'a recipe needs a "type": add "type": "mash" when it chooses a recipe or makes a plan and builds nothing, or "type": "brew" when it builds'
          : 'Must be "mash", for a recipe that chooses a recipe or makes a plan and builds nothing, or "brew", for one that builds',
    })
    .describe(
      'mash: chooses a recipe or makes a plan, and builds nothing; brew: builds. A sub-order runs a brew recipe',
    ),
  description: NonEmpty,
  guidance: RecipeGuidance.optional(),
  // Not recipe fields: refused by name, so a recipe that still has one says why.
  match: z
    .never({
      error:
        'a recipe has no "match" any more: remove it, an order is routed by its recipe:<name> label or by foedrum mash',
    })
    .optional(),
  budget: z
    .never({
      error:
        'a recipe has no "budget" any more: remove it, each step\'s deadline, stall limit and attempts bound the batch',
    })
    .optional(),
  // No default here: it defaults to true for recipes that write code, which depends on the
  // brewers the recipe uses, so the loader decides when it is absent.
  testFirst: z
    .boolean()
    .optional()
    .describe(
      'Gauger and red proof before Cellarman; default true for recipes that write code, and the router may switch it off',
    ),
  guest: z
    .boolean()
    .optional()
    .describe(
      'The recipe only reviews a pull request someone else wrote: its Tasters read the diff from its first step and need no findings route, since nothing in it writes, and no model is offered it as a choice',
    ),
  laterRoundAfter: Duration.optional().describe(
    'How long the newest push to a pull request must be quiet before serve starts its later round by itself, which it does only for a pull request Dependabot or a login in users opened; serve reads it from the recipe pullRequestRecipe names; 15m by default',
  ),
  concurrency: z
    .int()
    .min(1)
    .max(20)
    .optional()
    .describe(
      "How many of its batches may brew at once, never above the Brewery's concurrency; no limit of its own by default",
    ),
  houseYeastTokens: z
    .int()
    .positive()
    .optional()
    .describe(
      'The most tokens, at about four characters each, the house-yeast rules of one attempt take on a step whose houseYeast is "everywhere"; 600 by default',
    ),
  steps: z.array(Step).min(1),
});

/**
 * A recipe: step ids are unique, every goto, red proof and expression names a step, only the
 * openPullRequest action has an onPullRequestFail or, of the actions, an onConflict route, a route
 * goes back to an earlier step at the same level or in an enclosing loop, never to a prove step, and
 * a red proof reads an earlier step's tests.
 */
export const Recipe = RecipeFields.superRefine((recipe, ctx) => {
  const steps = [...walk(recipe.steps, ['steps'])];
  const places = new Map<string, Place>();
  for (const [order, { step, path }] of steps.entries()) {
    const id = stepId(step);
    if (id === 'recipe') {
      // A brewer named recipe, without an id of its own (StepId already rejects an explicit one).
      ctx.addIssue({
        code: 'custom',
        message: '"recipe" is reserved: give this step another id',
        path: [...path, 'id'],
      });
    } else if (places.has(id)) {
      ctx.addIssue({
        code: 'custom',
        message: `Step id "${id}" is used twice`,
        path: [...path, 'id'],
      });
    } else {
      places.set(id, { order, list: path.slice(0, -1), proves: 'prove' in step });
    }
  }
  for (const [order, { step, path }] of steps.entries()) {
    // The pull request the route is for is the one the openPullRequest action opens.
    if ('action' in step && step.onPullRequestFail && step.action !== 'openPullRequest') {
      ctx.addIssue({
        code: 'custom',
        message: 'Only the openPullRequest action has onPullRequestFail',
        path: [...path, 'onPullRequestFail'],
      });
      continue;
    }
    // Only the openPullRequest action has a pull request to conflict.
    if ('action' in step && step.onConflict && step.action !== 'openPullRequest') {
      ctx.addIssue({
        code: 'custom',
        message: "Only the openPullRequest action has onConflict, of its pull request's conflict",
        path: [...path, 'onConflict'],
      });
      continue;
    }
    const from = { order, list: path.slice(0, -1), proves: 'prove' in step };
    for (const reference of references(step)) {
      const to = places.get(reference.id);
      const problem =
        to === undefined
          ? `No step has the id "${reference.id}"`
          : misplaced(reference.kind, from, to);
      if (problem !== undefined) {
        ctx.addIssue({ code: 'custom', message: problem, path: [...path, ...reference.path] });
      }
    }
  }
});
export type Recipe = z.infer<typeof Recipe>;

/** A recipe Foedrum ships: language-independent, so its checks are names only. */
export const DefaultRecipe = Recipe.superRefine((recipe, ctx) => {
  for (const { step, path } of walk(recipe.steps, ['steps'])) {
    if (!('check' in step)) continue;
    const checks = Array.isArray(step.check) ? step.check : [step.check];
    if (checks.some((check) => typeof check !== 'string')) {
      ctx.addIssue({
        code: 'custom',
        message: 'A default recipe names its checks; a literal command is for Brewery recipes',
        path: [...path, 'check'],
      });
    }
  }
});
