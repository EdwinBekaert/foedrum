// The plan out doc: an order broken into sub-orders, one repository each, with what each
// touches, how they depend on each other, and the recipe each should run with.

import { forAPerson, inClaudeFolder, ownFoldersNamed } from './claude-folder.ts';
import {
  Dependency,
  hasCycle,
  MOST_PLAN_DEPENDENCIES,
  MOST_SUB_ORDERS,
  MOST_TOUCHES,
  PlanId,
  Repo,
} from './events.ts';
import { PathSafeId } from './ids.ts';
import { lineOf, outDocFrontmatter } from './out-doc.ts';
import { RelativePath } from './primitives.ts';
import { MOST_DONE_WHEN_CHECKS } from './recipe.ts';
import { SourceAddresses } from './scouting.ts';
import { z } from './zod.ts';

/** The name of a plan's out doc schema (`output.schema`). */
export const PLAN = 'plan';

/** The most other cuts a plan lists. */
export const MOST_ALTERNATIVES = 10;

/** The longest sub-order title, the longest of every other line of a plan, and the longest path. */
export const MAX_TITLE = 120;
export const MAX_PLAN_LINE = 300;
export const MAX_TOUCH_PATH = 300;

/** The longest check of a sub-order's `doneWhen`; how many it lists has no most unless its step sets one. */
export const MAX_CHECK = 200;

// One line, so the plan comment stays within GitHub's length.
const line = lineOf(MAX_PLAN_LINE);

// A list, so a planner never squeezes its checks into one clipped line, nor drops one to make room.
const DoneWhen = z
  .array(
    lineOf(
      MAX_CHECK,
      `Too long: a check is at most ${MAX_CHECK} characters. Write one check per entry, and keep each short`,
    ),
  )
  .min(1);

// A plan stored before `doneWhen` was a list holds it as one line of a plan's length: it reads as
// a single check. The store holds only plans their schema took, so it reads each check as any
// plan line.
const StoredDoneWhen = z.union([z.array(line).min(1), line.transform((check) => [check])]);

/** The most facts a sub-order lists. */
const MOST_FACTS = 10;

/** What a sub-order's brewers need of what was looked up outside, with the addresses it rests on. */
const Fact = z.strictObject({ fact: line, sources: SourceAddresses });

/** A path a sub-order expects to change, `new` when it does not exist yet. */
export const Touch = z.strictObject({
  path: RelativePath.max(MAX_TOUCH_PATH),
  new: z.literal(true).exactOptional(),
});
export type Touch = z.infer<typeof Touch>;

/** A sub-order of the plan waits for another's code, its release or its branch, as `Dependency` does. */
export const PlanDependency = z.strictObject({ on: PlanId, kind: Dependency.shape.kind });
export type PlanDependency = z.infer<typeof PlanDependency>;

/** A plan's sub-order whose `doneWhen` reads as `doneWhen` does: as a brewer writes it, or as stored. */
const subOrderOf = (doneWhen: z.ZodType<string[], unknown>) =>
  z
    .strictObject({
      id: PlanId,
      title: lineOf(MAX_TITLE),
      repo: Repo,
      // An estimate, with no cap: the sizing lens and the gate judge it.
      size: z.strictObject({ lines: z.int().positive(), mechanism: line }),
      doneWhen,
      touches: z.array(Touch).min(1).max(MOST_TOUCHES),
      dependencies: z.array(PlanDependency).default([]),
      // What it needs of the other sub-orders, and what they can build on once it is merged.
      takes: line.exactOptional(),
      handsOn: line.exactOptional(),
      recipe: PathSafeId,
      why: line,
      // Off only with a reason; left out, the recipe's own holds.
      testFirst: z.literal(false).exactOptional(),
      testFirstOff: line.exactOptional(),
      // What outside input it lets in and what that reaches, as the Brewmaster read it.
      securityMark: line.exactOptional(),
      facts: z.array(Fact).max(MOST_FACTS).exactOptional(),
      ready: z.boolean(),
      refinement: line.exactOptional(),
    })
    .superRefine((subOrder, ctx) => {
      if (subOrder.testFirst === false && subOrder.testFirstOff === undefined) {
        ctx.addIssue({
          code: 'custom',
          message: 'testFirst false needs the reason',
          path: ['testFirstOff'],
        });
      }
      if (subOrder.testFirst === false && subOrder.securityMark !== undefined) {
        ctx.addIssue({
          code: 'custom',
          message: 'A sub-order with a securityMark keeps test-first on: not testFirst false',
          path: ['testFirst'],
        });
      }
      // A change under an agent's own folder is the plan's own entry for a person: no brewed
      // sub-order touches it.
      const paths = subOrder.touches.map(({ path }) => path);
      if (!forAPerson(paths) && paths.some(inClaudeFolder)) {
        ctx.addIssue({
          code: 'custom',
          message: `A change under ${ownFoldersNamed()} is its own sub-order for a person, which no brewer builds: touch nothing else in it`,
          path: ['touches'],
        });
      }
      if (!subOrder.ready && subOrder.refinement === undefined) {
        ctx.addIssue({
          code: 'custom',
          message: 'ready false needs the reason it needs refining',
          path: ['refinement'],
        });
      }
    });

export const PlannedSubOrder = subOrderOf(DoneWhen);
export type PlannedSubOrder = z.infer<typeof PlannedSubOrder>;

/** Whether the plan's entry touches only an agent's own folder: it is a person's, never brewed. */
export const isPersons = ({ touches }: Pick<PlannedSubOrder, 'touches'>): boolean =>
  forAPerson(touches.map(({ path }) => path));

/** Other cuts considered, each with why not, and why this one. */
export const PlanAlternatives = z.strictObject({
  considered: z
    .array(z.strictObject({ cut: line, whyNot: line }))
    .min(1)
    .max(MOST_ALTERNATIVES),
  whyThis: line,
});
export type PlanAlternatives = z.infer<typeof PlanAlternatives>;

const planKeysOf = (subOrder: z.ZodType<PlannedSubOrder, unknown>) => ({
  subOrders: z.array(subOrder).max(MOST_SUB_ORDERS).exactOptional(),
  alternatives: PlanAlternatives.exactOptional(),
});
const planKeys = planKeysOf(PlannedSubOrder);

/** What the rules of a plan read of an out doc: its status and its sub-orders. */
interface PlanDoc {
  status: string;
  subOrders?: readonly PlannedSubOrder[] | undefined;
}

const checkPlan = (doc: PlanDoc, ctx: z.RefinementCtx): void => {
  const { subOrders = [] } = doc;
  if (doc.status === 'done' && subOrders.length === 0) {
    ctx.addIssue({ code: 'custom', message: 'A done plan has sub-orders', path: ['subOrders'] });
    return;
  }
  checkOrders(doc, ctx);
};

/** Where an out doc lists its sub-orders: entry `i` of `list`, under the keys of `within`. */
interface Listed {
  list: string;
  within: readonly string[];
}

const AS_SUB_ORDERS: Listed = { list: 'subOrders', within: [] };

/** The rules of a plan's sub-orders among themselves: unique ids, and dependencies that can be met. */
export const checkOrders = (doc: PlanDoc, ctx: z.RefinementCtx, where = AS_SUB_ORDERS): void => {
  const { subOrders = [] } = doc;
  const { list, within } = where;
  const ids = new Set<string>();
  subOrders.forEach(({ id }, at) => {
    if (ids.has(id)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Must be unique',
        path: [list, at, ...within, 'id'],
      });
    }
    ids.add(id);
  });
  const waits = subOrders.flatMap(({ id, dependencies }, at) =>
    dependencies.map(({ on, kind }, each) => ({ subOrder: id, blockedBy: on, kind, at, each })),
  );
  if (waits.length > MOST_PLAN_DEPENDENCIES) {
    ctx.addIssue({
      code: 'custom',
      message: `Must have at most ${MOST_PLAN_DEPENDENCIES} dependencies in all`,
      path: [list],
    });
    return;
  }
  // A person's entry never gets a batch or a pull request, so a brewed sub-order that waits for one
  // would wait forever.
  const persons = new Set(subOrders.filter(isPersons).map(({ id }) => id));
  const named = new Set<string>();
  for (const { subOrder, blockedBy, kind, at, each } of waits) {
    // A NUL is in no id, so no two pairs share a key.
    const pair = `${subOrder}\0${blockedBy}`;
    const message =
      blockedBy === subOrder
        ? 'Must not be the sub-order itself'
        : !ids.has(blockedBy)
          ? 'Must be the id of a sub-order of this plan'
          : named.has(pair)
            ? 'Must not be named twice'
            : persons.has(blockedBy) && !persons.has(subOrder)
              ? `Must not be a sub-order for a person (it touches only ${ownFoldersNamed()}): no brewer builds it, so this sub-order would wait for it forever`
              : kind === 'branch' && !persons.has(subOrder)
                ? "Only a person's entry may wait for a branch: a brewed sub-order starts from merged code"
                : undefined;
    named.add(pair);
    if (message === undefined) continue;
    const path = [list, at, ...within, 'dependencies', each, 'on'];
    ctx.addIssue({ code: 'custom', message, path });
  }
  if (hasCycle(waits)) {
    ctx.addIssue({
      code: 'custom',
      message: 'Must not form a cycle: those sub-orders would wait for each other forever',
      path: [list],
    });
  }
};

/**
 * A plan's out doc: the contract's, with its sub-orders and alternatives on every status, so a
 * `needs_input` plan reads without them; a `done` needs its sub-orders.
 */
export const PlanOutDoc = outDocFrontmatter(planKeys).superRefine(checkPlan);
export type PlanOutDoc = z.infer<typeof PlanOutDoc>;

/**
 * The recipes of type `brew` of one repository, or why its files give none; undefined where the
 * step lists one list for them all.
 */
export type RecipesOf = (repo: string) => readonly string[] | { broken: string } | undefined;

/**
 * Why the recipe of a sub-order of `repo` is not one of `recipes`, those of the Brewery, or of
 * `own`, those of its repository; undefined when it is.
 */
const wrongRecipe = (
  recipe: string,
  repo: string,
  recipes: readonly string[],
  own: ReturnType<RecipesOf>,
): string | undefined => {
  if (own !== undefined && 'broken' in own) {
    return `The recipe files of ${repo} are broken, so no sub-order can be planned for it: ${own.broken}`;
  }
  const taken = own ?? recipes;
  if (taken.includes(recipe)) return undefined;
  const whose = own === undefined ? 'the Brewery' : repo;
  return taken.length === 0
    ? `A sub-order builds, and ${whose} has no recipe of type brew: it has no ${recipe} to run`
    : `A sub-order builds, so its recipe is one of ${whose}'s recipes of type brew, ${taken.join(', ')}: not ${recipe}`;
};

/**
 * The rule of a plan whose sub-orders may run with `recipes`, the Brewery's recipes of type `brew`,
 * or per repository with those of `recipesOf`.
 */
const checkRecipes =
  (
    recipes: readonly string[],
    mayBrewNone = false,
    { list, within } = AS_SUB_ORDERS,
    recipesOf?: RecipesOf,
  ) =>
  (doc: PlanDoc, ctx: z.RefinementCtx): void => {
    const { subOrders = [] } = doc;
    // A person's entry is no row of its order, so a plan of those alone would never end.
    if (
      doc.status === 'done' &&
      !(mayBrewNone && subOrders.length === 0) &&
      subOrders.every(isPersons)
    ) {
      ctx.addIssue({
        code: 'custom',
        message: `A done plan has a brewed sub-order: every entry touches only ${ownFoldersNamed()}, which no brewer builds, so the order would never end`,
        path: [list],
      });
    }
    subOrders.forEach(({ recipe, repo }, at) => {
      const message = wrongRecipe(recipe, repo, recipes, recipesOf?.(repo));
      if (message === undefined) return;
      ctx.addIssue({ code: 'custom', message, path: [list, at, ...within, 'recipe'] });
    });
  };

/**
 * The rule of a plan whose step lets a sub-order's `doneWhen` list at most `most` checks, and up to
 * the ceiling when it sets none: more mean too much work for one sub-order, never that a check is dropped.
 */
const checkChecks =
  (stepMost: number | undefined, { list, within } = AS_SUB_ORDERS) =>
  (doc: PlanDoc, ctx: z.RefinementCtx): void => {
    const most = Math.min(stepMost ?? MOST_DONE_WHEN_CHECKS, MOST_DONE_WHEN_CHECKS);
    (doc.subOrders ?? []).forEach(({ doneWhen }, at) => {
      if (doneWhen.length <= most) return;
      ctx.addIssue({
        code: 'custom',
        message: `Too many checks: a doneWhen lists at most ${most}. A sub-order that needs more is too big: split it`,
        path: [list, at, ...within, 'doneWhen'],
      });
    });
  };

/** What `recipes` and the ceiling on checks hold orders to that are filed with no planner. */
export const checkFiled =
  (recipes: readonly string[], where: Listed, recipesOf?: RecipesOf) =>
  (doc: PlanDoc, ctx: z.RefinementCtx): void => {
    checkRecipes(recipes, true, where, recipesOf)(doc, ctx);
    checkChecks(undefined, where)(doc, ctx);
  };

/**
 * The out doc of a plan attempt whose sub-orders may run with `recipes`, the Brewery's recipes of
 * type `brew`, each `doneWhen` listing at most `mostChecks` checks when it is given: a sub-order builds, and one that
 * needs planning again is marked not ready instead.
 */
export const planOutDocOf = (
  recipes: readonly string[],
  mostChecks?: number,
  recipesOf?: RecipesOf,
): z.ZodType<PlanOutDoc> =>
  PlanOutDoc.superRefine(checkRecipes(recipes, false, AS_SUB_ORDERS, recipesOf)).superRefine(
    checkChecks(mostChecks),
  );

/** The name of the out doc schema of a walk-through of a stocktake: a plan with a decision for each open finding. */
export const STOCKTAKE_PLAN = 'stocktake-plan';

/** What the engineer decides of one open finding, by its place in the list worst first, from 1. */
const StocktakeDecision = z.strictObject({
  finding: z.int().positive(),
  action: z.enum(['fix', 'fold', 'leave', 'question']),
  // The sub-order a fix or a fold goes into; a leave and a question name none.
  order: PlanId.exactOptional(),
  why: line,
});

/**
 * A stocktake plan's out doc whatever its findings: the plan's, with the decisions on every status.
 * It sets no cap on them, since the open findings it was given bound them (`stocktakePlanOutDocOf`).
 * A done one may have no sub-order: every finding left or put as a question files nothing, and
 * `planOf` then reads no plan, so nothing waits for an approval.
 */
export const StocktakePlanOutDoc = outDocFrontmatter({
  ...planKeys,
  decisions: z.array(StocktakeDecision).exactOptional(),
}).superRefine(checkOrders);
export type StocktakePlanOutDoc = z.infer<typeof StocktakePlanOutDoc>;

/** Any plan's out doc as the store holds it, a `doneWhen` of one line from before it was a list included. */
const StoredPlanOutDoc = outDocFrontmatter({
  ...planKeysOf(subOrderOf(StoredDoneWhen)),
  decisions: z.array(StocktakeDecision).exactOptional(),
}).superRefine(checkOrders);

/**
 * The out doc of a walk-through attempt whose sub-orders may run with `recipes`, given `open`
 * findings to decide: a `done` decides each of them once, and a fix or a fold names an order of its
 * own plan.
 */
export const stocktakePlanOutDocOf = (
  recipes: readonly string[],
  open: number,
  mostChecks?: number,
  recipesOf?: RecipesOf,
): z.ZodType<StocktakePlanOutDoc> =>
  StocktakePlanOutDoc.superRefine(checkRecipes(recipes, true, AS_SUB_ORDERS, recipesOf))
    .superRefine(checkChecks(mostChecks))
    .superRefine((doc, ctx) => {
      if (doc.status !== 'done') return;
      const { decisions = [], subOrders = [] } = doc;
      const orders = new Set(subOrders.map(({ id }) => id));
      const decided = new Set<number>();
      decisions.forEach(({ finding, action, order }, at) => {
        const message =
          finding > open
            ? `Must be one of the ${open} open findings`
            : decided.has(finding)
              ? 'Must be decided once'
              : undefined;
        decided.add(finding);
        if (message !== undefined) {
          ctx.addIssue({ code: 'custom', message, path: ['decisions', at, 'finding'] });
        }
        const files = action === 'fix' || action === 'fold';
        const wrong = files
          ? order === undefined || !orders.has(order)
            ? `A ${action} names an order of this plan`
            : undefined
          : order === undefined
            ? undefined
            : `A ${action} names no order: nothing is filed for it`;
        if (wrong !== undefined) {
          ctx.addIssue({ code: 'custom', message: wrong, path: ['decisions', at, 'order'] });
        }
      });
      const undecided = Array.from({ length: open }, (_, at) => at + 1).filter(
        (finding) => !decided.has(finding),
      );
      const [first] = undecided;
      if (first !== undefined) {
        ctx.addIssue({
          code: 'custom',
          message: `Must decide every open finding: ${undecided.length} are undecided, the first is ${first}`,
          path: ['decisions'],
        });
      }
    });

/** What a plan's out doc holds once it is done. */
export interface PlanReport {
  subOrders: readonly PlannedSubOrder[];
  alternatives?: PlanAlternatives;
}

/**
 * The plan of an attempt's `output` when a `plan` or a `stocktake-plan` brewer wrote it and was
 * done with a sub-order; else undefined. The decisions of a stocktake plan are the walk-through's
 * alone: the plan the engine reads is its sub-orders, and a walk-through that files none has no
 * plan to approve.
 */
export const planOf = (output: unknown): PlanReport | undefined => {
  const read = StoredPlanOutDoc.safeParse(output);
  if (!read.success || read.data.status !== 'done') return undefined;
  const { subOrders, alternatives } = read.data;
  if (subOrders === undefined || subOrders.length === 0) return undefined;
  return alternatives === undefined ? { subOrders } : { subOrders, alternatives };
};

/** A Markdown list item's text, its marker taken off, or undefined for any other line. */
const itemOf = (line: string): string | undefined => {
  const text = line.trimStart();
  const bullet = /^[-*+] /.exec(text) ?? /^\d{1,9}[.)] /.exec(text);
  return bullet === null ? undefined : text.slice(bullet[0].length);
};

/** `text` on one line, its blanks collapsed, as the plan's readable body is compared. */
const collapsed = (text: string): string => text.replace(/\s+/g, ' ').trim();

/**
 * Why the body of a done plan's out doc does not read as one, or undefined: it must hold
 * the plan's summary and each of its assumptions as a list item of its own line, each as the
 * frontmatter has it, blanks collapsed, so the out doc a comment links reads on GitHub.
 */
export const unreadableBody = (
  body: string,
  { summary, assumptions }: { summary: string; assumptions: readonly string[] },
): string | undefined => {
  if (!collapsed(body).includes(collapsed(summary))) {
    return 'its body does not hold its summary as written';
  }
  const items = new Set(
    body.split('\n').flatMap((line) => {
      const item = itemOf(line);
      return item === undefined ? [] : [collapsed(item)];
    }),
  );
  const missing = assumptions.findIndex((text) => !items.has(collapsed(text)));
  return missing < 0
    ? undefined
    : `its body does not hold assumptions[${missing}] as a list item, as written`;
};
