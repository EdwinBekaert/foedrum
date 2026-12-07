// What a pull request's comment says of the rounds a conflict and a failure get (ADR 1402).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { baseConflictEffects } from '../../src/engine/base-check.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { blenderRecipes } from '../helpers/blend-recipe.ts';
import { eventBuilders } from '../helpers/events.ts';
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
import { brewerStep, checkStep } from '../helpers/recipe-steps.ts';

/** The batch on tap with its pull request, the Blender passed over, and the record `checked`. */
const onTap = (checked: Event, passedOver = true): Event[] =>
  [
    ...orderedWith('b1', 'pint'),
    scheduledOf('b1', 'implement', 1),
    ...stepOf('b1', 'implement', 1),
    ...(passedOver
      ? [
          eventBuilders['step.skipped']({
            batchId: 'b1',
            stepId: 'blend',
            when: 'it runs only when sent',
          }),
        ]
      : []),
    scheduledOf('b1', 'green', 1),
    ...stepOf('b1', 'green', 1),
    scheduledOf('b1', OPEN, 1),
    pushed('b1', firstHead),
    eventBuilders['effect.applied']({
      key: JSON.stringify(['b1', 'pull_request']),
      result: fixPullRequest,
    }),
    ...stepOf('b1', OPEN, 1, { pullRequest: fixPullRequest }),
    eventBuilders['batch.on_tap']({ batchId: 'b1', pullRequests: [fixPullRequest] }),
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
    // A step its when skipped runs no round: the post says the batch stays On tap.
    const conflict = baseChecked('b1', firstHead, baseTip, { conflicts: ['src/a.ts'] });
    const recipes = blenderRecipes([
      brewerStep('implement', 'cellarman'),
      brewerStep('blend', 'blender', { when: 'recipe.testFirst' }),
      checkStep('green', 'test', {
        onFail: { goto: 'implement', maxRounds: 2 },
        onConflict: { goto: 'blend', maxRounds: 3 },
      }),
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
