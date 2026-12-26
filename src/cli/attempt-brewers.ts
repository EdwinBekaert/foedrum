// What the driver and its runners ask about an attempt's brewer, found in the recipe the attempt
// was scheduled under, which the batch may have left since, as its plan does.

import type { AttemptRef } from '../engine/attempt-key.ts';
import { attemptRecipeOf, brewerRefOf, type State } from '../engine/fold.ts';
import type { StepBrewers } from '../engine/recipe-files.ts';
import { afterRefusedOutDoc } from '../engine/session-resume.ts';
import { askedOf, type Repositories } from '../engine/shelf.ts';
import type { BrewerFrontmatter } from '../schemas/brewer.ts';
import { LAB_TECH, MUTANTS, SURVEY } from '../schemas/out-doc.ts';
import { SCOUTING } from '../schemas/scouting.ts';

export interface AttemptBrewersOptions {
  state: () => State;
  /** The brewers of the recipes' steps (`loadRecipes`). */
  brewers: StepBrewers;
  repositories?: Repositories;
}

export interface AttemptBrewers {
  /** Whether the attempt's brewer only reads. */
  reads(ref: AttemptRef): boolean;
  /** Whether the attempt's retry after a failure continues its session; an answer does for every brewer. */
  resumes(ref: AttemptRef): boolean;
  /** Whether the attempt's brewer writes a survey. */
  surveys(ref: AttemptRef): boolean;
  /** Whether the attempt's brewer is a Hop scout, whose step is skipped with nothing to look up. */
  scouts(ref: AttemptRef): boolean;
  /** Whether the attempt's brewer is a Lab tech, whose walk-through needs agent-browser. */
  labTechs(ref: AttemptRef): boolean;
  /** Whether the attempt's brewer proposes mutants, which the engine runs. */
  mutates(ref: AttemptRef): boolean;
  /** Whether the attempt's brewer has guard `guard`. */
  guarded(ref: AttemptRef, guard: BrewerFrontmatter['guards'][number]): boolean;
}

// In its batch's recipe for an attempt that recorded none; a prove attempt has the brewer of the
// attempt it proves.
const brewerIn =
  (state: () => State, brewers: StepBrewers, repositories: Repositories) => (ref: AttemptRef) => {
    const of = brewerRefOf(state(), ref);
    const recipe = attemptRecipeOf(state(), of);
    return recipe === undefined
      ? undefined
      : brewers.find(recipe, of.stepId, askedOf(state(), ref.batchId, repositories));
  };

/**
 * Whether the attempt's brewer proposes mutants, which the engine runs: the attempts besides a
 * check step's that take a check slot, which the driver and `foedrum status` both count.
 */
export const mutatesIn =
  (state: () => State, brewers: StepBrewers, repositories: Repositories = []) =>
  (ref: AttemptRef): boolean =>
    brewerIn(state, brewers, repositories)(ref)?.brewer.output.schema === MUTANTS;

export const attemptBrewers = ({
  state,
  brewers,
  repositories = [],
}: AttemptBrewersOptions): AttemptBrewers => {
  const brewerOf = brewerIn(state, brewers, repositories);
  return {
    reads: (ref) => brewerOf(ref)?.brewer.access === 'read',
    // An interactive step's retry continues the session only when its out doc was refused; any
    // other end opens a session anew, with the whole prompt.
    resumes: (ref) => {
      const found = brewerOf(ref);
      return found?.interactive === undefined
        ? found?.brewer.retryMode === 'resume'
        : afterRefusedOutDoc(state().batches.get(ref.batchId), ref);
    },
    surveys: (ref) => brewerOf(ref)?.brewer.output.schema === SURVEY,
    scouts: (ref) => brewerOf(ref)?.brewer.output.schema === SCOUTING,
    labTechs: (ref) => brewerOf(ref)?.brewer.output.schema === LAB_TECH,
    mutates: mutatesIn(state, brewers, repositories),
    guarded: (ref, guard) => brewerOf(ref)?.brewer.guards.includes(guard) ?? false,
  };
};
