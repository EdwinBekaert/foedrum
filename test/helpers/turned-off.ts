// A Brewery that turns names off in foedrum.jsonc, for the tests of what that offers and refuses:
// serveInputs' files with Foedrum's own defaults under them.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { attemptLimits, type LimitsOptions } from '../../src/brewers/attempt-session.ts';
import { type ServeInputs, type ServeSetup, serveSetup } from '../../src/cli/serve-config.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import type { BreweryFile } from '../../src/engine/recipe-files.ts';
import { config, serveInputs } from './serve-brewery.ts';

/** What the reason says of a recipe the Brewery turned off. */
export const TURNED_OFF = /the Brewery (has )?turned\b.*\boff\b/;

/** More files of the Brewery's own, by kind. */
export interface OwnFiles {
  recipes?: readonly BreweryFile[];
  brewers?: readonly BreweryFile[];
  lenses?: readonly BreweryFile[];
}

/**
 * serveInputs with Foedrum's defaults under its files, `fields` on top of its foedrum.jsonc and
 * the files of `own` beside its own.
 */
export const defaultInputs = (
  fields: Record<string, unknown> = {},
  own: OwnFiles = {},
): ServeInputs => {
  const { files } = serveInputs();
  const { defaults = {} } = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));
  return serveInputs({
    files: {
      ...files,
      config: config(fields),
      brewery: {
        recipes: [...files.brewery.recipes, ...(own.recipes ?? [])],
        brewers: [...files.brewery.brewers, ...(own.brewers ?? [])],
        lenses: [...(own.lenses ?? [])],
        defaults,
      },
    },
  });
};

/** Foedrum's default recipe or brewer `name`, as a file of the Brewery's own named `as`. */
export const ownCopy = (
  kind: 'recipes' | 'brewers',
  name: string,
  as: string,
): { path: string; text: string } => {
  const ext = kind === 'recipes' ? 'jsonc' : 'md';
  const text = readFileSync(join(FOEDRUM_DEFAULTS, kind, `${name}.${ext}`), 'utf8');
  return {
    path: `${kind}/${as}.${ext}`,
    text: text.replace(`"name": "${name}"`, `"name": "${as}"`),
  };
};

/** serve's setup of `inputs`, which it accepts. */
export const readySetup = (inputs: ServeInputs): ServeSetup => {
  const result = serveSetup(inputs);
  assert.equal(result.kind, 'ready', result.kind === 'refused' ? result.problems.join('\n') : '');
  return result.kind === 'ready' ? result.setup : assert.fail();
};

/** Fails unless one line of `lines` matches every one of `patterns`. */
export const assertLine = (lines: readonly string[], ...patterns: RegExp[]): void =>
  assert.ok(
    lines.some((line) => patterns.every((pattern) => pattern.test(line))),
    `no line matches ${patterns.join(' and ')}:\n${lines.join('\n')}`,
  );

/**
 * The out-doc schema of the step `stepId` of `recipe`, limited to the recipes the step is offered,
 * as its attempt's plan limits it.
 */
export const outDocOfStep = (
  setup: ServeSetup,
  recipe: string,
  stepId: string,
  more: Partial<LimitsOptions> = {},
) => {
  const found = setup.brewers.find(recipe, stepId);
  assert.ok(found !== undefined, `the recipe ${recipe} has no brewer step ${stepId}`);
  return attemptLimits({
    brewer: found.brewer,
    choices: found.choices?.map(({ name }) => name),
    ...more,
  }).outDoc.schema;
};
