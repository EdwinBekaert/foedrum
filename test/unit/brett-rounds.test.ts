// A Brett attempt after a Taster's round is given only the change that round made (ADR 0441): the
// commits from the commit the Brett attempt before it tested to HEAD, and their diff, as its
// `change`, so it proposes mutants only of the lines the round changed or added. Its first attempt,
// and one a Taster's round did not come before, are given the whole change, as before. Played on
// fakes: no model.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Git } from '../../src/workspace/git.ts';
import { recipeText } from '../helpers/brewery-files.ts';
import { claudeModels } from '../helpers/models.ts';

const noFiles = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));
const files = {
  ...noFiles,
  recipes: [
    {
      path: 'recipes/amber.jsonc',
      text: recipeText(
        'amber',
        [
          { id: 'implement', brewer: 'cellarman' },
          { id: 'mutate', brewer: 'brett' },
          {
            id: 'tasting',
            brewer: 'taster',
            lens: 'diff/correctness',
            onFindings: { goto: 'implement', maxRounds: 2 },
          },
          { action: 'openPullRequest' },
        ],
        { testFirst: false },
      ),
    },
  ],
};

const BASE = 'a'.repeat(40);
const ROUND1 = 'c'.repeat(40);
const HEAD = 'd'.repeat(40);
const DEADLINE = '2026-10-25T13:00:00.000Z';

const at = (stepId: string, attempt: number) => ({ batchId: '12-1', stepId, attempt });

const worktree = (name: string, commit: string) => ({
  repo: 'acme/api',
  path: join('/work', name),
  branch: `foedrum/12-1/${name}`,
  commit,
});

/** Attempt `attempt` of `stepId` scheduled, as a findings route back from `from` when given. */
const scheduled = (stepId: string, attempt: number, from?: string): Event => ({
  type: 'step.scheduled',
  ...at(stepId, attempt),
  deadlineAt: DEADLINE,
  ...(from === undefined ? {} : { route: { from, why: 'findings' as const } }),
});

// Built at run time, so no scanner takes this file for one that holds a key.
const SESSION = ['0f8fad5b', 'd9cb', '469f', 'a165', '70867728950e'].join('-');

const started = (stepId: string, attempt: number, commit: string): Event => ({
  type: 'step.started',
  at: '2026-10-15T12:00:00.000Z',
  ...at(stepId, attempt),
  session: { id: SESSION, worktree: join('/work', `${stepId}-${attempt}`) },
  worktree: worktree(`${stepId}-${attempt}`, commit),
});

const succeeded = (stepId: string, attempt: number): Event => ({
  type: 'step.finished',
  at: '2026-10-15T12:00:00.000Z',
  ...at(stepId, attempt),
  outcome: { kind: 'succeeded', output: { status: 'done', summary: 'Done', assumptions: [] } },
});

const blockedByFindings = (stepId: string, attempt: number, reason: string): Event => ({
  type: 'step.finished',
  at: '2026-10-15T12:00:00.000Z',
  ...at(stepId, attempt),
  outcome: { kind: 'failed', retryable: false, reason: `blocked (findings): ${reason}` },
});

const START: Event[] = [
  { type: 'batch.ordered', batchId: '12-1', order: { issue: 12 }, routeBy: DEADLINE },
  { type: 'batch.recipe_chosen', batchId: '12-1', recipe: 'amber', reason: 'l', source: 'label' },
  scheduled('implement', 1),
  started('implement', 1, BASE),
  succeeded('implement', 1),
];

/** Brett's first attempt, which tested ROUND1. */
const FIRST: Event[] = [
  ...START,
  scheduled('mutate', 1),
  started('mutate', 1, ROUND1),
  succeeded('mutate', 1),
];

/** A Taster's round that asked for changes, and the Cellarman's fix, then Brett's second attempt. */
const AFTER_A_TASTER: Event[] = [
  ...FIRST,
  scheduled('tasting', 1),
  started('tasting', 1, ROUND1),
  blockedByFindings('tasting', 1, 'the Taster asks for changes: the poll has no deadline'),
  scheduled('implement', 2, 'tasting'),
  started('implement', 2, ROUND1),
  succeeded('implement', 2),
  scheduled('mutate', 2),
  started('mutate', 2, HEAD),
];

/** Brett's first attempt blocked by a survivor, the Cellarman's fix, then Brett's second attempt. */
const AFTER_A_SURVIVOR: Event[] = [
  ...START,
  scheduled('mutate', 1),
  started('mutate', 1, ROUND1),
  blockedByFindings('mutate', 1, 'the tests let a mutant survive'),
  scheduled('implement', 2, 'mutate'),
  started('implement', 2, ROUND1),
  succeeded('implement', 2),
  scheduled('mutate', 2),
  started('mutate', 2, HEAD),
];

const LOG = 'f00dfee Wait for a bottle to be merged';
const FIX_LOG = 'beefcafe Give the poll a deadline';
const DIFF = 'diff --git a/src/wait.ts b/src/wait.ts\n+  while (!(await isMerged())) {}';
const FIX_DIFF = 'diff --git a/src/wait.ts b/src/wait.ts\n+  if (Date.now() > deadline) break;';

/**
 * git as the clone answers it: the whole change from BASE, the fix from ROUND1, and
 * `merge-base --is-ancestor <a> <b>` true only when `a` comes no later than `b` on the batch's line
 * of commits.
 */
const clone: Git = async (_cwd, args) => {
  if (args[0] === 'merge-base') {
    const line = [BASE, ROUND1, HEAD];
    const [a = '', b = ''] = args.slice(-2);
    const onLine = line.includes(a) && line.includes(b) && line.indexOf(a) <= line.indexOf(b);
    return { code: onLine ? 0 : 1, stdout: '', stderr: '' };
  }
  const fix = args.includes(`${ROUND1}..${HEAD}`) || args.includes(ROUND1);
  if (args[0] === 'log') return { code: 0, stdout: `${fix ? FIX_LOG : LOG}\n`, stderr: '' };
  return { code: 0, stdout: `${fix ? FIX_DIFF : DIFF}\n`, stderr: '' };
};

/** The prompt of Brett's attempt `attempt` after `events`. */
const promptOf = async (events: readonly Event[], attempt: number): Promise<string> => {
  const loaded = loadRecipes(files);
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  const plans = createAttemptPlans({
    state: () => fold(events),
    brewers: loaded.brewers,
    models: claudeModels({ standard: 'claude-sonnet-5-5' }),
    repoTools: () => [],
    clone: (repo) => join('/clones', repo),
    sandbox: false,
    workRoot: join('/root'),
    env: { base: { PATH: '/usr/bin' }, forced: {} },
    platform: 'linux',
    orderText: async () => 'Wait for a bottle to be merged.',
    orderComments: async () => [],
    git: clone,
    files: { read: () => ({ kind: 'missing' }), makeFolder: () => {} },
    random: () => Buffer.alloc(16, 1),
  });
  const ref = at('mutate', attempt);
  return (await plans.plan({ ref, limits: plans.limits(ref) })).prompt;
};

/** The text of the input `name` in `prompt`. */
const inputText = (prompt: string, name: string): string => {
  const open = prompt.indexOf(`name="${name}">\n`);
  assert.ok(open >= 0, `the prompt has no input named ${name}`);
  const start = open + `name="${name}">\n`.length;
  return prompt.slice(start, prompt.indexOf('\n</untrusted-input', start));
};

describe('the change a Brett attempt is given (ADR 0441)', () => {
  it('gives its first attempt the whole change since the batch started (regression test)', async () => {
    const prompt = await promptOf(
      [...START, scheduled('mutate', 1), started('mutate', 1, HEAD)],
      1,
    );
    assert.ok(prompt.includes(`source="the change since commit ${BASE}" name="change">`));
    const change = inputText(prompt, 'change');
    assert.ok(change.includes(LOG) && change.includes(DIFF), change);
  });

  it("gives its attempt after a Taster's round the change since the commit the attempt before it tested", async () => {
    const prompt = await promptOf(AFTER_A_TASTER, 2);
    assert.ok(
      prompt.includes(`source="the change since commit ${ROUND1}" name="change">`),
      'the prompt does not hold the change since the commit round 1 tested',
    );
    const change = inputText(prompt, 'change');
    assert.ok(change.includes(FIX_LOG) && change.includes(FIX_DIFF), change);
    // What the first round already saw is not in it.
    assert.doesNotMatch(change, /while \(!\(await isMerged/);
    assert.ok(!prompt.includes(`the change since commit ${BASE}`));
  });

  it("gives its attempt after a survivor's fix, with no Taster's round between, the whole change (regression test)", async () => {
    const prompt = await promptOf(AFTER_A_SURVIVOR, 2);
    assert.ok(prompt.includes(`source="the change since commit ${BASE}" name="change">`));
    const change = inputText(prompt, 'change');
    assert.ok(change.includes(LOG) && change.includes(DIFF), change);
  });
});
