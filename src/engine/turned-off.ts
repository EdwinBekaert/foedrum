// What a Brewery turns off in foedrum.jsonc. Every file still loads, so a batch already on a recipe
// goes on with it and its brewers and lenses; nothing new is offered or started with what is turned
// off, and what still needs a name refuses it (docs/design/recipes/configuration.md).

import type { TurnedOff } from '../schemas/brewery-config.ts';
import type { ShelvedBrewer, StepBrewer } from './recipe-files.ts';
import { type Roles, rolesOf } from './roles.ts';

/** Why no batch is started on the recipe `name`, which the Brewery turned off. */
export const turnedOffReason = (name: string): string =>
  `the Brewery turned the recipe ${name} off: take it out of "turnedOff" in foedrum.jsonc to use it again`;

/** The loaded files, by name. */
interface LoadedNames {
  /** Each recipe's brewer steps, by step id. */
  recipes: ReadonlyMap<string, ReadonlyMap<string, StepBrewer>>;
  brewers: ReadonlyMap<string, ShelvedBrewer>;
  lenses: ReadonlyMap<string, unknown>;
}

const add = (needs: Map<string, Set<string>>, name: string, user: string): void => {
  needs.set(name, (needs.get(name) ?? new Set()).add(user));
};

/** What the recipes that are not turned off need, by brewer and by lens. */
const neededBy = (
  off: readonly string[],
  { recipes, brewers }: LoadedNames,
  { sanitizerBrewer }: Roles,
) => {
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
  reads(sanitizerBrewer);
  return { brewers: neededBrewers, lenses: neededLenses };
};

/** The setting that names each role's recipe or brewer, by the name it has. */
const namedBy = (roles: Roles) => {
  const recipes = new Map<string, string[]>();
  const brewers = new Map<string, string[]>();
  for (const [setting, name] of Object.entries(roles)) {
    const names = setting === 'sanitizerBrewer' ? brewers : recipes;
    names.set(name, [...(names.get(name) ?? []), setting]);
  }
  return { recipes, brewers };
};

/**
 * One line, `<what>: <fix>`, for each name turned off that cannot be: a setting names it, no file
 * has it, or a recipe or brewer in use needs it.
 */
export function turnedOffProblems(
  { recipes = [], brewers = [], lenses = [] }: TurnedOff,
  loaded: LoadedNames,
  roles: Roles = rolesOf(),
): string[] {
  const settings = namedBy(roles);
  const needed = neededBy(recipes, loaded, roles);
  const kinds = [
    { kind: 'recipe', names: recipes, has: loaded.recipes, set: settings.recipes },
    {
      kind: 'brewer',
      names: brewers,
      has: loaded.brewers,
      set: settings.brewers,
      needed: needed.brewers,
    },
    { kind: 'lens', names: lenses, has: loaded.lenses, needed: needed.lenses },
  ];
  return kinds.flatMap(({ kind, names, has, set, needed }) =>
    names.flatMap((name) => {
      const named = `foedrum.jsonc's turnedOff names the ${kind} ${name}, which`;
      const by = set?.get(name);
      if (by !== undefined) {
        return [
          `${named} ${by.join(' and ')} names: name another ${kind} there, or take ${name} out of turnedOff`,
        ];
      }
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
