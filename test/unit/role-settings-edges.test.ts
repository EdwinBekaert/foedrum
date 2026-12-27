// Edges of the role settings and the schedules' `after`: a mash override onto a renamed default, a
// default written out in a running serve's file, an entry whose `after` names no entry and the entry
// doctor suggests for a repository. All in memory.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { answersOf } from '../../src/brewers/attempt-notes.ts';
import { settingsChanges } from '../../src/cli/settings-changes.ts';
import { fold } from '../../src/engine/fold.ts';
import { MASH_OVERRIDE_REASON } from '../../src/engine/mash-in.ts';
import {
  missingSchedules,
  scheduleLines,
  scheduleOrderProblems,
} from '../../src/engine/schedules.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { defaultInputs, readySetup } from '../helpers/turned-off.ts';

describe('the role settings of a running serve', () => {
  it('counts a setting written out as its default as no change', () => {
    const setup = (fields: Record<string, unknown>) => readySetup(defaultInputs(fields));
    const leftOut = setup({});
    const changes = (fields: Record<string, unknown>) =>
      settingsChanges(leftOut, leftOut, setup(fields));
    assert.deepEqual(
      changes({
        defaultRecipe: 'mash-in',
        pullRequestRecipe: 'guest-tasting',
        barkeeperRecipe: 'nip',
        evaluationRecipe: 'split-batch',
        sanitizerBrewer: 'sanitizer',
      }),
      [],
    );
    assert.deepEqual(changes({ defaultRecipe: 'mash' }), ['defaultRecipe mash-in -> mash']);
  });
});

describe('a mash override onto a default recipe with another name', () => {
  it('leaves out the answers given to mash-in before it', () => {
    const ref = { batchId: 'b1', stepId: 'innkeep' };
    const deadlineAt = '2026-10-22T13:00:00.000Z';
    const person = { batchId: 'b1', by: 'ada', via: 'terminal' } as const;
    const mashed = (attempt: number, recipe: string, reason: string) => [
      recipeChosenBy.human({ ...person, recipe, reason }),
      eventBuilders['step.scheduled']({ ...ref, attempt, deadlineAt }),
    ];
    const answered = (answer: string) =>
      eventBuilders['input.received']({
        ...ref,
        by: 'ada',
        via: 'terminal',
        answers: [{ q: `Which ${answer}?`, answer }],
      });
    const batch = fold([
      eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 1 }, routeBy: deadlineAt }),
      ...mashed(1, 'mash-in', 'the default'),
      answered('old'),
      ...mashed(2, 'house-mash', MASH_OVERRIDE_REASON),
      answered('new'),
    ]).batches.get('b1');
    assert.ok(batch !== undefined);
    assert.equal(answersOf(batch, 'innkeep')?.text, 'Q: Which new?\nA: new');
  });
});

describe('a schedule that runs after another', () => {
  it('waits, in the status line, when its after names no entry', async () => {
    const lines = await scheduleLines(
      [{ recipe: 'rack', every: '28d', after: 'repitch' }],
      { list: async () => [] },
      new Date('2026-12-15T10:00:00.000Z'),
      'UTC',
    );
    assert.deepEqual(lines, ['schedule rack every 28d: waits for the next repitch issue']);
  });

  it('finds the entry it runs after where that entry spells the repository with capitals', () => {
    const problems = scheduleOrderProblems(
      [
        { recipe: 'rack', every: '28d', after: 'repitch', repository: 'acme/web' },
        { recipe: 'repitch', every: '28d', repository: 'Acme/Web' },
      ],
      { learning: ['repitch'], cleanup: ['rack'] },
    );
    assert.deepEqual(problems, []);
  });

  it('is suggested once for a recipe that both learns and cleans up', () => {
    const missing = missingSchedules([], { learning: ['tidy'], cleanup: ['tidy'] });
    assert.equal(missing.length, 1, missing.map(({ what }) => what).join('\n'));
  });

  it("is suggested with the repository of the learning entry it'd run after", () => {
    const [missing] = missingSchedules(
      [{ recipe: 'repitch', every: '28d', repository: 'acme/web' }],
      { learning: ['repitch'], cleanup: ['rack'] },
    );
    assert.ok(
      missing?.fix.includes(
        '{ "recipe": "rack", "every": "28d", "after": "repitch", "repository": "acme/web" }',
      ),
      missing?.fix,
    );
  });
});
