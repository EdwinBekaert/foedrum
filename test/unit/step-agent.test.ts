// A brewer step may name its agent: the recipe takes the name, serve refuses to start over a name
// or a level models.jsonc does not translate, and a repository's own recipe with one is broken while
// serve starts. git, GitHub, the worktrees and the sessions are fakes, so no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { serveSetup } from '../../src/cli/serve-config.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadProjects } from '../../src/engine/project-files.ts';
import { Recipe } from '../../src/schemas/recipe.ts';
import { recipeFile, testGuidance } from '../helpers/brewery-files.ts';
import { linux } from '../helpers/doctor-facts.ts';
import { agentsFile, claudeModels } from '../helpers/models.ts';
import { about, ownFiles, valid } from '../helpers/project-files.ts';
import { projectGit } from '../helpers/project-git.ts';
import {
  BREWERY,
  brewery,
  FIRST,
  folder,
  LIGHT,
  PROJECT_SUB,
  projectCellar,
  projectSetup,
  projectWriter,
  WEB,
  WEB_CLONE,
} from '../helpers/project-serve.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';

/** A step `id` of the cellarman on `agent`, on `light` at `small` unless `fields` say otherwise. */
const onAgent = (id: string, agent: string, fields: { model?: 'strong'; effort?: 'full' } = {}) =>
  brewerStep(id, 'cellarman', { model: 'light', effort: 'small', ...fields, agent });

const LOW = {
  models: { light: 'claude-haiku-5-5' },
  efforts: { small: 'low' },
};
const HIGH = {
  models: { light: 'claude-haiku-5-5', strong: 'claude-opus-5-5' },
  efforts: { small: 'low', full: 'xhigh' },
};

/** serve's setup of a Brewery whose `stout` has `steps`, over the agents of `models`. */
const setupOf = (
  steps: readonly unknown[],
  models: Parameters<typeof agentsFile>[0],
  over: Parameters<typeof serveInputs>[0] = {},
) => {
  const inputs = serveInputs(over);
  return serveSetup({
    ...inputs,
    files: {
      ...inputs.files,
      models: agentsFile(models),
      brewery: {
        ...inputs.files.brewery,
        recipes: [
          recipeFile('stout', [...steps, { action: 'openPullRequest' }], { testFirst: false }),
        ],
      },
    },
  });
};
const problemsOf = (result: ReturnType<typeof setupOf>): string[] =>
  result.kind === 'refused' ? result.problems : assert.fail('serve was not refused');

describe("a recipe's brewer step that names an agent", () => {
  it('takes a path-safe agent name and no other', () => {
    const parsed = (agent: string) =>
      Recipe.safeParse({
        name: 'stout',
        type: 'brew',
        description: 'Brews.',
        guidance: testGuidance,
        testFirst: false,
        steps: [onAgent('brew', agent), { action: 'openPullRequest' }],
      });

    const named = parsed('claude_api');

    assert.ok(named.success, named.error?.message);
    const [step] = named.data.steps;
    assert.equal(step !== undefined && 'agent' in step ? step.agent : undefined, 'claude_api');
    assert.equal(parsed('../claude_api').success, false);
  });
});

describe("serve's start over the agents the steps name", () => {
  it("starts when a step's agent maps a level and an effort the default agent lacks", () => {
    const result = setupOf([onAgent('brew', 'claude_api', { model: 'strong', effort: 'full' })], {
      claude_sub: LOW,
      claude_api: HIGH,
    });

    assert.equal(result.kind, 'ready', result.kind === 'refused' ? result.problems.join('\n') : '');
  });

  it('refuses each step that names an agent models.jsonc does not define, with a line for each', () => {
    const problems = problemsOf(
      // "constructor" is a property of every object, and no agent of the file.
      setupOf([onAgent('brew', 'nobody'), onAgent('polish', 'constructor')], { claude_sub: LOW }),
    );

    assert.equal(problems.length, 2, problems.join('\n'));
    assert.match(problems[0] ?? '', /^recipes\/stout\.jsonc: .*step "brew".*"nobody".*not defined/);
    assert.match(
      problems[1] ?? '',
      /^recipes\/stout\.jsonc: .*step "polish".*"constructor".*not defined/,
    );
  });

  it("refuses a step whose agent has no model or effort for its level, though the default agent's has", () => {
    const problems = problemsOf(
      setupOf([onAgent('brew', 'claude_api', { model: 'strong', effort: 'full' })], {
        claude_sub: HIGH,
        claude_api: LOW,
      }),
    );

    const named = 'recipes/stout.jsonc: step "brew" of the brewer "cellarman" names';
    const which = 'which the agent "claude_api" in models.jsonc has no';
    assert.deepStrictEqual(problems, [
      `${named} the level "strong", ${which} model for`,
      `${named} the effort "full", ${which} effort for`,
    ]);
  });

  it("refuses a step whose agent has no login, though the default agent's settings log it in", () => {
    const problems = problemsOf(
      setupOf(
        [onAgent('brew', 'claude_api')],
        {
          claude_sub: { ...LOW, settings: { apiKeyHelper: '/home/ann/bin/sub-key-helper' } },
          claude_api: LOW,
        },
        { facts: { ...linux(), login: { exitCode: 1, output: '' } } },
      ),
    );

    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0] ?? '', /^the agent claude_api cannot serve: claude is not logged in/);
  });
});

describe("a repository's own recipe that names an agent", () => {
  const f = serveFixture();
  const API_HELPER = '/home/ann/bin/api-key-helper';
  const models = agentsFile({
    claude_sub: PROJECT_SUB,
    claude_api: {
      models: { light: 'api-light' },
      efforts: { small: 'medium' },
      settings: { apiKeyHelper: API_HELPER },
    },
  });

  /** The repository's own `stout`, whose one brewer step names `agent`. */
  const ownStout = (agent: string, model: 'light' | 'strong' = 'light') => ({
    recipe: recipeFile(
      'stout',
      [brewerStep('draft', 'drafter', { ...LIGHT, model, agent }), { action: 'openPullRequest' }],
      { testFirst: false },
    ),
    drafter: projectWriter('drafter', 'Draft the order.'),
  });

  const cellarOf = (agent: string) => {
    const { recipe, drafter } = ownStout(agent);
    const cellar = projectCellar(f, {
      setup: projectSetup(f.dir.path, { models }),
      project: projectGit({ [WEB_CLONE]: { [FIRST]: folder(recipe, drafter) } }),
    });
    cellar.order('12-1', { issue: 12 });
    return cellar;
  };

  /** What the setup says is broken in the repository's files, once `own` was read. */
  const brokenBy = (own: ReturnType<typeof ownStout>) => {
    const setup = projectSetup(join(import.meta.dirname, 'made-up'), { models });
    setup.projects?.set(WEB, FIRST, ownFiles({ recipes: [own.recipe], brewers: [own.drafter] }));
    return setup.recipes.broken?.({ repo: WEB, commit: FIRST });
  };

  it('holds the order as broken files when models.jsonc defines no such agent, while serve starts', async () => {
    const cellar = cellarOf('nobody');

    await cellar.serve({ ticks: 20 });

    const lane = fold(cellar.events()).batches.get('12-1')?.lane;
    assert.equal(lane?.kind === 'stuck' ? lane.reason.kind : lane?.kind, 'broken_project');
    assert.deepStrictEqual(cellar.sessions, []);
    const said = (f.api.comments.get(`${BREWERY}#12`) ?? [])
      .map(({ body }) => body.replace(/[`*\\]/g, ''))
      .join('\n');
    assert.match(said, /\.foedrum\/recipes\/stout\.jsonc: .*step "draft".*"nobody"/);
  });

  it('is broken when the name is only a property of every object', () => {
    const files = brokenBy(ownStout('constructor'))?.files ?? [];

    assert.deepStrictEqual(
      files.map(({ path }) => path),
      ['.foedrum/recipes/stout.jsonc'],
    );
    assert.match(files[0]?.problem ?? '', /step "draft".*"constructor".*not defined/);
  });

  it("is broken when the step's agent has no model for its level, though the default agent has", () => {
    const files = brokenBy(ownStout('claude_api', 'strong'))?.files ?? [];

    assert.deepStrictEqual(
      files.map(({ path }) => path),
      ['.foedrum/recipes/stout.jsonc'],
    );
    assert.match(files[0]?.problem ?? '', /step "draft".*"strong".*"claude_api"/);
  });

  it('holds the levels of a step against the default agent, named by the step or not', () => {
    /** The repository's own `stout` at the effort `full`, which the default agent does not map. */
    const atFull = (fields: { agent?: string }) => ({
      ...ownStout('claude_sub'),
      recipe: recipeFile(
        'stout',
        [
          brewerStep('draft', 'drafter', { ...LIGHT, effort: 'full', ...fields }),
          { action: 'openPullRequest' },
        ],
        { testFirst: false },
      ),
    });

    const named = brokenBy(atFull({ agent: 'claude_sub' }))?.files ?? [];

    assert.match(named[0]?.problem ?? '', /step "draft".*"full".*"claude_sub"/);
    const unnamed = brokenBy(atFull({}))?.files ?? [];
    assert.match(unnamed[0]?.problem ?? '', /step "draft".*"full".*"claude_sub"/);
  });

  describe('once models.jsonc no longer defines the agent', () => {
    const { recipe, drafter } = ownStout('claude_api');
    const own = ownFiles({ recipes: [recipe], brewers: [drafter] });
    const load = (running: boolean) =>
      loadProjects(brewery(), new Map([[WEB, own]]), {
        unsandboxed: false,
        running,
        stepAgents: { agents: { claude_sub: claudeModels({}) }, fallback: 'claude_sub' },
      })({ repo: WEB });

    it('still loads for a batch that runs already', () => {
      valid(load(true));
    });

    it('is broken for a new order', () => {
      assert.match(
        about(load(false), '.foedrum/recipes/stout.jsonc'),
        /step "draft".*"claude_api".*not defined/,
      );
    });
  });

  it("runs the step on a defined agent it names, with that agent's login settings", async () => {
    const cellar = cellarOf('claude_api');

    await cellar.serve({ ticks: 20, until: () => cellar.sessionsOf('12-1').length > 0 });

    const { plan } = cellar.session('12-1', 'draft');
    assert.equal(plan.call.model, 'api-light');
    assert.deepStrictEqual(plan.permissions.agentSettings, { apiKeyHelper: API_HELPER });
  });
});
