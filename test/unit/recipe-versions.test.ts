// A `recipe:<origin>/<name>` label takes exactly that version of a recipe file, and a recipe's
// concurrency holds per version. `foedrum serve` runs over a Brewery and repositories with files of
// their own; git, GitHub, the worktrees and the sessions are fakes, so no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { limitLines, limitsOf } from '../../src/engine/limits.ts';
import type { BreweryFiles } from '../../src/engine/recipe-files.ts';
import { recipeFile } from '../helpers/brewery-files.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { type Folder, projectGit } from '../helpers/project-git.ts';
import {
  API,
  API_CLONE,
  BREWERY,
  brewery,
  defaultSanitizer,
  FIRST,
  folder,
  LIGHT,
  type ProjectSetupOptions,
  projectCellar,
  projectSetup,
  projectStout,
  projectWriter,
  promptOf,
  WEB,
  WEB_CLONE,
} from '../helpers/project-serve.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';
import { lensFile } from '../helpers/shelf.ts';

type Cellar = ReturnType<typeof projectCellar>;

/** A session that runs until serve stops, so its batch stays Brewing. */
const hang = (): Promise<never> => new Promise<never>(() => {});

/** The recipe `stout` of one step `step` of `brewer`, `fields` on top. */
const oneStep = (step: string, brewer: string, fields: Record<string, unknown> = {}) =>
  recipeFile('stout', [brewerStep(step, brewer, LIGHT), { action: 'openPullRequest' }], {
    testFirst: false,
    ...fields,
  });

/**
 * A Brewery with its own `stout`, which brews with `brew`, over Foedrum's default `stout`, which
 * drafts with `mill` and tastes through `diff/malt`.
 */
const layered = (): BreweryFiles => {
  const defaultStout = recipeFile(
    'stout',
    [
      brewerStep('mill', 'drafter', LIGHT),
      brewerStep('taste', 'taster', {
        ...LIGHT,
        lens: 'diff/malt',
        onFindings: { goto: 'mill', maxRounds: 1 },
      }),
      { action: 'openPullRequest' },
    ],
    { testFirst: false },
  );
  return {
    ...brewery({
      brewers: [projectWriter('drafter', 'Draft the order the Brewery way.')],
      lenses: [lensFile('diff/malt', 'Mind the Brewery malt.\n')],
    }),
    defaults: {
      brewers: [defaultSanitizer],
      recipes: [{ ...defaultStout, path: `defaults/${defaultStout.path}` }],
    },
  };
};

describe('a recipe label that names the version it takes', () => {
  const f = serveFixture();

  /** Order `12-1` of the issue labelled `recipe:<label>`, in a Brewery of `acme/web` alone. */
  const ordered = (label: string, own: Folder, options: ProjectSetupOptions = {}): Cellar => {
    const setup = projectSetup(f.dir.path, { files: layered(), ...options });
    const cellar = projectCellar(f, {
      setup,
      project: projectGit({ [WEB_CLONE]: { [FIRST]: own } }),
    });
    cellar.order('12-1', { issue: 12 }, label);
    return cellar;
  };
  const planned = (cellar: Cellar): string[] =>
    cellar.sessionsOf('12-1').map(({ ref }) => ref.stepId);
  const routed = async (cellar: Cellar): Promise<void> => {
    await cellar.serve({ until: () => cellar.sessionsOf('12-1').length > 0, play: hang });
  };
  /** Why serve said `12-1` is not routed, after it had the ticks to route it. */
  const refusalOf = async (cellar: Cellar): Promise<string> => {
    await cellar.serve({ ticks: 20 });
    assert.deepStrictEqual(planned(cellar), [], cellar.story());
    const line = f.lines.find((each) => each.includes('batch 12-1 is not routed: '));
    assert.ok(line, cellar.story());
    return line;
  };

  for (const [origin, step] of [
    ['default', 'mill'],
    ['brewery', 'brew'],
    ['project', 'draft'],
  ] as const) {
    it(`takes the ${origin} version of the recipe file by recipe:${origin}/stout`, async () => {
      const cellar = ordered(`${origin}/stout`, projectStout());

      await routed(cellar);

      assert.deepStrictEqual(planned(cellar), [step], cellar.story());
      assert.equal(cellar.chosen('12-1').origin, origin);
    });
  }

  it('gives a recipe taken by an exact label the closest version of each brewer and lens it names', async () => {
    const cellar = ordered('default/stout', projectStout());

    await cellar.serve({ until: () => cellar.sessionsOf('12-1', 'taste').length > 0 });

    assert.match(promptOf(cellar.session('12-1', 'mill')), /Draft the order the first way\./);
    assert.match(promptOf(cellar.session('12-1', 'taste')), /Mind the first malt\./);
  });

  it('does not route a label whose version does not exist, and names the versions there are', async () => {
    const cellar = ordered('project/stout', folder());

    const reason = await refusalOf(cellar);

    assert.match(reason, /brewery\/stout/);
    assert.match(reason, /default\/stout/);
  });

  it('does not route an exact label past a name the Brewery turned off', async () => {
    const cellar = ordered('project/stout', projectStout(), {
      fields: { turnedOff: { recipes: ['stout'] } },
    });

    assert.match(await refusalOf(cellar), /turned the recipe (project\/)?stout off/);
  });

  it('does not route an exact project label past a repository whose files are turned off', async () => {
    const cellar = ordered('project/stout', projectStout(), {
      settings: { [WEB]: { projectFiles: false } },
    });

    assert.match(await refusalOf(cellar), /brewery\/stout/);
  });
});

describe("a recipe's concurrency, per version", () => {
  const f = serveFixture();

  const claimable = () =>
    fakeGitHubApi({
      login: 'ann',
      issues: {
        [BREWERY]: [12, 13, 14].map((number) => ({
          number,
          labels: [],
          author: 'ann',
          title: 'Add a --json flag',
          body: 'Add a --json flag.',
        })),
        [API]: [{ number: 21, labels: [], author: 'alice', title: 'Dark', body: 'Add it.' }],
        [WEB]: [22, 23].map((number) => ({
          number,
          labels: [],
          author: 'alice',
          title: 'Dark',
          body: `Add it to the web, ${number}.`,
        })),
      },
    });

  const house = (fields: Record<string, unknown> = {}): BreweryFiles =>
    brewery({ recipes: [oneStep('brew', 'cellarman', fields)] });
  const own = (fields: Record<string, unknown> = {}): Folder =>
    folder(oneStep('brew', 'cellarman', fields));

  /** A Cellar of both repositories with room for every order of a test. */
  const ofBoth = (files: BreweryFiles, web: Folder, api: Folder): Cellar => {
    f.api = claimable();
    const setup = projectSetup(f.dir.path, {
      repositories: [WEB, API],
      files,
      fields: { concurrency: 4, openOrders: 10 },
    });
    const project = projectGit({ [WEB_CLONE]: { [FIRST]: web }, [API_CLONE]: { [FIRST]: api } });
    return projectCellar(f, { setup, project });
  };
  const chosenIds = (cellar: Cellar): string[] =>
    cellar.events().flatMap((each) => (each.type === 'batch.recipe_chosen' ? [each.batchId] : []));
  const run = (cellar: Cellar) => cellar.serve({ ticks: 30, play: hang });
  const heldLine = (batchId: string): RegExp =>
    new RegExp(`batch ${batchId} is not routed: recipe \\S*stout brews its 1 at once`);

  /** Both repositories with a `stout` of their own that brews one at once, one api order first. */
  const twoLimited = (): Cellar => {
    const cellar = ofBoth(house(), own({ concurrency: 1 }), own({ concurrency: 1 }));
    cellar.order('api-21', { issue: 21, repo: API });
    cellar.order('web-22', { issue: 22, repo: WEB });
    cellar.order('web-23', { issue: 23, repo: WEB });
    return cellar;
  };

  it("holds a project's orders at its own recipe's limit, counting no other repository's batch", async () => {
    const cellar = twoLimited();

    await run(cellar);

    assert.deepStrictEqual(chosenIds(cellar), ['api-21', 'web-22'], cellar.story());
    assert.match(f.lines.join('\n'), heldLine('web-23'));
  });

  it("names a project recipe at its limit in the status lines, with that repository's batches alone", async () => {
    const cellar = twoLimited();
    await run(cellar);
    assert.ok(chosenIds(cellar).includes('web-22'), cellar.story());

    const { recipes, repositories } = cellar.setup;
    const lines = limitLines(fold(cellar.events()), limitsOf(10, recipes, repositories));

    assert.match(lines.join('\n'), /stout.*: 1 of 1 at once \(web-22\)/);
  });

  it("holds a project recipe that sets no limit by no other version's", async () => {
    const cellar = ofBoth(house({ concurrency: 1 }), own(), folder());
    cellar.order('api-21', { issue: 21, repo: API });
    cellar.order('web-22', { issue: 22, repo: WEB });
    cellar.order('web-23', { issue: 23, repo: WEB });

    await run(cellar);

    assert.deepStrictEqual(chosenIds(cellar), ['api-21', 'web-22', 'web-23'], cellar.story());
  });

  it("leaves a sub-order unordered while its repository's own recipe is at its limit", async () => {
    const cellar = ofBoth(house(), own({ concurrency: 1 }), folder());
    const subOrders = [12, 13].map((issue) => ({ issue, repo: WEB }));
    f.store.withTransaction((tx) => {
      for (const event of [
        eventBuilders['batch.ordered']({ batchId: '14-1', order: { issue: 14 } }),
        eventBuilders['order.decomposed']({ batchId: '14-1', subOrders, dependencies: [] }),
        eventBuilders['batch.on_tap']({ batchId: '14-1', pullRequests: [] }),
      ]) {
        tx.append(event);
      }
    });
    for (const { issue } of subOrders) {
      const found = f.api.issue(BREWERY, issue);
      assert.ok(found);
      found.labels = ['recipe:stout'];
    }

    await run(cellar);

    const ordered = cellar
      .events()
      .flatMap((each) =>
        each.type === 'batch.ordered' && each.batchId !== '14-1' ? [each.order.issue] : [],
      );
    assert.deepStrictEqual(ordered, [12], cellar.story());
  });

  it("counts a Brewery recipe's batches in every repository: regression test", async () => {
    const cellar = ofBoth(house({ concurrency: 1 }), folder(), folder());
    cellar.order('api-21', { issue: 21, repo: API });
    cellar.order('web-22', { issue: 22, repo: WEB });

    await run(cellar);

    assert.deepStrictEqual(chosenIds(cellar), ['api-21'], cellar.story());
    assert.match(f.lines.join('\n'), heldLine('web-22'));
  });

  it("counts no batch on a project's version against the Brewery recipe's limit", async () => {
    const cellar = ofBoth(house({ concurrency: 1 }), folder(), own());
    cellar.order('api-21', { issue: 21, repo: API });
    cellar.order('web-22', { issue: 22, repo: WEB });

    await run(cellar);

    assert.deepStrictEqual(chosenIds(cellar), ['api-21', 'web-22'], cellar.story());
  });

  it('counts a batch labelled by the exact form on the version it names, not on the closest one', async () => {
    const files = house({ concurrency: 1 });
    const stout = oneStep('brew', 'cellarman', { concurrency: 1 });
    const cellar = ofBoth(
      {
        ...files,
        defaults: { ...files.defaults, recipes: [{ ...stout, path: `defaults/${stout.path}` }] },
      },
      folder(),
      folder(),
    );
    cellar.order('web-22', { issue: 22, repo: WEB }, 'default/stout');
    cellar.order('web-23', { issue: 23, repo: WEB });
    cellar.order('api-21', { issue: 21, repo: API }, 'default/stout');

    await run(cellar);

    assert.deepStrictEqual(chosenIds(cellar), ['web-22', 'web-23'], cellar.story());
    assert.match(f.lines.join('\n'), heldLine('api-21'));
  });
});
