// The recipe label of a batch whose recipe a person chose, by answering a step that chooses it or
// by foedrum recipe: `recipe:<name>` on its Brewery issue, or on the Brewery issue that is a
// claimed batch's order, set once per choice through the ledger as the driver's effect
// `[batchId, "recipe-label:<name>"]`, `#<n>` added for a recipe's n-th choice in the batch. The
// issue's other recipe labels come off, so its next order has one to route by. A label added after
// routing routes only the issue's next batch (docs/design/intake/routing.md).

import type { BatchEffectKey } from '../schemas/store.ts';
import { breweryIssueOf } from './claim-order-of.ts';
import { latestOf } from './claim-orders.ts';
import type { DriverEffects } from './driver.ts';
import { effectKey } from './effect-key.ts';
import { same } from './issue-claims.ts';
import type { LaneLabelHost } from './lane-labels.ts';
import { MASH_IN } from './mash-in.ts';
import type { Asked, Recipes } from './recipes.ts';
import { askedOf, type Repositories } from './shelf.ts';

export interface RecipeLabelEffectsOptions {
  /** The Brewery's repository, `owner/name`, where its issues are. */
  brewery: string;
  host: LaneLabelHost;
  /** The Brewery's recipes, which say which one asks which recipe brews an issue. */
  recipes?: Recipes;
  repositories?: Repositories;
}

/**
 * The key of the `choice`-th time a person chose `recipe` in the batch: the first keeps the key it
 * always had, and a later one is a key of its own, so a choice back to it labels the issue again.
 */
const keyOf = (batchId: string, recipe: string, choice: number): BatchEffectKey => ({
  batchId,
  effect: choice > 1 ? `recipe-label:${recipe}#${choice}` : `recipe-label:${recipe}`,
});

/** The label a recipe label's recorded result names, or undefined. */
const labelOf = (result: unknown): string | undefined =>
  typeof result === 'object' &&
  result !== null &&
  'label' in result &&
  typeof result.label === 'string'
    ? result.label
    : undefined;

/** A recipe label that is due: the issue, and the label. */
interface DueLabel {
  issue: number;
  label: string;
}

/** The recipe label of every batch whose recipe an answer chose, for the driver. */
export const recipeLabelEffects = ({
  brewery,
  host,
  recipes,
  repositories,
}: RecipeLabelEffectsOptions): DriverEffects => {
  /** Whether `name` asks which recipe brews an issue: never a recipe to route an order by. */
  const asks = (name: string, asked: Asked): boolean => {
    const recipe = recipes?.find(name, asked);
    return name === MASH_IN || recipe?.choosesRecipe(recipe.firstStep) === true;
  };
  // The label behind each key `due` gave; the driver asks `due` before it applies a key.
  const dues = new Map<string, DueLabel>();
  const dueFor = (key: string): DueLabel => {
    const due = dues.get(key);
    if (due === undefined) throw new Error(`No recipe label ${key} is due`);
    return due;
  };
  // The issue's labels: whether it shows the due one, and its other recipe labels, to take off.
  // GitHub's label names are case-insensitive.
  const read = async (key: string, signal?: AbortSignal) => {
    const { issue, label } = dueFor(key);
    const on = await host.labels(brewery, issue, signal);
    const others = on.filter((name) => /^recipe:/i.test(name) && !same(name, label));
    return { shown: on.some((name) => same(name, label)), others };
  };
  return {
    due: (state, batchId) => {
      const batch = state.batches.get(batchId);
      const recipe = batch?.recipe;
      if (batch === undefined || recipe?.source !== 'human') return [];
      if (asks(recipe.name, askedOf(state, batchId, repositories))) return [];
      const choice = batch.humanChoices?.get(recipe.name) ?? 1;
      const key = keyOf(batchId, recipe.name, choice);
      const encoded = effectKey.encode(key);
      // Once per choice: a later choice in the batch, of another recipe or back to this one,
      // labels the issue again.
      if (state.effects.has(encoded)) return [];
      // An older Foedrum labelled the batch once, under `recipe-label`, with the label it recorded:
      // a first choice of that recipe.
      const older = state.effects.get(effectKey.encode({ batchId, effect: 'recipe-label' }));
      if (choice === 1 && labelOf(older) === `recipe:${recipe.name}`) return [];
      const issue = breweryIssueOf(state, batch);
      if (issue === undefined) return [];
      // Only the issue's latest batch, while it brews, labels it: an ended or older batch's choice
      // would take off a label a person or a later batch put on since.
      const { kind } = batch.lane;
      if (kind === 'on_tap' || kind === 'cancelled' || !latestOf(state, batch, issue)) return [];
      dues.set(encoded, { issue, label: `recipe:${recipe.name}` });
      return [key];
    },
    target: {
      find: async (key, signal) => {
        const { shown, others } = await read(key, signal);
        return shown && others.length === 0 ? { result: { label: dueFor(key).label } } : undefined;
      },
      apply: async (key, signal) => {
        const { issue, label } = dueFor(key);
        const { shown, others } = await read(key, signal);
        if (!shown) {
          await host.createLabel(brewery, label, signal);
          await host.addLabel(brewery, issue, label, signal);
        }
        for (const name of others) await host.removeLabel(brewery, issue, name, signal);
        return { label };
      },
    },
  };
};
