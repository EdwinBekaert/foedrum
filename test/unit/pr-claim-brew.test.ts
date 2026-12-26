// `foedrum brew` of the Ordered batch of a claimed pull request routes nothing by a recipe label:
// the label on its Brewery issue is copied from a pull request someone else opened. Through runBrew
// over an in-memory store and a fake GitHub; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TEST_MAP_PATH } from '../../src/checks/test-map.ts';
import { runBrew } from '../../src/cli/brew.ts';
import { type ServeSetup, serveSetup } from '../../src/cli/serve-config.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { brewFixture, request, t0 } from '../helpers/brew-fixture.ts';
import { recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders } from '../helpers/events.ts';
import { behave } from '../helpers/fake-brewer-runner.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { NIP_TEST_MAP } from '../helpers/nip-fixture.ts';
import { APPROVED_HEAD, claimOrigin } from '../helpers/pull-request-claim.ts';
import { brewerStep, checkStep } from '../helpers/recipe-steps.ts';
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

  /** Orders web-7, the claimed pull request web#7, as the Brewery issue #40; the GitHub it is on. */
  const claim = () => {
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
    return host;
  };
  /** `foedrum brew 40`, the Brewery issue of the claimed pull request web#7, with `brewing`. */
  const brewClaimed = async (brewing: ServeSetup): Promise<void> => {
    const claimed = f.shell(behave.succeed(), { gh: ghOver(claim().fetch).exec });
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

  it('names the recipe pullRequestRecipe names in the stop of a red proof it cannot run', async () => {
    // A recipe with a red proof, which a person chooses for the claimed batch.
    const proven = {
      path: 'recipes/proven.jsonc',
      text: recipeText(
        'proven',
        [
          brewerStep('gauge', 'gauger'),
          checkStep('red', 'test', { expect: 'fail', of: 'gauge' }),
          brewerStep('brew', 'cellarman'),
          { action: 'openPullRequest' },
        ],
        { testFirst: false },
      ),
    };
    const { files } = defaultInputs(
      { pullRequestRecipe: 'house-guest' },
      { recipes: [ownCopy('recipes', 'guest-tasting', 'house-guest'), proven] },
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
    const host = claim();
    // Still at the head a person approved, which every attempt of a claimed batch reads first.
    host.pulls.push({
      repo: 'acme/web',
      number: 7,
      author: 'bob',
      head: 'feature/greet',
      base: 'main',
      title: 'Dark',
      body: 'x',
      sha: APPROVED_HEAD,
    });
    const log = createCommandLog({ store: f.store, recipes: brewing.recipes });
    const chosen = log.issue(
      {
        kind: 'recipe',
        batchId: 'web-7',
        recipe: 'proven',
        reason: 'try it',
        by: 'ann',
        via: 'terminal',
      },
      t0,
    );
    assert.equal(chosen.kind, 'accepted', JSON.stringify(chosen));
    // The repository has a test map, which a recipe with a red proof needs before its first step.
    const shell = f.shell(behave.succeed(), {
      gh: ghOver(host.fetch).exec,
      git: async (_cwd, args) => {
        const blob = `100644 blob ${'c'.repeat(40)}\t${TEST_MAP_PATH}\0`;
        const answers: Record<string, string> = {
          'ls-tree': blob,
          'cat-file': JSON.stringify(NIP_TEST_MAP),
          'merge-base': '',
        };
        const stdout = answers[args[0] ?? ''];
        assert.ok(stdout !== undefined, `no answer to git ${args.join(' ')}`);
        return { code: 0, stdout, stderr: '' };
      },
    });
    await runBrew(brewing, shell, { ...request, target: { issue: 40 } });
    const lane = f.log().state().batches.get('web-7')?.lane;
    assert.ok(lane?.kind === 'stuck', f.lines.join('\n'));
    const said = JSON.stringify(lane.reason);
    assert.match(said, /step red of recipe proven is a red proof/);
    assert.match(said, /\bhouse-guest\b/);
    assert.doesNotMatch(said, /guest-tasting/);
  });
});
