// `foedrum brew` of the Ordered batch of a claimed pull request routes nothing by a recipe label:
// the label on its Brewery issue is copied from a pull request someone else opened. Through runBrew
// over an in-memory store and a fake GitHub; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runBrew } from '../../src/cli/brew.ts';
import { type ServeSetup, serveSetup } from '../../src/cli/serve-config.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { brewFixture, request, t0 } from '../helpers/brew-fixture.ts';
import { eventBuilders } from '../helpers/events.ts';
import { behave } from '../helpers/fake-brewer-runner.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { claimOrigin } from '../helpers/pull-request-claim.ts';
import { config, local, serveInputs } from '../helpers/serve-brewery.ts';
import { defaultInputs, ownCopy, readySetup } from '../helpers/turned-off.ts';

describe('foedrum brew of a claimed pull request', () => {
  const f = brewFixture();
  const web = { alias: 'web', intake: { labels: ['foedrum'] } };
  const setup = (): ServeSetup => {
    const result = serveSetup(
      serveInputs({
        files: {
          ...serveInputs().files,
          config: config({}, web),
          local: local({ workRoot: f.dir.path }),
        },
      }),
    );
    return result.kind === 'ready' ? result.setup : assert.fail(JSON.stringify(result));
  };

  /** `foedrum brew 40`, the Brewery issue of the claimed pull request web#7, with `brewing`. */
  const brewClaimed = async (brewing: ServeSetup): Promise<void> => {
    const host = fakeGitHubApi({
      login: 'ann',
      issues: {
        'acme/brewery': [
          { number: 40, labels: ['recipe:stout'], author: 'ann', title: 'Pull request', body: 'x' },
        ],
        'acme/web': [{ number: 7, labels: ['foedrum'], author: 'ann', title: 'Dark' }],
      },
    });
    f.log().issue(
      {
        kind: 'order_again',
        batchId: 'web-7',
        order: { issue: 7, repo: 'acme/web' },
        by: 'ann',
        via: 'terminal',
        claimedPullRequest: claimOrigin(),
      },
      t0,
    );
    const key = effectKey.encode({ batchId: 'web-7', effect: 'order.issue' });
    f.log().issue(
      { kind: 'record', event: eventBuilders['effect.applied']({ key, result: 40 }) },
      t0,
    );
    const claimed = f.shell(behave.succeed(), { gh: ghOver(host.fetch).exec });
    assert.equal(await runBrew(brewing, claimed, { ...request, target: { issue: 40 } }), 5);
    assert.equal(f.log().state().batches.get('web-7')?.lane.kind, 'ordered');
  };
  const refusal = (recipe: string): string =>
    `foedrum brew: #40 is a claimed pull request, which only ${recipe} may brew; serve routes it there, or choose it with foedrum recipe 40 ${recipe} "<reason>"`;

  it('refuses to route its Ordered batch by the label of its Brewery issue, and says where it is routed', async () => {
    await brewClaimed(setup());
    assert.equal(f.lines.at(-1), refusal('guest-tasting'));
  });

  it('names the recipe pullRequestRecipe names as the one that may brew it', async () => {
    const { files } = defaultInputs(
      { pullRequestRecipe: 'house-guest' },
      { recipes: [ownCopy('recipes', 'guest-tasting', 'house-guest')] },
    );
    const brewing = readySetup(
      serveInputs({
        files: {
          ...files,
          config: config({ pullRequestRecipe: 'house-guest' }, web),
          local: local({ workRoot: f.dir.path }),
        },
      }),
    );
    await brewClaimed(brewing);
    assert.equal(f.lines.at(-1), refusal('house-guest'));
  });
});
