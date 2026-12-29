// A batch on a named version of a recipe (`default/stocktake`) records that name; what is kept by the
// recipe's name alone, such as the findings file and a lesson's recipe, still finds it. Folded events
// and the real default recipe on fake worktrees: no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { answersOf } from '../../src/brewers/attempt-notes.ts';
import type { AttemptEnd } from '../../src/engine/brewer-runner.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { openDriver } from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { type Batch, fold } from '../../src/engine/fold.ts';
import { provable } from '../../src/engine/learning-list.ts';
import { MASH_OVERRIDE_REASON } from '../../src/engine/mash-in.ts';
import { projectReads, projectShelf } from '../../src/engine/project-shelf.ts';
import { learningAsked } from '../../src/engine/schedules.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { stocktakePlan } from '../../src/engine/stocktake.ts';
import {
  earlierRecorded,
  recordedKey,
  recordedStocktake,
} from '../../src/engine/stocktake-record.ts';
import type { Event } from '../../src/schemas/events.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { SOURCE, sourceEvents } from '../helpers/proof-store.ts';
import { loadedFrom } from '../helpers/shelf.ts';
import { reported, stocked, WALK_BATCH, walkEvents } from '../helpers/stocktake-walk.ts';
import { stateOf, stuckBatch } from '../helpers/stuck-reasons.ts';

const NAMED = 'default/stocktake';
const TIP = '1'.repeat(40);
const SHORT = 'abcdef012345';
const EARLIER = [SHORT, '6789'.repeat(7)].join('');

describe('a stocktake started by a label that names a version', () => {
  it("records its stocktake where its batch reads it, with the plain name's earlier findings", async () => {
    const files = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));
    const { recipes } = projectShelf(loadedFrom(files), {
      brewery: files,
      unsandboxed: false,
      counts: () => false,
      reads: projectReads(),
    });
    const now = new Date('2026-12-15T12:00:00.000Z');
    const store = openSqliteEventStore(':memory:');
    const intake = createCommandLog({ store, recipes });
    intake.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, now);
    const route = { recipe: NAMED, reason: 'label', source: 'label' } as const;
    const routed = intake.issue({ kind: 'route', batchId: 'b1', ...route }, now);
    assert.equal(routed.kind, 'accepted', JSON.stringify(routed));
    const earlier = reported('WHAT-open');
    const driver = await openDriver({
      store,
      recipes,
      runner: {
        start: () => ({ ended: new Promise<AttemptEnd>(() => {}), stop: () => {} }),
        progress: () => undefined,
      },
      worktrees: [
        {
          repo: 'acme/web',
          base: 'origin/main',
          manager: fakeWorktrees({ baseTip: () => TIP, resolveCommit: () => EARLIER }),
        },
      ],
      stocktake: {
        orderText: async () => 'acme/web\n',
        earlierText: async () =>
          JSON.stringify({
            repo: 'acme/web',
            recipes: { stocktake: { commit: SHORT, lenses: ['diff/security'] } },
            findings: [earlier],
          }),
      },
      reads: () => true,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      report: () => {},
    });
    try {
      await driver.drive();

      assert.equal(recordedStocktake(driver.state(), 'b1')?.commit, TIP);
      assert.deepStrictEqual(earlierRecorded(driver.state(), 'b1'), {
        commit: EARLIER,
        findings: [earlier],
      });
    } finally {
      driver.close();
      store.close();
    }
  });

  it("files its findings under the recipe's name alone", () => {
    const events = walkEvents([stocked('WHAT-new')]).map((event): Event => {
      if (event.type === 'batch.recipe_chosen') {
        return recipeChosenBy.label({ batchId: WALK_BATCH, recipe: NAMED, reason: 'label' });
      }
      if (event.type !== 'effect.applied') return event;
      const key = effectKey.encode(recordedKey(WALK_BATCH, NAMED));
      return eventBuilders['effect.applied']({ key, result: event.result });
    });

    const plan = stocktakePlan(fold(events), { batchId: WALK_BATCH, stepId: 'report', attempt: 1 });

    assert.equal(plan.recipe, 'stocktake');
    assert.deepStrictEqual(
      plan.findings.map((each) => (each as { recipe?: string }).recipe),
      ['stocktake'],
    );
  });
});

describe('a batch on a named version, asked for by its recipe', () => {
  it('counts as a learning batch of that recipe that asked, and of no other', () => {
    const name = 'default/repitch';
    const batch: Batch = {
      ...stuckBatch(
        { kind: 'blocked', stepId: 'crop', blockerKind: 'environment', summary: 'None' },
        ['retry'],
        { recipe: { name, reason: `the label recipe:${name}`, source: 'label' } },
      ),
      lane: { kind: 'on_tap', pullRequests: [] },
    };

    assert.equal(learningAsked(stateOf(batch), 41, 'repitch'), true);
    assert.equal(learningAsked(stateOf(batch), 41, 'stout'), false);
    // Ended before any recipe was chosen.
    const { recipe: _, ...unchosen } = batch;
    assert.equal(learningAsked(stateOf(unchosen), 41, 'repitch'), false);
  });

  it('gives a rule of that recipe a source to prove it on, and a rule of no other', () => {
    const state = fold(sourceEvents({}, { recipe: 'default/stout' }));

    assert.equal(provable(state, SOURCE, 'stout'), true);
    assert.equal(provable(state, SOURCE, 'pale'), false);
  });
});

describe('a mash override of a batch that asked under a named version', () => {
  const ref = { batchId: 'b1', stepId: 'innkeep' };
  const deadlineAt = '2026-12-15T13:00:00.000Z';
  const person = { batchId: 'b1', by: 'ada', via: 'terminal' } as const;

  /** The Innkeeper's answers after `first` asked on attempt 1 and the override chose `onto`. */
  const given = (first: string, onto: string): string | undefined => {
    const attempt = (number: number, answer: string) => [
      eventBuilders['step.scheduled']({ ...ref, attempt: number, deadlineAt }),
      eventBuilders['input.received']({
        ...ref,
        by: person.by,
        via: person.via,
        answers: [{ q: `Which ${answer}?`, answer }],
      }),
    ];
    const batch = fold([
      eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 1 }, routeBy: deadlineAt }),
      recipeChosenBy.label({ recipe: first }),
      ...attempt(1, 'old'),
      recipeChosenBy.human({ ...person, recipe: onto, reason: MASH_OVERRIDE_REASON }),
      ...attempt(2, 'new'),
    ]).batches.get('b1');
    assert.ok(batch !== undefined);
    return answersOf(batch, 'innkeep')?.text;
  };

  it('leaves out the answers given under a version of mash-in', () => {
    assert.equal(given('default/mash-in', 'house-mash'), 'Q: Which new?\nA: new');
  });

  it('leaves out the answers given under a version of the recipe it chooses', () => {
    assert.equal(given('brewery/house-mash', 'house-mash'), 'Q: Which new?\nA: new');
  });
});
