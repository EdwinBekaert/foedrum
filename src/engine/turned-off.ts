// What a Brewery turns off in foedrum.jsonc. Every file still loads, so a batch already on a recipe
// goes on with it and its brewers and lenses; nothing new is offered or started with what is turned
// off, and what still needs a name refuses it (docs/design/recipes/configuration.md).

import type { TurnedOff } from '../schemas/brewery-config.ts';
import { MASH_IN } from './mash-in.ts';
import { NIP } from './nipper.ts';
import { PULL_REQUEST_RECIPE } from './pull-request-claims.ts';
import type { ShelvedBrewer, StepBrewer } from './recipe-files.ts';

/** Why no batch is started on the recipe `name`, which the Brewery turned off. */
export const turnedOffReason = (name: string): string =>
  `the Brewery turned the recipe ${name} off: take it out of "turnedOff" in foedrum.jsonc to use it again`;

/** The brewer Foedrum runs by its name, outside every recipe. */
const SANITIZER = 'sanitizer';

/** What Foedrum starts by its name, which turning off would leave with nothing to run. */
const startedByName = () => ({
  recipes: new Map([
    ['rack', 'foedrum serve starts by that name'],
    ['repitch', 'foedrum serve reads by that name to time the rack issue'],
    [MASH_IN, 'foedrum mash starts'],
    [PULL_REQUEST_RECIPE, 'foedrum pr starts for a pull request'],
    [NIP, 'the Barkeeper orders with'],
    ['split-batch', "Foedrum's issue to evaluate a change of text is labelled with"],
  ]),
  brewers: new Map([[SANITIZER, 'Foedrum runs to clean the text of an issue it claims']]),
  lenses: new Map<string, string>(),
});

/** The loaded files, by name. */
export interface LoadedNames {
  /** Each recipe's brewer steps, by step id. */
  recipes: ReadonlyMap<string, ReadonlyMap<string, StepBrewer>>;
  brewers: ReadonlyMap<string, ShelvedBrewer>;
  lenses: ReadonlyMap<string, unknown>;
}

const add = (needs: Map<string, Set<string>>, name: string, user: string): void => {
  needs.set(name, (needs.get(name) ?? new Set()).add(user));
};

/** What the recipes that are not turned off need, by brewer and by lens. */
const neededBy = (off: readonly string[], { recipes, brewers }: LoadedNames) => {
  const neededBrewers = new Map<string, Set<string>>();
  const neededLenses = new Map<string, Set<string>>();
  const reads = (brewer: string): void => {
    for (const lens of brewers.get(brewer)?.lenses?.keys() ?? []) {
      add(neededLenses, lens, `the brewer ${brewer}`);
    }
  };
  for (const [recipe, steps] of recipes) {
    if (off.includes(recipe)) continue;
    for (const [stepId, { brewer, lens, together }] of steps) {
      const step = `the recipe ${recipe} at step ${stepId}`;
      add(neededBrewers, brewer.name, step);
      for (const each of together ?? (lens === undefined ? [] : [lens])) {
        add(neededLenses, each, step);
      }
      reads(brewer.name);
    }
  }
  reads(SANITIZER);
  return { brewers: neededBrewers, lenses: neededLenses };
};

/**
 * One line, `<what>: <fix>`, for each name turned off that cannot be: Foedrum starts it by that
 * name, no file has it, or a recipe or brewer in use needs it.
 */
export function turnedOffProblems(
  { recipes = [], brewers = [], lenses = [] }: TurnedOff,
  loaded: LoadedNames,
): string[] {
  const started = startedByName();
  const needed = neededBy(recipes, loaded);
  const kinds = [
    { kind: 'recipe', names: recipes, has: loaded.recipes, started: started.recipes },
    {
      kind: 'brewer',
      names: brewers,
      has: loaded.brewers,
      started: started.brewers,
      needed: needed.brewers,
    },
    {
      kind: 'lens',
      names: lenses,
      has: loaded.lenses,
      started: started.lenses,
      needed: needed.lenses,
    },
  ];
  return kinds.flatMap(({ kind, names, has, started, needed }) =>
    names.flatMap((name) => {
      const named = `foedrum.jsonc's turnedOff names the ${kind} ${name}, which`;
      const starter = started.get(name);
      if (starter !== undefined) return [`${named} ${starter}: take it out of turnedOff`];
      if (!has.has(name)) {
        return [
          `${named} neither the Brewery nor Foedrum's defaults have: correct the name or take it out of turnedOff`,
        ];
      }
      const users = needed?.get(name);
      if (users === undefined) return [];
      return [
        `${named} is still needed by ${[...users].join(', ')}: turn off what needs it too, or take it out of turnedOff`,
      ];
    }),
  );
}
