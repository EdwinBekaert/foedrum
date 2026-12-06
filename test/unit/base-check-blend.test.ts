// What the comment on a pull request says of the rounds Foedrum sends the batch back for (#1402,
// ADR 1402): a conflict goes to the Blender with the rounds of its own onConflict route, a failure
// on the merged tree along onPullRequestFail's, and a recipe without a Blender gives a conflict
// the rounds it always had.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { baseConflictEffects } from '../../src/engine/base-check.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { blenderRecipes } from '../helpers/blend-recipe.ts';
import { fakeGitHub } from '../helpers/fake-github.ts';
import {
  baseChecked,
  baseTip,
  firstHead,
  fixPullRequest,
  OPEN,
  orderedWith,
  pushed,
  scheduled as scheduledOf,
  step as stepOf,
} from '../helpers/open-pull-request.ts';

/** The batch on tap with its pull request, the Blender passed over, and the record `checked`. */
const onTap = (checked: Event, passedOver = true): Event[] =>
  [
    ...orderedWith('b1', 'pint'),
    scheduledOf('b1', 'implement', 1),
    ...stepOf('b1', 'implement', 1),
    ...(passedOver
      ? [{ type: 'step.skipped', batchId: 'b1', stepId: 'blend', when: 'it runs only when sent' }]
      : []),
    scheduledOf('b1', 'green', 1),
    ...stepOf('b1', 'green', 1),
    scheduledOf('b1', OPEN, 1),
    pushed('b1', firstHead),
    { type: 'effect.applied', key: JSON.stringify(['b1', 'pull_request']), result: fixPullRequest },
    ...stepOf('b1', OPEN, 1, { pullRequest: fixPullRequest }),
    { type: 'batch.on_tap', batchId: 'b1', pullRequests: [fixPullRequest] },
    checked,
  ] as Event[];

/** The comment the post due for the batch makes, and the posts due. */
const posted = async (events: readonly Event[]) => {
  const github = fakeGitHub();
  const effects = baseConflictEffects({ marks: github.marks('alice'), recipes: blenderRecipes() });
  const keys = effects.due(fold([...events]), 'b1');
  for (const key of keys) await effects.target.apply(effectKey.encode(key));
  return {
    posts: keys.map(({ effect }) => effect),
    bodies: github.issue('acme/api', 12).comments.map(({ body }) => body),
  };
};

describe('baseConflictEffects: the rounds a post names, with a Blender (#1402)', () => {
  it("says a conflict goes back to resolve it for the onConflict route's three rounds, though the Blender was passed over", async () => {
    const conflict = baseChecked('b1', firstHead, baseTip, { conflicts: ['src/a.ts'] });
    const { posts, bodies } = await posted(onTap(conflict));
    assert.deepEqual(posts, ['base_conflict.1']);
    assert.match(
      bodies[0] ?? '',
      /Foedrum sends the batch back to resolve it, at most 3 rounds in all/,
    );
  });

  it("says a failure on the merged tree goes back to fix it for onPullRequestFail's two rounds", async () => {
    const { posts, bodies } = await posted(onTap(baseChecked('b1', firstHead)));
    assert.deepEqual(posts, ['base_check_failed.1']);
    assert.match(
      bodies[0] ?? '',
      /Foedrum sends the batch back to fix it, at most 2 rounds in all/,
    );
  });

  it("says the batch stays On tap when the conflict route's step was skipped by its when, as before", async () => {
    // A step skipped by its own when runs no round: the post says the batch stays On tap (ADR 0219).
    const conflict = baseChecked('b1', firstHead, baseTip, { conflicts: ['src/a.ts'] });
    const recipes = blenderRecipes([
      { id: 'implement', brewer: 'cellarman' },
      { id: 'blend', brewer: 'blender', when: 'recipe.testFirst' },
      {
        id: 'green',
        check: 'test',
        onFail: { goto: 'implement', maxRounds: 2 },
        onConflict: { goto: 'blend', maxRounds: 3 },
      },
      {
        action: 'openPullRequest',
        onConflict: { goto: 'blend', maxRounds: 3 },
      },
    ]);
    const github = fakeGitHub();
    const effects = baseConflictEffects({ marks: github.marks('alice'), recipes });
    const events = onTap(conflict);
    for (const key of effects.due(fold(events), 'b1')) {
      await effects.target.apply(effectKey.encode(key));
    }
    assert.match(github.issue('acme/api', 12).comments[0]?.body ?? '', /stays On tap/);
  });
});
