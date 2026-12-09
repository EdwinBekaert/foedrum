// A Cellarman that writes the code again after a Gauger round starts from the Gauger's tip, so the
// Cellarman, Finer and merge commits of the attempts before it are left off the branch.
// It is given what those attempts did (ADR 0500): the Taster findings of every earlier
// round of the current run with what was done with them, and the commits left out, by sha with
// their diff, never a base merge's. A Taster's text says a fixed finding that is missing again after
// a rewrite is a regression, named with the old finding.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import type { OutDocRead } from '../../src/brewers/claude-runner.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Disposition, TastingFinding } from '../../src/schemas/out-doc.ts';
import { askedReview, reviewRoute } from '../helpers/answered-round.ts';
import { recipeText } from '../helpers/brewery-files.ts';
import { commitGraphGit, type GraphCommit } from '../helpers/commit-graph-git.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';
import { fixPullRequest } from '../helpers/open-pull-request.ts';
import { brewerStep, checkStep } from '../helpers/recipe-steps.ts';

const deadline: TastingFinding = {
  file: 'src/wait.ts',
  line: 12,
  severity: 'major',
  why: 'The poll has no deadline',
  introduced: true,
  confidence: 0.9,
};
const cap: TastingFinding = {
  file: 'src/retry.ts',
  severity: 'minor',
  why: 'Five tries\nis too few',
  introduced: true,
  confidence: 0.9,
};
const log: TastingFinding = {
  severity: 'blocker',
  why: 'The order asks for a log line',
  introduced: true,
  confidence: 0.9,
};
const loop: TastingFinding = {
  severity: 'minor',
  why: 'The retry loop sleeps without a jitter',
  introduced: false,
  confidence: 0.5,
};
const stale: TastingFinding = {
  file: 'src/old.ts',
  line: 3,
  severity: 'major',
  why: 'The old run left a handle open',
  introduced: true,
  confidence: 0.9,
};
const unpinned: TastingFinding = {
  file: 'test/wait.test.ts',
  severity: 'major',
  why: 'The test names a stub that never throws',
  introduced: true,
  confidence: 0.9,
};

const fixed: Disposition = { file: 'src/wait.ts', line: 12, disposition: 'fixed' };
const fixedLog: Disposition = { disposition: 'fixed' };
const dismissed: Disposition = {
  file: 'src/retry.ts',
  disposition: 'dismissed',
  why: 'The order\nsets the cap',
};
const fixedStale: Disposition = { file: 'src/old.ts', line: 3, disposition: 'fixed' };

// Commits are told apart by a letter, so each sha, and the seven characters a log shortens it to,
// is its own. Built at run time, never written as a literal.
const sha = (letter: string): string => letter.repeat(40);
const short = (letter: string): string => letter.repeat(7);

const BASE = 'd';
// Each of the batch's tests; the gauge commits that stay on the branch.
const G1 = 'e';
const G2 = 'f';
const G3 = '1';
const G4 = '2';
// The code of the Cellarman's attempts, which a Gauger round leaves off the branch.
const I1 = '3';
const I2 = '4';
const I3 = '5';
const I4 = '6';
// The base moved on to MAIN, and the attempt after I1 merged it, in MERGE.
const MAIN = '7';
const MERGE = '8';
// The run after a recipe was chosen again: its own gauge and code.
const N1 = '9';
const N2 = 'a';
const N3 = 'b';
const N4 = 'c';
const O1 = '0';
const O2 = 'z';

const change = (file: string, line: string): string =>
  `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1 +1,2 @@\n+${line}\n`;

const commit = (parents: readonly string[], subject: string, diff: string): GraphCommit => ({
  parents: parents.map(sha),
  subject,
  diff,
});

/** The history the batch's attempts committed, with `diffs` over the diff of a commit by letter. */
const graphOf = (diffs: Record<string, string> = {}): Map<string, GraphCommit> => {
  const of = (letter: string, parents: readonly string[], subject: string, diff: string) =>
    [sha(letter), commit(parents, subject, diffs[letter] ?? diff)] as const;
  return new Map([
    of(BASE, [], 'Start', ''),
    of(G1, [BASE], 'Add the tests', change('test/wait.test.ts', 'it("waits")')),
    of(G2, [G1], 'Fix the tests', change('test/wait.test.ts', 'it("gives up")')),
    of(I1, [G2], 'Wait for a bottle', change('src/wait.ts', 'export const wait = 1;')),
    of(MAIN, [BASE], 'Change main', change('src/main-only.ts', 'export const mainOnly = 0;')),
    of(MERGE, [I1, MAIN], 'Merge main', change('src/main-only.ts', 'export const mainOnly = 0;')),
    of(I2, [MERGE], 'Back off the poll', change('src/backoff.ts', 'export const backoff = 2;')),
    of(I3, [I2], 'Log the wait', change('src/logged.ts', 'export const logged = 3;')),
    of(G3, [G2], 'Add the survivors', change('test/wait.test.ts', 'it("backs off")')),
    of(I4, [G3], 'Write it again', change('src/again.ts', 'export const again = 4;')),
    of(G4, [G3], 'Add more survivors', change('test/wait.test.ts', 'it("logs")')),
    // The run after a recipe was chosen again.
    of(N1, [BASE], 'Add the new tests', change('test/new.test.ts', 'it("is new")')),
    of(N2, [N1], 'Build the new run', change('src/new.ts', 'export const fresh = 1;')),
    of(N3, [N2], 'Fix the new run', change('src/new-fix.ts', 'export const fixedNew = 2;')),
    of(N4, [N1], 'Add the new survivors', change('test/new.test.ts', 'it("survives")')),
    of(O1, [BASE], 'Add the old tests', change('test/old.test.ts', 'it("is old")')),
    of(O2, [O1], 'Build the old run', change('src/old-run.ts', 'export const old = 1;')),
  ]);
};

const noFiles = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));
const files = {
  ...noFiles,
  recipes: [
    {
      path: 'recipes/stout.jsonc',
      text: recipeText(
        'stout',
        [
          brewerStep('gauge', 'gauger'),
          checkStep('red', 'test', {
            expect: 'fail',
            of: 'gauge',
            onFail: { goto: 'gauge', maxRounds: 1 },
          }),
          // The Taster of the tests alone: its findings go back to the Gauger.
          brewerStep('taste-tests', 'taster', {
            lens: 'diff/test-design',
            onFindings: { goto: 'gauge', maxRounds: 2 },
          }),
          brewerStep('implement', 'cellarman', {
            onBlocked: { findings: { goto: 'gauge', maxRounds: 1 } },
          }),
          brewerStep('taste', 'taster', {
            lens: 'diff/correctness',
            onFindings: { goto: 'implement', maxRounds: 3 },
          }),
          brewerStep('mutants', 'brett', {
            blocking: true,
            onBlocked: { findings: { goto: 'gauge', maxRounds: 2 } },
          }),
          { action: 'openPullRequest' },
        ],
        { testFirst: true },
      ),
    },
  ],
};

const DEADLINE = '2026-10-25T13:00:00.000Z';
const NOW = '2026-10-15T12:00:00.000Z';
const SESSION = '0f8fad5b-d9cb-469f-a165-70867728950e';
const BATCH = '12-1';

const at = (stepId: string, attempt: number) => ({ batchId: BATCH, stepId, attempt });
const pathOf = (stepId: string, attempt: number) => join('/work', `${stepId}-${attempt}`);

/** The fields of `stepId`#`attempt` as it is scheduled, with `more`. */
const toRun = (stepId: string, attempt: number, more: object = {}) => ({
  ...at(stepId, attempt),
  deadlineAt: DEADLINE,
  ...more,
});

/** The fields of an attempt whose worktree started at commit `letter`. */
const inTree = (stepId: string, attempt: number, letter: string) => ({
  at: NOW,
  ...at(stepId, attempt),
  session: { id: SESSION, agent: 'claude_sub', worktree: pathOf(stepId, attempt) },
  worktree: {
    repo: 'acme/api',
    path: pathOf(stepId, attempt),
    branch: `foedrum/${BATCH}/${stepId}-${attempt}`,
    commit: sha(letter),
  },
});

/** The fields of the end of an attempt that succeeded, with the tip of its branch `tip` when it committed. */
const doneAt = (stepId: string, attempt: number, tip?: string, output: object = {}) => ({
  at: NOW,
  ...at(stepId, attempt),
  outcome: {
    kind: 'succeeded' as const,
    output: { status: 'done', summary: 'Done', assumptions: [], ...output },
  },
  ...(tip === undefined ? {} : { tip: sha(tip) }),
});

/** The fields of the end of a round blocked by findings, with the findings its event records, when it has any. */
const changesAsked = (stepId: string, attempt: number, kept?: readonly TastingFinding[]) => ({
  at: NOW,
  ...at(stepId, attempt),
  outcome: {
    kind: 'failed' as const,
    retryable: false,
    reason: 'blocked (findings): the step asks for changes',
  },
  ...(kept === undefined ? {} : { findings: { kept: [...kept], more: 0 } }),
});

const routedBy = (from: string) => ({ route: { from, why: 'findings' } });

const ORDERED: Event[] = [
  eventBuilders['batch.ordered']({ batchId: BATCH, order: { issue: 12 }, routeBy: DEADLINE }),
  recipeChosenBy.label({
    batchId: BATCH,
    recipe: 'stout',
    reason: 'label',
    source: 'label',
  }),
];

/**
 * The tests before any code: the Taster of the tests sent them back to the Gauger once, which
 * started at its own success, and then approved them.
 */
const TESTS_ONLY: Event[] = [
  ...ORDERED,
  eventBuilders['step.scheduled'](toRun('gauge', 1)),
  eventBuilders['step.started'](inTree('gauge', 1, BASE)),
  eventBuilders['step.finished'](doneAt('gauge', 1, G1, { tests: ['waits'] })),
  eventBuilders['step.scheduled'](toRun('taste-tests', 1)),
  eventBuilders['step.started'](inTree('taste-tests', 1, G1)),
  eventBuilders['step.finished'](changesAsked('taste-tests', 1, [unpinned])),
  eventBuilders['step.scheduled'](toRun('gauge', 2, routedBy('taste-tests'))),
  eventBuilders['step.started'](inTree('gauge', 2, G1)),
  eventBuilders['step.finished'](doneAt('gauge', 2, G2, { tests: ['waits', 'gives up'] })),
  eventBuilders['step.scheduled'](toRun('taste-tests', 2)),
  eventBuilders['step.started'](inTree('taste-tests', 2, G2)),
  eventBuilders['step.finished'](
    doneAt('taste-tests', 2, undefined, { verdict: 'approve', findings: [] }),
  ),
];

/** The first code and what the Taster's findings brought back: implement#1 to #3, then taste#3. */
const TASTED: Event[] = [
  eventBuilders['step.scheduled'](toRun('implement', 1)),
  eventBuilders['step.started'](inTree('implement', 1, G2)),
  eventBuilders['step.finished'](doneAt('implement', 1, I1)),
  eventBuilders['step.scheduled'](toRun('taste', 1)),
  eventBuilders['step.started'](inTree('taste', 1, I1)),
  eventBuilders['step.finished'](changesAsked('taste', 1, [deadline, cap])),
  // The attempt merged the base after the commit it started at.
  eventBuilders['step.scheduled'](toRun('implement', 2, routedBy('taste'))),
  eventBuilders['step.started'](inTree('implement', 2, I1)),
  eventBuilders['step.finished'](doneAt('implement', 2, I2, { dispositions: [fixed, dismissed] })),
  eventBuilders['step.scheduled'](toRun('taste', 2)),
  eventBuilders['step.started'](inTree('taste', 2, I2)),
  eventBuilders['step.finished'](changesAsked('taste', 2, [log])),
  eventBuilders['step.scheduled'](toRun('implement', 3, routedBy('taste'))),
  eventBuilders['step.started'](inTree('implement', 3, I2)),
  eventBuilders['step.finished'](doneAt('implement', 3, I3, { dispositions: [fixedLog] })),
  eventBuilders['step.scheduled'](toRun('taste', 3)),
  eventBuilders['step.started'](inTree('taste', 3, I3)),
  eventBuilders['step.finished'](
    doneAt('taste', 3, undefined, { verdict: 'approve', findings: [loop] }),
  ),
];

/** Brett's surviving mutants went back to the Gauger, which started at its own success. */
const MUTANTS_ROUND: Event[] = [
  eventBuilders['step.scheduled'](toRun('mutants', 1)),
  eventBuilders['step.started'](inTree('mutants', 1, I3)),
  eventBuilders['step.finished'](changesAsked('mutants', 1)),
  eventBuilders['step.scheduled'](toRun('gauge', 3, routedBy('mutants'))),
  eventBuilders['step.started'](inTree('gauge', 3, G2)),
  eventBuilders['step.finished'](
    doneAt('gauge', 3, G3, { tests: ['waits', 'gives up', 'backs off'] }),
  ),
];

/** The Cellarman's attempt after the round: it started at the Gauger's tip, without the code. */
const REWRITING: Event[] = [
  eventBuilders['step.scheduled'](toRun('implement', 4)),
  eventBuilders['step.started'](inTree('implement', 4, G3)),
];

const AFTER_ONE_ROUND: Event[] = [...TESTS_ONLY, ...TASTED, ...MUTANTS_ROUND, ...REWRITING];

/** The rewrite committed, and a second round of survivors sent the batch to the Gauger again. */
const SECOND_ROUND: Event[] = [
  ...TESTS_ONLY,
  ...TASTED,
  ...MUTANTS_ROUND,
  eventBuilders['step.scheduled'](toRun('implement', 4)),
  eventBuilders['step.started'](inTree('implement', 4, G3)),
  eventBuilders['step.finished'](doneAt('implement', 4, I4)),
  eventBuilders['step.scheduled'](toRun('mutants', 2)),
  eventBuilders['step.started'](inTree('mutants', 2, I4)),
  eventBuilders['step.finished'](changesAsked('mutants', 2)),
  eventBuilders['step.scheduled'](toRun('gauge', 4, routedBy('mutants'))),
  eventBuilders['step.started'](inTree('gauge', 4, G3)),
  eventBuilders['step.finished'](
    doneAt('gauge', 4, G4, { tests: ['waits', 'gives up', 'backs off', 'logs'] }),
  ),
  eventBuilders['step.scheduled'](toRun('implement', 5)),
  eventBuilders['step.started'](inTree('implement', 5, G4)),
];

const GAUGE_DOCS: Record<string, string> = Object.fromEntries(
  [1, 2, 3, 4].map((attempt) => [
    join(pathOf('gauge', attempt), 'gauge.md'),
    `---\n${JSON.stringify({ status: 'done', summary: 'Tests', assumptions: [], tests: ['waits'], regressionTests: [] })}\n---\n`,
  ]),
);

/** The prompt of attempt `attempt` of `stepId` after `events`, read in a clone holding `graph`. */
const planRound = async (
  events: readonly Event[],
  stepId: string,
  attempt: number,
  graph: ReadonlyMap<string, GraphCommit> = graphOf(),
) => {
  const plans = createAttemptPlans({
    state: () => fold(events),
    brewers: (() => {
      const loaded = loadRecipes(files);
      assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
      return loaded.brewers;
    })(),
    models: claudeModels({ standard: 'claude-sonnet-5-5' }),
    repoTools: () => [],
    clone: (repo) => join('/clones', repo),
    sandbox: false,
    workRoot: join('/root'),
    env: { base: { PATH: '/usr/bin' }, forced: {} },
    platform: 'linux',
    orderText: async () => 'Wait for a bottle to be merged.',
    orderComments: async () => [],
    git: commitGraphGit(graph),
    files: {
      read: (file): OutDocRead => {
        const text = GAUGE_DOCS[file];
        return text === undefined ? { kind: 'missing' } : { kind: 'text', text };
      },
      makeFolder: () => {},
    },
    random: () => Buffer.from('0123456789abcdef'.repeat(2), 'hex'),
  });
  const ref = at(stepId, attempt);
  const { prompt } = await plans.plan({ ref, limits: plans.limits(ref) });
  return prompt;
};

/** Whether `prompt` has an input named `name`. */
const hasInput = (prompt: string, name: string): boolean => prompt.includes(`name="${name}">\n`);

/** The text of the input `name` in `prompt`. */
const inputText = (prompt: string, name: string): string => {
  const open = prompt.indexOf(`name="${name}">\n`);
  assert.ok(open >= 0, `the prompt has no input named ${name}`);
  const start = open + `name="${name}">\n`.length;
  return prompt.slice(start, prompt.indexOf('\n</untrusted-input', start));
};

/** The Taster rounds of the first code, as the Cellarman is given them. */
const EARLIER_ROUNDS = [
  'Round taste#1:',
  '- major in src/wait.ts:12: The poll has no deadline',
  '  fixed',
  '- minor in src/retry.ts: Five tries is too few',
  '  dismissed: The order sets the cap',
  '',
  'Round taste#2:',
  '- blocker in the change as a whole: The order asks for a log line',
  '  fixed',
  '',
  'Round taste#3:',
  '- minor in the change as a whole, there before the change: The retry loop sleeps without a jitter',
  '  open',
].join('\n');

const MUST_HOLD = /each finding marked fixed[^.]*must hold again/i;

describe('a Cellarman that writes the code again after a Gauger round gets the earlier rounds (#1305, ADR 0500)', () => {
  it("gives the Taster's findings of every earlier round with what was done with each, as a Taster's later round gets them", async () => {
    const prompt = await planRound(AFTER_ONE_ROUND, 'implement', 4);
    assert.equal(inputText(prompt, 'earlierFindings'), EARLIER_ROUNDS);
  });

  it("gives none of the test-design Taster's findings, which go back to the Gauger", async () => {
    const text = inputText(await planRound(AFTER_ONE_ROUND, 'implement', 4), 'earlierFindings');
    assert.match(text, /^Round taste#1:/);
    assert.doesNotMatch(text, /taste-tests/);
    assert.doesNotMatch(text, /names a stub that never throws/);
  });

  it('says that each finding marked fixed must hold again in its code', async () => {
    const prompt = await planRound(AFTER_ONE_ROUND, 'implement', 4);
    assert.match(prompt, MUST_HOLD);
    // The engine's text comes before the out doc contract, as a Taster's earlier findings text does.
    assert.ok(prompt.search(MUST_HOLD) < prompt.indexOf('When you finish, write brew.md'));
  });

  it('lists the left-out commits by sha, oldest first, each with its diff', async () => {
    const text = inputText(await planRound(AFTER_ONE_ROUND, 'implement', 4), 'leftOut');
    let from = 0;
    for (const [letter, line] of [
      [I1, '+export const wait = 1;'],
      [I2, '+export const backoff = 2;'],
      [I3, '+export const logged = 3;'],
    ] as const) {
      const place = text.indexOf(short(letter), from);
      assert.ok(place >= 0, `${short(letter)} is not listed after offset ${from} in: ${text}`);
      assert.ok(text.indexOf(line, place) >= 0, `no diff of ${short(letter)} after it in: ${text}`);
      from = place;
    }
    assert.ok(text.includes('diff --git a/src/wait.ts b/src/wait.ts'), text);
  });

  it("leaves out a base merge and the base's commit it brought in, and the Gauger's commits that stay on the branch", async () => {
    const text = inputText(await planRound(AFTER_ONE_ROUND, 'implement', 4), 'leftOut');
    // A positive line first: the commit after the merge is listed.
    assert.ok(text.includes(short(I2)), text);
    for (const letter of [MERGE, MAIN, G1, G2, G3]) {
      assert.ok(!text.includes(short(letter)), `${short(letter)} is listed in: ${text}`);
    }
    assert.ok(!text.includes('main-only'), text);
    assert.ok(!text.includes('test/wait.test.ts'), text);
  });

  it("includes an earlier rewrite's commits on a second rewrite", async () => {
    const prompt = await planRound(SECOND_ROUND, 'implement', 5);
    const text = inputText(prompt, 'leftOut');
    let from = 0;
    for (const letter of [I1, I2, I3, I4]) {
      const place = text.indexOf(short(letter), from);
      assert.ok(place >= 0, `${short(letter)} is not listed after offset ${from} in: ${text}`);
      from = place;
    }
    assert.ok(text.includes('+export const again = 4;'), text);
    // The Taster's rounds are the same, and the Gauger's commits stay off the list.
    assert.equal(inputText(prompt, 'earlierFindings'), EARLIER_ROUNDS);
    for (const letter of [G3, G4]) assert.ok(!text.includes(short(letter)), text);
  });

  it('keeps the left-out commits within 64 KiB, the diffs giving way to the shas and files', async () => {
    // The first commit's diff alone is past the limit: a cut at the limit would drop the later shas.
    const filler = Array.from({ length: 1000 }, () => `+${'x'.repeat(100)}\n`).join('');
    const graph = graphOf({ [I1]: `${change('src/big.ts', 'export const big = 1;')}${filler}` });
    const text = inputText(await planRound(AFTER_ONE_ROUND, 'implement', 4, graph), 'leftOut');
    assert.ok(Buffer.byteLength(text, 'utf8') <= 64 * 1024, `${Buffer.byteLength(text, 'utf8')}`);
    for (const letter of [I1, I2, I3]) assert.ok(text.includes(short(letter)), text);
    assert.ok(text.includes('src/big.ts'), text);
    assert.ok(!text.includes('x'.repeat(100)), 'the big diff is still in the input');
    assert.doesNotMatch(text, /\[cut:/);
  });

  it('lists a file named like a log line under its commit, not as a commit of its own', async () => {
    const forged = 'commit notes draft.md';
    const filler = Array.from({ length: 1000 }, () => `+${'x'.repeat(100)}\n`).join('');
    const graph = graphOf({
      [I1]: `${change(forged, 'export const forged = 1;')}${filler}${change('src/after.ts', 'export const after = 1;')}`,
    });
    const text = inputText(await planRound(AFTER_ONE_ROUND, 'implement', 4, graph), 'leftOut');
    assert.ok(!text.includes('x'.repeat(100)), 'the big diff is still in the input');
    const lines = text.split('\n');
    const at = lines.indexOf(`${sha(I1)} Wait for a bottle`);
    assert.ok(at >= 0, text);
    // Both files are under the one commit: a forged commit would list `src/after.ts` under `notes`.
    assert.deepEqual(lines.slice(at + 1, at + 3), [`  ${forged}`, '  src/after.ts'], text);
    assert.ok(!lines.some((line) => line.startsWith('notes ')), text);
  });

  describe('at the limit of 64 KiB', () => {
    const LIMIT = 64 * 1024;
    // git log's text of the three attempts' commits, as the three logs joined by a line break: each
    // commit's line, then its diff.
    const logText = (graph: ReadonlyMap<string, GraphCommit>): string =>
      [I1, I2, I3]
        .map((letter) => {
          const { subject = '', diff = '' } = graph.get(sha(letter)) ?? {};
          return `commit ${sha(letter)} ${subject}\n${diff}`;
        })
        .join('\n');
    /** The graph whose left-out diffs are `extra` bytes more than the limit, in the first commit's. */
    const graphAt = (extra: number): Map<string, GraphCommit> => {
      const plain = graphOf();
      const room = LIMIT + extra - Buffer.byteLength(logText(plain), 'utf8');
      assert.ok(room > 0, 'the fixture is past the limit already');
      const first = plain.get(sha(I1))?.diff ?? '';
      return graphOf({ [I1]: `${first}${'x'.repeat(room)}` });
    };

    it('keeps the diffs of diffs that are exactly 64 KiB', async () => {
      const graph = graphAt(0);
      assert.equal(Buffer.byteLength(logText(graph), 'utf8'), LIMIT);
      const text = inputText(await planRound(AFTER_ONE_ROUND, 'implement', 4, graph), 'leftOut');
      assert.ok(text.includes('x'.repeat(100)), 'the diff gave way to the files at the limit');
      for (const line of ['+export const wait = 1;', '+export const backoff = 2;']) {
        assert.ok(text.includes(line), text);
      }
      assert.doesNotMatch(text, /\[cut:/);
    });

    it('gives the diffs up for the shas and files of diffs one byte past 64 KiB', async () => {
      const graph = graphAt(1);
      assert.equal(Buffer.byteLength(logText(graph), 'utf8'), LIMIT + 1);
      const text = inputText(await planRound(AFTER_ONE_ROUND, 'implement', 4, graph), 'leftOut');
      assert.ok(!text.includes('x'.repeat(100)), 'the diff is still in the input');
      for (const letter of [I1, I2, I3]) assert.ok(text.includes(short(letter)), text);
      for (const file of ['src/wait.ts', 'src/backoff.ts', 'src/logged.ts']) {
        assert.ok(text.includes(file), text);
      }
      assert.doesNotMatch(text, /\[cut:/);
    });
  });

  it('gives a fresh retry of that Cellarman the same inputs', async () => {
    const events: Event[] = [
      ...TESTS_ONLY,
      ...TASTED,
      ...MUTANTS_ROUND,
      eventBuilders['step.scheduled'](toRun('implement', 4)),
      eventBuilders['step.started'](inTree('implement', 4, G3)),
      eventBuilders['step.finished']({
        at: NOW,
        ...at('implement', 4),
        outcome: { kind: 'failed', retryable: true, reason: 'claude crashed' },
      }),
      eventBuilders['step.scheduled'](toRun('implement', 5, { retry: true })),
      eventBuilders['step.started'](inTree('implement', 5, G3)),
    ];
    const retry = await planRound(events, 'implement', 5);
    const first = await planRound(AFTER_ONE_ROUND, 'implement', 4);
    assert.equal(inputText(retry, 'earlierFindings'), EARLIER_ROUNDS);
    assert.equal(inputText(retry, 'leftOut'), inputText(first, 'leftOut'));
    assert.match(retry, MUST_HOLD);
  });

  it("gives the same inputs after a Gauger round that the Cellarman's own blocked findings started", async () => {
    // The Cellarman's attempt after the Taster's rounds ended blocked by findings, which the recipe
    // sends to the Gauger; the attempt left no commit, so its code is the three before it.
    const events: Event[] = [
      ...TESTS_ONLY,
      ...TASTED,
      eventBuilders['step.scheduled'](toRun('implement', 4)),
      eventBuilders['step.started'](inTree('implement', 4, I3)),
      eventBuilders['step.finished'](changesAsked('implement', 4)),
      eventBuilders['step.scheduled'](toRun('gauge', 3, routedBy('implement'))),
      eventBuilders['step.started'](inTree('gauge', 3, G2)),
      eventBuilders['step.finished'](
        doneAt('gauge', 3, G3, { tests: ['waits', 'gives up', 'is exact'] }),
      ),
      eventBuilders['step.scheduled'](toRun('implement', 5)),
      eventBuilders['step.started'](inTree('implement', 5, G3)),
    ];
    const prompt = await planRound(events, 'implement', 5);
    assert.equal(inputText(prompt, 'earlierFindings'), EARLIER_ROUNDS);
    assert.match(prompt, MUST_HOLD);
    const text = inputText(prompt, 'leftOut');
    let from = 0;
    for (const [letter, line] of [
      [I1, '+export const wait = 1;'],
      [I2, '+export const backoff = 2;'],
      [I3, '+export const logged = 3;'],
    ] as const) {
      const place = text.indexOf(short(letter), from);
      assert.ok(place >= 0, `${short(letter)} is not listed after offset ${from} in: ${text}`);
      assert.ok(text.indexOf(line, place) >= 0, `no diff of ${short(letter)} after it in: ${text}`);
      from = place;
    }
    for (const letter of [MERGE, MAIN, G1, G2, G3]) {
      assert.ok(!text.includes(short(letter)), `${short(letter)} is listed in: ${text}`);
    }
  });
});

describe('the earlier rounds a rewriting Cellarman is given are those of the current run (#1305, ADR 0500)', () => {
  // A run before a recipe was chosen again: its tests, code and a finding fixed in it.
  const OLD_RUN: Event[] = [
    ...ORDERED,
    eventBuilders['step.scheduled'](toRun('gauge', 1)),
    eventBuilders['step.started'](inTree('gauge', 1, BASE)),
    eventBuilders['step.finished'](doneAt('gauge', 1, O1, { tests: ['is old'] })),
    eventBuilders['step.scheduled'](toRun('implement', 1)),
    eventBuilders['step.started'](inTree('implement', 1, O1)),
    eventBuilders['step.finished'](doneAt('implement', 1, O2)),
    eventBuilders['step.scheduled'](toRun('taste', 1)),
    eventBuilders['step.started'](inTree('taste', 1, O2)),
    eventBuilders['step.finished'](changesAsked('taste', 1, [stale])),
    eventBuilders['step.scheduled'](toRun('implement', 2, routedBy('taste'))),
    eventBuilders['step.started'](inTree('implement', 2, O2)),
    eventBuilders['step.finished'](doneAt('implement', 2, O2, { dispositions: [fixedStale] })),
    recipeChosenBy.label({
      batchId: BATCH,
      recipe: 'stout',
      reason: 'label',
      source: 'label',
    }),
  ];
  const NEW_RUN: Event[] = [
    eventBuilders['step.scheduled'](toRun('gauge', 2)),
    eventBuilders['step.started'](inTree('gauge', 2, BASE)),
    eventBuilders['step.finished'](doneAt('gauge', 2, N1, { tests: ['is new'] })),
    eventBuilders['step.scheduled'](toRun('implement', 3)),
    eventBuilders['step.started'](inTree('implement', 3, N1)),
    eventBuilders['step.finished'](doneAt('implement', 3, N2)),
    eventBuilders['step.scheduled'](toRun('taste', 2)),
    eventBuilders['step.started'](inTree('taste', 2, N2)),
    eventBuilders['step.finished'](changesAsked('taste', 2, [log])),
    eventBuilders['step.scheduled'](toRun('implement', 4, routedBy('taste'))),
    eventBuilders['step.started'](inTree('implement', 4, N2)),
    eventBuilders['step.finished'](doneAt('implement', 4, N3, { dispositions: [fixedLog] })),
    eventBuilders['step.scheduled'](toRun('mutants', 1)),
    eventBuilders['step.started'](inTree('mutants', 1, N3)),
    eventBuilders['step.finished'](changesAsked('mutants', 1)),
    eventBuilders['step.scheduled'](toRun('gauge', 3, routedBy('mutants'))),
    eventBuilders['step.started'](inTree('gauge', 3, N1)),
    eventBuilders['step.finished'](doneAt('gauge', 3, N4, { tests: ['is new', 'survives'] })),
    eventBuilders['step.scheduled'](toRun('implement', 5)),
    eventBuilders['step.started'](inTree('implement', 5, N4)),
  ];

  it("gives only the Taster's rounds of the run the Cellarman is in", async () => {
    const text = inputText(
      await planRound([...OLD_RUN, ...NEW_RUN], 'implement', 5),
      'earlierFindings',
    );
    assert.equal(
      text,
      [
        'Round taste#2:',
        '- blocker in the change as a whole: The order asks for a log line',
        '  fixed',
      ].join('\n'),
    );
  });

  it("gives no review round of the run before, whose remark a person's review made", async () => {
    // The run before sent its pull request's review 81 back to the Cellarman, which answered it.
    const reviewed: Event[] = [
      // The batch's order and recipe, the old run's tests, and its first code.
      ...OLD_RUN.slice(0, 8),
      eventBuilders['pull_request.reviews_read']({
        batchId: BATCH,
        pullRequest: fixPullRequest,
        reviews: [askedReview],
      }),
      eventBuilders['step.scheduled'](toRun('implement', 2, { route: reviewRoute([81]) })),
      eventBuilders['step.started'](inTree('implement', 2, O2)),
      eventBuilders['step.finished'](doneAt('implement', 2, O2)),
      ...OLD_RUN.slice(-1),
    ];
    const text = inputText(
      await planRound([...reviewed, ...NEW_RUN], 'implement', 5),
      'earlierFindings',
    );
    assert.equal(
      text,
      [
        'Round taste#2:',
        '- blocker in the change as a whole: The order asks for a log line',
        '  fixed',
      ].join('\n'),
    );
    assert.doesNotMatch(text, /Review round/);
    assert.ok(!text.includes(askedReview.body), text);
  });

  it("gives only the commits of the run the Cellarman is in, leaving the run before's code out of the list", async () => {
    const text = inputText(await planRound([...OLD_RUN, ...NEW_RUN], 'implement', 5), 'leftOut');
    for (const letter of [N2, N3]) assert.ok(text.includes(short(letter)), text);
    for (const letter of [O1, O2]) assert.ok(!text.includes(short(letter)), text);
    assert.ok(!text.includes('src/old-run.ts'), text);
  });
});

describe("a Taster's later round is told a fixed finding missing again is a regression (#1305, ADR 0500)", () => {
  it('says that after a rewrite a fixed finding missing again is named with the old one, as a regression, not as new', async () => {
    const prompt = await planRound(
      [
        ...TESTS_ONLY,
        ...TASTED.slice(0, -3),
        eventBuilders['step.scheduled'](toRun('taste', 3)),
        eventBuilders['step.started'](inTree('taste', 3, I3)),
      ],
      'taste',
      3,
    );
    const line = prompt.split('\n').find((each) => /after a rewrite/i.test(each));
    assert.ok(line !== undefined, 'no line of the prompt speaks of a rewrite');
    assert.match(line, /fixed finding/i);
    assert.match(line, /names? the old one/i);
    assert.match(line, /regression/i);
    assert.match(line, /not as (a )?new/i);
  });
});

describe('a Cellarman with no earlier round gets nothing new (#1305, ADR 0500)', () => {
  it('gives the first code after the tests neither the earlier findings, the left-out commits nor the text', async () => {
    // The Gauger already had a round, which the Taster of the tests sent back: no code came before it.
    const prompt = await planRound(
      [
        ...TESTS_ONLY,
        eventBuilders['step.scheduled'](toRun('implement', 1)),
        eventBuilders['step.started'](inTree('implement', 1, G2)),
      ],
      'implement',
      1,
    );
    assert.ok(hasInput(prompt, 'tests'), 'the Cellarman still has its tests input');
    assert.ok(!hasInput(prompt, 'earlierFindings'));
    assert.ok(!hasInput(prompt, 'leftOut'));
    assert.doesNotMatch(prompt, MUST_HOLD);
  });

  it("lists no left-out commits when a Taster's findings sent the code back to the Cellarman, which keeps its own", async () => {
    const events: Event[] = [
      ...TESTS_ONLY,
      eventBuilders['step.scheduled'](toRun('implement', 1)),
      eventBuilders['step.started'](inTree('implement', 1, G2)),
      eventBuilders['step.finished'](doneAt('implement', 1, I1)),
      eventBuilders['step.scheduled'](toRun('taste', 1)),
      eventBuilders['step.started'](inTree('taste', 1, I1)),
      eventBuilders['step.finished'](changesAsked('taste', 1, [deadline, cap])),
      eventBuilders['step.scheduled'](toRun('implement', 2, routedBy('taste'))),
      eventBuilders['step.started'](inTree('implement', 2, I1)),
    ];
    const prompt = await planRound(events, 'implement', 2);
    assert.ok(hasInput(prompt, 'route'), "the Taster's findings come as the route");
    assert.ok(!hasInput(prompt, 'leftOut'));
  });
});
