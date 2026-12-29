// The out doc of a brewer whose schema is `pilotPanel`: what a person decided of a pilot's findings
// in the Panelist's session, each point in one outcome at most (docs/design/recipes/out-doc.md).

import { lineOf, outDocFrontmatter } from './out-doc.ts';
import { MOST_POINTS } from './pilot-scope.ts';
import {
  checkFiled,
  checkOrders,
  PLAN,
  PlannedSubOrder,
  type PlanReport,
  planOf,
  type RecipesOf,
  STOCKTAKE_PLAN,
} from './plan.ts';
import { z } from './zod.ts';

/** The name of the panel's out doc schema (`output.schema`). */
export const PILOT_PANEL = 'pilotPanel';

/** The out doc schemas that hold orders, each with the paths it touches and its recipe. */
export const ORDER_SCHEMAS: readonly string[] = [PLAN, STOCKTAKE_PLAN, PILOT_PANEL];

/** The longest note of what a rebrew of a point missed or could do better. */
const MAX_BETTER = 500;

const Point = z.int().positive().max(MOST_POINTS);

const keys = {
  // The points to act on now, each with the order it becomes.
  scaleUp: z
    .array(z.strictObject({ point: Point, order: PlannedSubOrder }))
    .max(MOST_POINTS)
    .exactOptional(),
  // The points the trial goes on with.
  moreTrials: z.array(Point).max(MOST_POINTS).exactOptional(),
  // The points the trial tries again. One line each: the trial reads them line by line.
  rebrew: z
    .array(z.strictObject({ point: Point, better: lineOf(MAX_BETTER) }))
    .max(MOST_POINTS)
    .exactOptional(),
};

type Answered = z.infer<z.ZodObject<typeof keys>>;

/** Every point an answer names, with where it names it. */
const pointsOf = ({ scaleUp = [], moreTrials = [], rebrew = [] }: Answered) => [
  ...scaleUp.map(({ point }, at) => ({ point, path: ['scaleUp', at, 'point'] })),
  ...moreTrials.map((point, at) => ({ point, path: ['moreTrials', at] })),
  ...rebrew.map(({ point }, at) => ({ point, path: ['rebrew', at, 'point'] })),
];

/** Where the panel's out doc lists its orders, for the rules a plan's orders are held to. */
const IN_SCALE_UP = { list: 'scaleUp', within: ['order'] } as const;

const ordersOf = ({ scaleUp = [] }: Answered) => scaleUp.map(({ order }) => order);

/** The panel's out doc whatever its batch: its points once each, and its orders among themselves. */
export const PilotPanelOutDoc = outDocFrontmatter(keys).superRefine((doc, ctx) => {
  const seen = new Set<number>();
  for (const { point, path } of pointsOf(doc)) {
    if (seen.has(point)) {
      const message = `Point ${point} is named twice: a point is in one outcome, once`;
      ctx.addIssue({ code: 'custom', message, path });
    }
    seen.add(point);
  }
  checkOrders({ status: doc.status, subOrders: ordersOf(doc) }, ctx, IN_SCALE_UP);
});

/** What the batch holds a panel's answer to. */
export interface PanelBounds {
  /** The points of the approved scope. */
  points: readonly number[];
  /** How many more sub-orders the batch's order can hold. */
  room: number;
}

/**
 * The out doc of a panel attempt: its points are among `points`, the approved scope's, and its
 * orders, at most `room` of them, meet a plan's rules with `recipes`, the Brewery's of type `brew`.
 */
export const pilotPanelOutDocOf = (
  recipes: readonly string[],
  points: readonly number[],
  room: number,
  recipesOf?: RecipesOf,
) =>
  PilotPanelOutDoc.superRefine((doc, ctx) => {
    for (const { point, path } of pointsOf(doc)) {
      if (points.includes(point)) continue;
      ctx.addIssue({ code: 'custom', message: `Point ${point} is not in the scope`, path });
    }
    const subOrders = ordersOf(doc);
    checkFiled(recipes, IN_SCALE_UP, recipesOf)({ status: doc.status, subOrders }, ctx);
    if (subOrders.length > room) {
      const message = `Scale up at most ${room} of the points here: an order holds only so many sub-orders, and a sub-order is never split`;
      ctx.addIssue({ code: 'custom', message, path: ['scaleUp'] });
    }
  });

/** The answer of an attempt's `output` when a panel wrote it and was done; else undefined. */
export const panelOf = (output: unknown) => {
  const read = PilotPanelOutDoc.safeParse(output);
  if (!read.success || read.data.status !== 'done') return undefined;
  const { scaleUp = [], moreTrials = [], rebrew = [] } = read.data;
  return { scaleUp, moreTrials, rebrew };
};

/** The orders of a panel that scaled a point up, as a plan reads; else undefined. */
export const panelPlanOf = (output: unknown): PlanReport | undefined => {
  const answer = panelOf(output);
  return answer === undefined || answer.scaleUp.length === 0
    ? undefined
    : { subOrders: ordersOf(answer) };
};

/** The plan whose entries sub-orders were filed from: a planner's, or a panel's orders. */
export const filedPlanOf = (output: unknown): PlanReport | undefined =>
  planOf(output) ?? panelPlanOf(output);
