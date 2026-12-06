// Recipe steps for tests: a brewer step and a check step, each with the fields given on top, so a
// field every step needs is added here once.

import type { CheckRef, Step } from '../../src/schemas/recipe.ts';

type BrewerFields = Partial<Omit<Extract<Step, { brewer: string }>, 'id' | 'brewer'>>;
// The fields of each kind of check step, a check and a red proof, apart: an `Omit` of the two
// together would keep only the fields they share.
type FieldsOf<S> = S extends unknown ? Partial<Omit<S, 'id' | 'check'>> : never;
type CheckFields = FieldsOf<Extract<Step, { check: unknown }>>;
type BrewerStep<Id, Fields> = (Id extends string ? { id: Id } : unknown) & {
  brewer: string;
} & Fields;

/**
 * A brewer step of `brewer` with `fields` on top; with an `id` of `undefined` the step has none, and
 * its id defaults to its brewer. Recipe text adds its model level and effort (`withStepLevels`).
 */
export const brewerStep = <
  Id extends string | undefined,
  const Fields extends BrewerFields = Record<never, never>,
>(
  id: Id,
  brewer: string,
  fields: Fields = {} as Fields,
): BrewerStep<Id, Fields> =>
  ({ ...(id === undefined ? {} : { id }), brewer, ...fields }) as BrewerStep<Id, Fields>;

/** A check step `id` that runs `check`, with `fields` on top: `expect` and `of` make it a red proof. */
export const checkStep = <
  const Check extends CheckRef | CheckRef[],
  const Fields extends CheckFields = Record<never, never>,
>(
  id: string,
  check: Check,
  fields: Fields = {} as Fields,
): { id: string; check: Check } & Fields => ({ id, check, ...fields });
