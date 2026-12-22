// What is read after a survivor round the red proof refused: the follow-up, the merge brief and a
// later Taster's earlier findings. The command log is the real one on a store in memory, and no
// process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { earlierFindingsInput, earlierRoundsOf } from '../../src/brewers/attempt-rounds.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import type { DriverEffects } from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { mergeBriefEffects } from '../../src/engine/merge-brief-post.ts';
import { mutantsCapEffects } from '../../src/engine/mutants-cap.ts';
import { pullRequestKey, pushKey } from '../../src/engine/pull-request.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Recipes } from '../../src/engine/recipes.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event, MutantRecord, SurvivorAnswer } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { done } from '../helpers/follow-on-endings.ts';
import { mutantRecord } from '../helpers/readings.ts';
import { blockedOn, clampSurvivor as clamp } from '../helpers/survivor-rounds.ts';

const batchId = '12-1';
const now = new Date('2026-12-22T09:00:00.000Z');
const at = '2026-12-22T08:00:00.000Z';
const head = 'a'.repeat(40);
const web = 'https://github.com/acme/web/pull/31';

const added = mutantRecord({
  file: 'src/add.ts',
  line: 2,
  original: 'return a + b;',
  replacement: 'return b + a;',
  description: 'swap the sum',
});
const halved = mutantRecord({
  file: 'src/half.ts',
  line: 3,
  original: 'return n / 2;',
  replacement: 'return n * 2;',
  description: 'double instead',
});

const lived = blockedOn(clamp.file, clamp.line, 'the tests let a mutant survive');
const refusal =
  'the red proof of step implement failed: no new test fails on a surviving mutant: x';
/** A round the red proof refused only because no new test kills a survivor. */
const killsNone: Ending = { kind: 'failed', retryable: false, reason: refusal };

const recipeOf = (maxRounds: number) =>
  fakeRecipe({
    steps: ['implement', 'red', 'brett', 'open'],
    checks: ['red'],
    actions: { open: 'openPullRequest' },
    blockingBrett: ['brett'],
    routes: { brett: { findings: 'implement' }, red: { failed: 'implement' } },
    maxRounds,
    pullRequests: [],
  });
const fakes = fakeRecipes({ once: recipeOf(1), twice: recipeOf(2) });

/** The command log of one batch of `recipe`, and what a test does with it. */
function batchOf(recipes: () => Recipes) {
  let store: EventStore;
  let log: CommandLog;
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes: recipes() });
  });
  afterEach(() => store.close());

  const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = log.issue(command, now);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  const order = (recipe: string): void => {
    accept({ kind: 'order', batchId, order: { issue: 12 } });
    accept({ kind: 'route', batchId, recipe, reason: 'label', source: 'label' });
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
    const worktree = { repo: 'acme/web', path: `/w/${stepId}`, branch: stepId, commit: head };
    accept({ kind: 'record', event: eventBuilders['step.started']({ at, ...ref, worktree }) });
    return ref;
  };
  const run = (
    stepId: string,
    ending: Ending = done(),
    found: { mutants?: readonly MutantRecord[]; survivorAnswers?: readonly SurvivorAnswer[] } = {},
  ): void => {
    const ref = start(stepId);
    accept({ kind: 'finish', ...ref, ending, ...found });
  };
  /** The open step pushes and opens the pull request, and the batch goes on tap. */
  const open = (): void => {
    const ref = start('open');
    const pushed = { branch: 'foedrum/12-1', commit: head, from: 'start' };
    const ledger = (key: Parameters<typeof effectKey.encode>[0], result: unknown): void =>
      accept({
        kind: 'record',
        event: eventBuilders['effect.applied']({ key: effectKey.encode(key), result }),
      });
    ledger(pushKey(batchId, 1), pushed);
    ledger(pullRequestKey(batchId), web);
    accept({ kind: 'finish', ...ref, ending: done() });
  };
  /** Appends `events` as they are, as a log holds what an earlier engine recorded. */
  const stored = (...events: Event[]): void =>
    store.withTransaction((tx) => {
      for (const event of events) tx.append(event);
    });
  return { accept, order, start, run, open, stored, state: () => log.state() };
}

/** The follow-up issues and the notes `effects` would post, each applied once. */
const followUps = async (recipes: Recipes, state: ReturnType<typeof batchOf>['state']) => {
  const issues: string[] = [];
  const notes: string[] = [];
  const effects: DriverEffects = mutantsCapEffects({
    host: {
      findIssue: async () => undefined,
      openIssue: async (_repo, _title, body) => {
        issues.push(body);
        return 40;
      },
      createLabel: async () => {},
      find: async () => undefined,
      create: async (_repo, _number, body) => {
        notes.push(body);
        return 900;
      },
    },
    recipes,
  });
  return { effects, issues, notes, keys: () => effects.due(state(), batchId) };
};

describe('the follow-up after a refused survivor round', () => {
  const { order, run, state } = batchOf(() => fakes);

  /** Brett's `survivors` went back once; the round wrote `dispositions` and red refused it. */
  const refusedRound = (
    survivors: readonly MutantRecord[],
    dispositions: { file: string; line: number; disposition: string; why: string }[] = [],
    survivorAnswers?: readonly SurvivorAnswer[],
    recipe = 'once',
  ): void => {
    order(recipe);
    run('implement');
    run('red');
    run('brett', lived, { mutants: survivors });
    const output = { status: 'done', summary: 'Tests', assumptions: [], dispositions };
    run(
      'implement',
      { kind: 'succeeded', output },
      survivorAnswers === undefined ? {} : { survivorAnswers },
    );
    run('red', killsNone);
  };

  it('lists no survivor the round dismissed, or answered with a test the engine saw kill it', async () => {
    refusedRound(
      [clamp, added, halved],
      [{ file: clamp.file, line: clamp.line, disposition: 'dismissed', why: 'equivalent' }],
      [
        {
          file: added.file,
          line: added.line,
          test: 'test/add.test.ts',
          verdict: { kind: 'killed', by: 'adds' },
        },
      ],
    );
    run('brett', done(), { mutants: [] });
    const { effects, issues, keys } = await followUps(fakes, state);
    for (const key of keys()) await effects.target.apply(effectKey.encode(key));
    assert.equal(issues.length, 1);
    assert.match(issues[0] ?? '', /double instead/);
    assert.doesNotMatch(issues[0] ?? '', /clamp at ten|swap the sum/);
  });

  it('claims no used-up send-backs when the route has one left', async () => {
    refusedRound([clamp], [], undefined, 'twice');
    run('brett', done(), { mutants: [] });
    const { effects, issues, keys } = await followUps(fakes, state);
    const [issue] = keys();
    assert.ok(issue);
    await effects.target.apply(effectKey.encode(issue));
    assert.match(issues[0] ?? '', /back to a round whose new tests killed none/);
    assert.doesNotMatch(issues[0] ?? '', /as often as its recipe allows/);
  });
});

describe('the note of the follow-up when the route has a send-back left', () => {
  const { accept, order, run, open, state } = batchOf(() => fakes);

  it('says a round killed none, not that the send-backs are used up', async () => {
    order('twice');
    run('implement');
    run('red');
    run('brett', lived, { mutants: [clamp] });
    run('implement');
    run('red', killsNone);
    run('brett', done(), { mutants: [] });
    open();
    const { effects, notes, keys } = await followUps(fakes, state);
    const [issue] = keys();
    assert.ok(issue);
    accept({
      kind: 'record',
      event: eventBuilders['effect.applied']({ key: effectKey.encode(issue), result: 40 }),
    });
    for (const key of keys().slice(1)) await effects.target.apply(effectKey.encode(key));
    assert.equal(notes.length, 1);
    assert.match(notes[0] ?? '', /^A round for the survivors of `brett` killed none/);
    assert.doesNotMatch(notes[0] ?? '', /used up/);
  });
});

describe('a refusal recorded before the batch went on past one', () => {
  const { order, start, run, stored, state } = batchOf(() => fakes);

  it('files nothing when the refused round was sent back again', async () => {
    order('once');
    run('implement');
    run('red');
    run('brett', lived, { mutants: [clamp] });
    run('implement');
    // As such a log holds it: the refused end, and the round its failed route scheduled.
    const refused = start('red');
    stored(
      eventBuilders['step.finished']({
        ...refused,
        at,
        outcome: { kind: 'failed', retryable: false, reason: refusal },
      }),
      eventBuilders['step.scheduled']({
        batchId,
        stepId: 'implement',
        attempt: 3,
        route: { from: 'red', why: 'failed' },
      }),
    );
    run('implement');
    run('red');
    run('brett', done(), { mutants: [] });
    const { keys } = await followUps(fakes, state);
    assert.deepStrictEqual(keys(), []);
  });
});

describe('the merge brief after a refused survivor round', () => {
  const { accept, order, run, open, state } = batchOf(() => fakes);

  it('says the red proof refused the round and the batch went on', async () => {
    order('once');
    run('implement');
    run('red', killsNone);
    run('brett', done(), { mutants: [] });
    open();
    accept({
      kind: 'record',
      event: eventBuilders['pull_request.checks_finished']({
        batchId,
        pullRequest: web,
        head,
        checks: [{ name: 'ci', kind: 'check_run', conclusion: 'success' }],
      }),
    });
    const briefs: string[] = [];
    const effects = mergeBriefEffects({
      host: {
        find: async () => undefined,
        create: async (_repo, _number, body) => {
          briefs.push(body);
          return 900;
        },
        title: async () => 'Clamp at ten',
        hidden: async () => assert.fail('no earlier brief'),
        hide: async () => assert.fail('no earlier brief'),
      },
      recipes: fakes,
      redProof: () => 'red',
    });
    for (const key of effects.due(state(), batchId)) {
      await effects.target.apply(effectKey.encode(key));
    }
    assert.equal(briefs.length, 1);
    assert.match(
      briefs[0] ?? '',
      /- Red proof `red`: refused, since no new test fails on a surviving mutant, and the batch went on\./,
    );
  });
});

describe('a held finding a later round answered', () => {
  const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  const { order, run, start, state } = batchOf(() => loaded.recipes);

  const scheduledStep = (): string => {
    const steps = [...(state().batches.get(batchId)?.steps.values() ?? [])];
    const next = steps.find((step) =>
      [...step.attempts.values()].some(({ phase }) => phase === 'scheduled'),
    );
    assert.ok(next, JSON.stringify(state().batches.get(batchId)?.lane));
    return next.id;
  };
  /** Runs each scheduled step to a success until `stepId` is the one scheduled. */
  const until = (stepId: string): void => {
    for (let ran = 0; ran < 20; ran++) {
      const next = scheduledStep();
      if (next === stepId) return;
      run(next);
    }
    assert.fail(`the batch never reached ${stepId}`);
  };

  it('is given with the latest answer at its place, not as open', () => {
    const place = 'test/clamp.test.ts';
    const asked = blockedOn(place, 4, 'The boundary at ten is never asserted');
    const answer = (why: string): Ending => ({
      kind: 'succeeded',
      output: {
        status: 'done',
        summary: 'Answered',
        assumptions: [],
        dispositions: [{ file: place, line: 4, disposition: 'dismissed', why }],
      },
    });
    order('deep-brew');
    until('mutants');
    run('mutants', lived, { mutants: [clamp] });
    until('taste-tests');
    run('taste-tests', asked);
    // The final Taster raises the same finding twice, and is answered twice.
    for (const why of ['asserted in the sum test', 'asserted in the clamp test']) {
      until('taste');
      run('taste', asked);
      run(scheduledStep(), answer(why));
    }
    until('taste');
    const later = start('taste');
    const batch = state().batches.get(batchId);
    assert.ok(batch);
    const { text } = earlierFindingsInput('taste', earlierRoundsOf(batch, later));
    assert.match(
      text,
      /Round taste-tests#2:\n- major in test\/clamp\.test\.ts:4: [^\n]*\n {2}dismissed: asserted in the clamp test/,
    );
  });
});
