// What the Taster of a guest round is given: its prompt, planned from the log of the rounds before
// it with the default recipe, on a fake git and fake files. No process.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import type { AttemptPlansOptions } from '../../src/brewers/attempt-plans-options.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { fold } from '../../src/engine/fold.ts';
import { type LoadedRecipes, loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Git } from '../../src/workspace/git.ts';
import { type GuestRound, REVIEWED_HEAD, tasting } from './guest-rounds.ts';
import { claudeModels } from './models.ts';

/** Where the pull request branched from its base. */
export const BRANCH_POINT = 'd'.repeat(40);

export const loaded = (): Extract<LoadedRecipes, { valid: true }> => {
  const result = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
  assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
  return result;
};

/**
 * What the Taster of `round` is given after `before`, and what git was asked. `ancestry` is the exit
 * code git answers when asked whether one commit is on the line to another.
 */
export const promptOf = async (
  before: readonly Event[],
  round: GuestRound,
  ancestry = 0,
  more: Partial<AttemptPlansOptions> = {},
) => {
  const calls: string[][] = [];
  const git: Git = async (_cwd, args) => {
    calls.push([...args]);
    if (args.includes('--is-ancestor')) {
      const stderr = ancestry === 128 ? `fatal: Not a valid commit name ${REVIEWED_HEAD}\n` : '';
      return { code: ancestry, stdout: '', stderr };
    }
    if (args.includes('log')) return { code: 0, stdout: 'abc1234 Name the flag\n', stderr: '' };
    if (args.includes('diff')) {
      return { code: 0, stdout: 'diff --git a/README.md b/README.md\n', stderr: '' };
    }
    return { code: 0, stdout: `${BRANCH_POINT}\n`, stderr: '' };
  };
  const events = [...before, ...tasting(round)];
  const plans = createAttemptPlans({
    state: () => fold(events),
    brewers: loaded().brewers,
    models: claudeModels({
      standard: 'claude-sonnet-5-5',
      strong: 'claude-opus-5-5',
      light: 'claude-haiku-5-5',
    }),
    repoTools: () => [],
    clone: (repo) => join('/clones', repo),
    sandbox: false,
    workRoot: join('/root'),
    env: { base: { PATH: '/usr/bin' }, forced: {} },
    platform: 'linux',
    orderText: async () => 'Review the pull request.',
    orderComments: async () => [],
    git,
    files: { read: () => ({ kind: 'missing' }), makeFolder: () => {} },
    random: () => Buffer.alloc(32, 7),
    ...more,
  });
  const ref = { batchId: round.batchId, stepId: 'taste', attempt: 1 };
  const { prompt } = await plans.plan({ ref, limits: plans.limits(ref) });
  return { prompt: String(prompt), calls };
};

/** The text of the input `earlierFindings` of `prompt`; empty when it has none. */
export const earlierOf = (prompt: string): string =>
  /<(untrusted-input-\w+) source="[^"]*" name="earlierFindings">\n([\s\S]*?)\n<\/\1>/.exec(
    prompt,
  )?.[2] ?? '';

/** The line of the earlier findings that holds `why`. */
export const listed = (prompt: string, why: string): string =>
  earlierOf(prompt)
    .split('\n')
    .find((line) => line.includes(why)) ?? '';
