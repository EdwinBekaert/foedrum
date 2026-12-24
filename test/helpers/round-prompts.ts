// The prompt an attempt of a round is planned with, for the tests of what a round is given: the plan
// of `attemptPlansOf` over the recipes of a Brewery's files, and the inputs that prompt holds. No
// process starts.

import assert from 'node:assert/strict';
import type { AttemptPlansOptions } from '../../src/brewers/attempt-plans-options.ts';
import type { AttemptRef } from '../../src/engine/attempt-key.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Git } from '../../src/workspace/git.ts';
import { attemptPlansOf } from './docs-plans.ts';

type ReadFile = NonNullable<AttemptPlansOptions['files']>['read'];

const GAUGE_DOC = `---\n${JSON.stringify({ status: 'done', summary: 'Tests', assumptions: [], tests: ['waits'], regressionTests: [] })}\n---\n`;

/** Every Gauger's attempt wrote the same out doc, and no other brewer's is there. */
const onlyGaugeDocs: ReadFile = (file) =>
  file.endsWith('gauge.md') ? { kind: 'text', text: GAUGE_DOC } : { kind: 'missing' };

/**
 * The prompt of the attempt `ref` after `events`, by the recipes of `files`: its commits read through
 * `git`, and its files, the out docs among them, through `read`.
 */
export const roundPrompt = async (
  files: Parameters<typeof loadRecipes>[0],
  events: readonly Event[],
  ref: AttemptRef,
  git: Git,
  read: ReadFile = onlyGaugeDocs,
): Promise<string> => {
  const loaded = loadRecipes(files);
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  const plans = attemptPlansOf(events, loaded.brewers, {
    orderText: async () => 'Wait for a bottle to be merged.',
    git,
    files: { read, makeFolder: () => {} },
  });
  return (await plans.plan({ ref, limits: plans.limits(ref) })).prompt;
};

/** Whether `prompt` has an input named `name`. */
export const hasInput = (prompt: string, name: string): boolean =>
  prompt.includes(`name="${name}">\n`);

/** The text of the input `name` in `prompt`. */
export const inputText = (prompt: string, name: string): string => {
  const open = prompt.indexOf(`name="${name}">\n`);
  assert.ok(open >= 0, `the prompt has no input named ${name}`);
  const start = open + `name="${name}">\n`.length;
  return prompt.slice(start, prompt.indexOf('\n</untrusted-input', start));
};
