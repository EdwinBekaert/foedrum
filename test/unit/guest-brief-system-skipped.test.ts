// The guest brief of a proven Dependabot bump whose system run a person skipped: not ready, with the
// GitHub login for who skipped it, since a skipped run did not pass. The build's `> name@version script` header lines
// are no warnings. The effect runs over a fake code host: no process starts and nothing reaches
// GitHub.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { type GuestBriefHost, guestBriefEffects } from '../../src/engine/guest-brief.ts';
import type { Event } from '../../src/schemas/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { SKIPPED_BATCH, skippedRun } from '../helpers/skipped-system-run.ts';

const recipes = fakeRecipes({
  guest: fakeRecipe({
    steps: ['checks', 'run', 'taste'],
    checks: ['checks', 'run'],
    pullRequests: [],
  }),
});

/** The comment the brief makes of `events`. */
const briefOf = async (events: Event[], login?: string): Promise<string> => {
  const comments: string[] = [];
  const host: GuestBriefHost = {
    hidden: async () => 'shown',
    hide: async () => 'hidden',
    find: async () => undefined,
    create: async (_repo, _number, body) => comments.push(body),
    title: async () => 'Bump left-pad from 1.0.0 to 1.1.0',
    changedFiles: async () => [{ path: 'package.json', lines: 4 }],
  };
  const effects = guestBriefEffects({ host, recipes, ...(login === undefined ? {} : { login }) });
  for (const key of effects.due(fold(events), SKIPPED_BATCH)) {
    await effects.target.apply(effectKey.encode(key));
  }
  assert.equal(comments.length, 1);
  return comments[0] ?? '';
};

describe('the guest brief of a bump whose system run a person skipped', () => {
  it('says not ready and names the GitHub login, never the name the skip recorded', async () => {
    const body = await briefOf(skippedRun('ada'), 'octocat');
    assert.match(body, /\*\*Not ready\.\*\* the system run was skipped by octocat\./);
    assert.doesNotMatch(body, /Ready to merge/);
    assert.doesNotMatch(body, /\bada\b/);
  });

  it('says the Barkeeper skipped it, not the login, for a skip of the Barkeeper', async () => {
    const body = await briefOf(skippedRun('ada', '', 'guest', 'barkeeper'), 'octocat');
    assert.match(body, /\*\*Not ready\.\*\* the system run was skipped by the Barkeeper\./);
  });

  it('says a person skipped it when the login is not known', async () => {
    const body = await briefOf(skippedRun('ada'));
    assert.match(body, /the system run was skipped by a person\./);
    assert.doesNotMatch(body, /\bada\b/);
  });

  it('leaves the build’s npm script headers out of its warnings and keeps its warnings', async () => {
    const body = await briefOf(
      skippedRun('ada', '\n> left-pad@1.0.0 build\n> tsc\n\nwarn deprecated left-pad@1.0.0\n'),
    );
    assert.match(body, /Build warnings/);
    assert.ok(body.includes('warn deprecated left-pad@1.0.0'), body);
    assert.doesNotMatch(body, /left-pad@1\.0\.0 build/);
    assert.doesNotMatch(body, /- &gt; tsc|- > tsc/);
  });
});
