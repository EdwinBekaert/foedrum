// The edges of the one mutants send-back: which Taster's findings a survivor round holds, which
// survivors of a refused round a follow-up still lists, and where a held round is read. The command
// log is the real one on a store in memory, and no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  earlierFindingsInput,
  earlierRoundsOf,
  earlierRoundsOfSteps,
} from '../../src/brewers/attempt-rounds.ts';
import { lastingLines } from '../../src/cli/serve-lines.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { mutantsCapEffects } from '../../src/engine/mutants-cap.ts';
import { pullRequestKey } from '../../src/engine/pull-request.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Recipes } from '../../src/engine/recipes.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import { editOf } from '../../src/engine/survivors.ts';
import type { MutantRecord } from '../../src/schemas/events.ts';
import { recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { done } from '../helpers/follow-on-endings.ts';
import { mutantsHost } from '../helpers/mutants-host.ts';
import { mutantRecord } from '../helpers/readings.ts';
import { brewerStep, checkStep } from '../helpers/recipe-steps.ts';
import { blockedOn, clampSurvivor as clamp } from '../helpers/survivor-rounds.ts';

const batchId = '12-1';
const now = new Date('2026-12-22T09:00:00.000Z');
const defaults = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));

const lived = blockedOn(clamp.file, clamp.line, 'the tests let a mutant survive');
/** A round the red proof refused only because no new test kills a survivor. */
const killsNone: Ending = {
  kind: 'failed',
  retryable: false,
  reason: 'the red proof of step implement failed: no new test fails on a surviving mutant: x',
};

/** The command log of one batch of `recipe`, and what a test does with it. */
function batchOf(recipes: () => Recipes, recipe: string) {
  let store: EventStore;
  let log: CommandLog;
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes: recipes() });
    accept({ kind: 'order', batchId, order: { issue: 12 } });
    accept({ kind: 'route', batchId, recipe, reason: 'label', source: 'label' });
  });
  afterEach(() => store.close());

  const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = log.issue(command, now);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  const scheduled = (): { stepId: string; attempt: number }[] =>
    [...(log.state().batches.get(batchId)?.steps.values() ?? [])].flatMap((step) =>
      [...step.attempts.values()]
        .filter(({ phase }) => phase === 'scheduled')
        .map(({ attempt }) => ({ stepId: step.id, attempt })),
    );
  const start = (stepId: string) => {
    const next = scheduled().find((each) => each.stepId === stepId);
    assert.ok(next !== undefined, `${stepId} is not scheduled: ${JSON.stringify(scheduled())}`);
    const ref = { batchId, ...next };
    const worktree = {
      repo: 'acme/web',
      path: `/w/${stepId}`,
      branch: stepId,
      commit: 'c'.repeat(40),
    };
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({
        at: '2026-12-22T08:00:00.000Z',
        ...ref,
        worktree,
      }),
    });
    return ref;
  };
  const run = (stepId: string, ending: Ending, mutants?: readonly MutantRecord[]): void => {
    const ref = start(stepId);
    accept({ kind: 'finish', ...ref, ending, ...(mutants === undefined ? {} : { mutants }) });
  };
  return { accept, scheduled, start, run, state: () => log.state() };
}

describe('the follow-up for the survivors of a round that killed none', () => {
  const recipes = fakeRecipes({
    tasted: fakeRecipe({
      steps: ['implement', 'brett', 'taste'],
      blockingBrett: ['brett'],
      routes: { brett: { findings: 'implement' }, taste: { findings: 'implement' } },
      maxRounds: 1,
      pullRequests: ['https://github.com/acme/web/pull/31'],
    }),
  });
  const { accept, run, state } = batchOf(() => recipes, 'tasted');

  /** The bodies of the issues and notes that applying each effect due writes. */
  const posted = async () => {
    const { host, issues, comments } = mutantsHost();
    const effects = mutantsCapEffects({ host, recipes, subOrderLines: 1500 });
    for (const key of effects.due(state(), batchId)) {
      const encoded = effectKey.encode(key);
      await effects.target.find(encoded);
      await effects.target.apply(encoded);
    }
    return {
      issues: issues().map(({ body }) => body ?? ''),
      notes: comments.map(({ body }) => body),
    };
  };
  /** `taste` passes, and the batch's pull request opens and merges. */
  const ship = (): void => {
    run('taste', done());
    const url = 'https://github.com/acme/web/pull/31';
    const key = effectKey.encode(pullRequestKey(batchId));
    accept({ kind: 'record', event: eventBuilders['effect.applied']({ key, result: url }) });
    accept({
      kind: 'record',
      event: eventBuilders['pull_request.ended']({ batchId, pullRequest: url, state: 'merged' }),
    });
  };

  /** Brett's survivor went back once, and that round's tests killed none. */
  const refusedRound = (): void => {
    run('implement', done());
    run('brett', lived, [clamp]);
    run('implement', killsNone);
  };

  it('is due once a later run ends, not after one that failed', async () => {
    refusedRound();
    run('brett', { kind: 'failed', retryable: true, reason: 'the runner was lost' });
    assert.deepStrictEqual((await posted()).issues, []);
    run('brett', done(), []);
    ship();
    const { issues } = await posted();
    assert.equal(issues.length, 1);
    assert.match(issues[0] ?? '', /clamp at ten/);
  });

  it('lists a survivor that only a run before the one that sent it back had killed', async () => {
    run('implement', done());
    run('brett', done(), [{ ...clamp, verdict: { kind: 'killed', by: 'clamps at ten' } }]);
    run('taste', blockedOn('src/name.ts', 1, 'rename the helper'));
    refusedRound();
    run('brett', done(), []);
    ship();
    const { issues } = await posted();
    assert.equal(issues.length, 1);
    assert.match(issues[0] ?? '', /clamp at ten/);
  });

  it('leaves out a survivor a later run timed out on', async () => {
    refusedRound();
    run('brett', done(), [{ ...clamp, verdict: { kind: 'timedOut' } }]);
    ship();
    assert.deepStrictEqual((await posted()).issues, []);
  });

  it('drops a survivor a later run killed, though an earlier run left it to file', async () => {
    refusedRound();
    run('brett', done(), []);
    run('taste', blockedOn('src/name.ts', 1, 'rename the helper'));
    run('implement', done());
    run('brett', done(), [{ ...clamp, verdict: { kind: 'killed', by: 'clamps at ten' } }]);
    ship();
    assert.deepStrictEqual(await posted(), { issues: [], notes: [] });
  });
});

describe('how a Brett run reads once its send-back is used up (#2241)', () => {
  const recipes = fakeRecipes({
    mutated: fakeRecipe({
      steps: ['implement', 'brett', 'taste'],
      blockingBrett: ['brett'],
      routes: { brett: { findings: 'implement' } },
      maxRounds: 1,
    }),
  });
  const { accept, run, start, state } = batchOf(() => recipes, 'mutated');

  // Two survivors and one killed mutant in the last run, one survivor in the run before it.
  const lastRun = [
    clamp,
    mutantRecord({ file: 'src/clamp.ts', line: 9, description: 'drop the floor' }),
    mutantRecord({
      file: 'src/clamp.ts',
      line: 11,
      description: 'negate the sign',
      verdict: { kind: 'killed', by: 'keeps the sign' },
    }),
  ];
  const sentBack = (): void => {
    run('implement', done());
    run('brett', lived, [clamp]);
  };

  const batch = () => {
    const found = state().batches.get(batchId);
    assert.ok(found);
    return found;
  };
  const statusLines = (): string[] =>
    renderStatus(batch(), ['implement', 'brett', 'taste']).split('\n');
  const stepLine = (): string => statusLines().find((line) => /^- \S+ `brett`: /.test(line)) ?? '';
  /** What the list of steps run says of `name`, up to the next step. */
  const onPath = (name: string): string =>
    statusLines()
      .flatMap((line) => line.split(' → '))
      .find((part) => part.includes(`\`${name}\``)) ?? '';
  /** The line `foedrum serve` says as the scheduled Brett attempt ends with `mutants`. */
  const servedAs = (mutants: readonly MutantRecord[]): string => {
    const ref = start('brett');
    const before = state();
    accept({ kind: 'finish', ...ref, ending: lived, mutants });
    const name = `brett #${ref.attempt} `;
    return lastingLines(before, state()).find((line) => line.includes(name)) ?? '';
  };

  it("says on the status comment's step line that the batch went on, and how many survivors it noted", () => {
    sentBack();
    run('implement', done());
    run('brett', lived, lastRun);
    const line = stepLine();
    assert.match(line, /\battempt 2\b/);
    assert.match(line, /went on/i);
    assert.match(line, /\b(noted 2 survivors|2 survivors noted)\b/i);
    assert.doesNotMatch(line, /❌|failed|blocked/);
  });

  it("marks that run as gone on, not failed, in the status comment's steps run", () => {
    sentBack();
    run('implement', done());
    run('brett', lived, lastRun);
    assert.match(onPath('brett #2'), /went on|noted/i);
    assert.doesNotMatch(onPath('brett #2'), /❌|failed|blocked/);
    assert.match(onPath('brett #1'), /❌ blocked \(findings\)/);
  });

  it('says on serve’s line that the batch went on, and how many survivors it noted', () => {
    sentBack();
    run('implement', done());
    const line = servedAs(lastRun);
    assert.match(line, /went on/i);
    assert.match(line, /\b(noted 2 survivors|2 survivors noted)\b/i);
    assert.doesNotMatch(line, /failed|blocked/);
  });

  it('shows the run that sends the batch back as blocked by findings on the status comment', () => {
    sentBack();
    assert.match(stepLine(), /^- ❌ `brett`: attempt 1 failed: blocked \(findings\)/);
    assert.match(onPath('brett #1'), /❌ blocked \(findings\)/);
  });

  it('says on serve’s line that the run that sends the batch back failed', () => {
    run('implement', done());
    assert.match(servedAs([clamp]), /brett #1 failed/);
  });
});

describe('what makes two mutant records one mutant', () => {
  it('tells records with no edit apart by their line', () => {
    const bare = mutantRecord({ line: 1 });
    assert.notEqual(editOf(bare), editOf({ ...bare, line: 2 }));
    assert.equal(editOf(bare), editOf({ ...bare, description: 'worded again' }));
  });
});

describe('which Taster a survivor round holds the findings of', () => {
  const taster = (id: string, lens: string) =>
    brewerStep(id, 'taster', { lens, onFindings: { goto: 'gauge', maxRounds: 1 } });
  const recipeOf = (...afterRed: unknown[]) => {
    const loaded = loadRecipes({
      ...defaults,
      recipes: [
        {
          path: 'recipes/proven.jsonc',
          text: recipeText(
            'proven',
            [
              brewerStep('gauge', 'gauger'),
              checkStep('red', 'test', { expect: 'fail', of: 'gauge' }),
              ...afterRed,
              brewerStep('implement', 'cellarman'),
              { action: 'openPullRequest' },
            ],
            { testFirst: true },
          ),
        },
      ],
    });
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    const recipe = loaded.recipes.find('proven');
    assert.ok(recipe);
    return recipe;
  };

  it('is a Taster on its own right after the red proof', () => {
    const recipe = recipeOf(
      taster('taste-tests', 'diff/test-design'),
      taster('taste-code', 'diff/correctness'),
    );
    assert.deepStrictEqual(recipe.proofBefore?.('taste-tests'), { red: 'red', proven: 'gauge' });
    assert.equal(recipe.proofBefore?.('taste-code'), undefined, 'it follows no red proof');
    assert.equal(recipe.proofBefore?.('implement'), undefined, 'it is no Taster');
    assert.equal(recipe.proofBefore?.('no-such-step'), undefined);
  });

  it('is no other brewer step, though it runs right after the red proof', () => {
    assert.equal(recipeOf().proofBefore?.('implement'), undefined);
  });

  it('is no Taster of a group, though the group follows the red proof', () => {
    const child = (id: string, lens: string) => brewerStep(id, 'taster', { lens });
    const recipe = recipeOf({
      id: 'tests',
      onFindings: { goto: 'gauge', maxRounds: 1 },
      parallel: [child('taste-tests', 'diff/test-design'), child('taste-code', 'diff/correctness')],
    });
    assert.equal(recipe.proofBefore?.('taste-tests'), undefined);
  });
});

describe('a held round among the earlier rounds', () => {
  const loaded = loadRecipes(defaults);
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  const { accept, scheduled, start, run, state } = batchOf(() => loaded.recipes, 'deep-brew');

  /** Runs each scheduled step to a success until `stepId` is the one scheduled. */
  const until = (stepId: string): void => {
    for (let ran = 0; ran < 20; ran++) {
      const [next] = scheduled();
      assert.ok(next, `nothing is scheduled before ${stepId}`);
      if (next.stepId === stepId) return;
      run(next.stepId, done());
    }
    assert.fail(`the batch never reached ${stepId}`);
  };

  /** Holds a finding of the Taster of the tests, which the final Taster then sends a test back on. */
  const heldThenSentBack = () => {
    until('mutants');
    run('mutants', lived, [clamp]);
    until('taste-tests');
    const held = start('taste-tests');
    accept({
      kind: 'finish',
      ...held,
      ending: blockedOn('test/clamp.test.ts', 4, 'The boundary at ten is never asserted'),
    });
    until('taste');
    run('taste', blockedOn('test/clamp.test.ts', 9, 'It cannot fail', [0]));
    return held;
  };

  it('stands once among those of its own step, which reads it as its own round', () => {
    const held = heldThenSentBack();
    // The test sent back makes the Taster of the tests review once more.
    until('taste-tests');
    const later = start('taste-tests');
    const batch = state().batches.get(batchId);
    assert.ok(batch);
    const steps = earlierRoundsOf(batch, later).map(({ step }) => step);
    assert.deepStrictEqual(
      steps.filter((step) => step === `taste-tests#${held.attempt}`),
      [`taste-tests#${held.attempt}`],
    );
  });

  it('reads as open when its place was answered only by a round that ran before it', () => {
    const asked = blockedOn('test/clamp.test.ts', 4, 'The boundary at ten is never asserted');
    // The final Taster raises the finding first and is answered, before the survivor round.
    until('taste');
    run('taste', asked);
    const [answering] = scheduled();
    assert.ok(answering);
    const dismissed = {
      file: 'test/clamp.test.ts',
      line: 4,
      disposition: 'dismissed',
      why: 'asserted in the sum test',
    };
    const output = { status: 'done', summary: 'Answered', assumptions: [] };
    run(answering.stepId, {
      kind: 'succeeded',
      output: { ...output, dispositions: [dismissed] },
    });
    until('mutants');
    run('mutants', lived, [clamp]);
    until('taste-tests');
    const held = start('taste-tests');
    accept({ kind: 'finish', ...held, ending: asked });
    until('taste');
    const later = start('taste');
    const batch = state().batches.get(batchId);
    assert.ok(batch);
    const rounds = earlierRoundsOf(batch, later).filter(
      ({ step }) => step === `taste-tests#${held.attempt}`,
    );
    assert.match(
      earlierFindingsInput('taste', rounds).text,
      /- major in test\/clamp\.test\.ts:4: [^\n]*\n {2}open$/,
    );
  });

  it('stands once among the rounds of several steps read together', () => {
    const held = heldThenSentBack();
    const batch = state().batches.get(batchId);
    assert.ok(batch);
    const steps = earlierRoundsOfSteps(batch, ['taste-tests', 'taste']).map(({ step }) => step);
    assert.deepStrictEqual(
      steps.filter((step) => step === `taste-tests#${held.attempt}`),
      [`taste-tests#${held.attempt}`],
    );
  });
});
