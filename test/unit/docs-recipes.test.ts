// The documentation step as Foedrum ships it: its place in the four build recipes, the brewer file
// scrivener-docs, what its attempt reads and may end with, the pull request after it, the Maltster's
// rule that proposes the docs part, and the pages and record that describe it.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { attemptLimits } from '../../src/brewers/attempt-session.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import { settleAttempt } from '../../src/engine/brewer-runner.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import type { Docs } from '../../src/engine/docs-step.ts';
import { fold } from '../../src/engine/fold.ts';
import { pullRequestText, stepReports } from '../../src/engine/pull-request.ts';
import { type LoadedRecipes, loadRecipes } from '../../src/engine/recipe-files.ts';
import type { RouteWhy } from '../../src/engine/recipes.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { durationMs } from '../../src/schemas/primitives.ts';
import type { Git } from '../../src/workspace/git.ts';
import { createBrewing, defaultLimits } from '../helpers/brewing.ts';
import { docsMapOf } from '../helpers/docs-map.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { behave, fakeBrewerRunner, outDoc } from '../helpers/fake-brewer-runner.ts';
import {
  type FileChange,
  historyGit,
  historyOf,
  stoppedForOutput,
} from '../helpers/history-git.ts';
import { claudeModels } from '../helpers/models.ts';
import { shippedBrewer } from '../helpers/shipped-brewer.ts';

const root = join(FOEDRUM_DEFAULTS, '..');
const noFiles = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));

const loaded = (): Extract<LoadedRecipes, { valid: true }> => {
  const result = loadRecipes(noFiles);
  assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
  return result;
};

const BUILDS = ['deep-brew', 'pint', 'nip', 'infection-check'] as const;
const WHYS: readonly RouteWhy[] = ['failed', 'findings', 'pull_request'];

/** The steps of the recipe `name`, and the steps of its tasting. */
const stepsOf = (name: string) => {
  const recipe = loaded().recipes.find(name) ?? assert.fail(`no ${name}`);
  const tasting = ['taste', ...(recipe.children('taste') ?? [])];
  return { recipe, steps: recipe.steps, tasting };
};

describe('the docs step in the shipped recipes', () => {
  it('deep-brew runs the docs step after the mutants and before the final review', () => {
    const { steps } = stepsOf('deep-brew');
    assert.deepEqual(steps.slice(steps.indexOf('mutants'), steps.indexOf('mutants') + 3), [
      'mutants',
      'docs',
      'taste',
    ]);
  });

  for (const name of ['pint', 'infection-check']) {
    it(`${name} runs the docs step after green and before its tasting`, () => {
      const { steps, tasting } = stepsOf(name);
      const at = steps.indexOf('docs');
      assert.equal(steps[at - 1], 'green', steps.join(', '));
      assert.ok(tasting.includes(steps[at + 1] ?? ''), steps.join(', '));
    });
  }

  it('nip runs the docs step after green and before it opens the pull request', () => {
    assert.deepEqual(stepsOf('nip').steps, ['map', 'nip', 'green', 'docs', 'open-pull-request']);
  });

  it('gives each build recipe one scrivener-docs step on the standard level, at moderate effort in deep-brew and larger in the others, with no when and no route', () => {
    for (const name of BUILDS) {
      const { recipe } = stepsOf(name);
      const brewer = loaded().brewers.find(name, 'docs')?.brewer;
      assert.deepEqual(
        [brewer?.name, brewer?.model, brewer?.effort],
        ['scrivener-docs', 'standard', name === 'deep-brew' ? 'moderate' : 'larger'],
        name,
      );
      const batch = fold([
        eventBuilders['batch.ordered']({
          batchId: '12-1',
          order: { issue: 12 },
          routeBy: '2026-12-19T13:00:00.000Z',
        }),
        recipeChosenBy.label({ batchId: '12-1', recipe: name, reason: 'l' }),
      ]).batches.get('12-1');
      assert.ok(batch !== undefined);
      assert.equal(recipe.skip(batch, 'docs'), undefined, name);
      for (const why of WHYS)
        assert.equal(recipe.routesTo('docs', why), undefined, `${name} ${why}`);
    }
  });
});

/** The shipped brewer scrivener-docs. */
const scrivenerDocs = () => {
  const found = loaded().catalog.brewers.find(({ name }) => name === 'scrivener-docs');
  assert.ok(found !== undefined, 'the defaults ship no brewer scrivener-docs');
  return found;
};

describe('the brewer scrivener-docs', () => {
  it('commits in the task tree, is checked before its end and may end with no commit', () => {
    const { brewer } = scrivenerDocs();
    assert.equal(brewer.produces, 'commits');
    assert.equal(brewer.access, 'write');
    assert.equal(brewer.tree, 'task');
    assert.equal(brewer.access === 'write' && brewer.git.commit, true);
    assert.equal(brewer.checksBeforeEnd, true);
    assert.equal(brewer.houseYeast, true);
    assert.equal(brewer.maxAttempts, 2);
    assert.equal(durationMs(brewer.deadline), 30 * 60_000);
    assert.deepEqual([...brewer.guards].sort(), ['docsOnly', 'requiresOutDoc']);
  });

  it('reads, searches and edits, with no shell and no web', () => {
    const { tools } = scrivenerDocs().brewer;
    assert.deepEqual([...tools.allow].sort(), ['edit', 'find', 'read', 'search', 'write']);
    assert.deepEqual([...tools.deny].sort(), ['web-fetch', 'web-search']);
  });

  it("writes no pull request sections, so the Cellarman's or the nipper's stay", () => {
    const { brewer, instructions } = scrivenerDocs();
    const schema = brewer.output.schema;
    assert.ok(!['pullRequest', 'polishing', 'nip', 'fining'].includes(schema), schema);
    assert.match(instructions, /pull request/i);
  });

  it('reads the order, its plan entry, the map and the docs part, and names each in its prompt', () => {
    const { brewer, instructions } = scrivenerDocs();
    const froms = brewer.inputs.map(({ from }) => from);
    for (const from of ['order', 'plan-entry', 'step:map', 'docs-part']) {
      assert.ok(froms.includes(from), `${from} of ${froms.join(', ')}`);
    }
    assert.equal(brewer.inputs.find(({ from }) => from === 'docs-part')?.name, 'docs');
    for (const name of ['order', 'docs', 'change', 'route', 'houseYeast', 'decisions']) {
      assert.ok(instructions.includes(`{${name}}`), `no {${name}}`);
    }
  });

  it('says in its prompt what to write, what never to edit and how to end', () => {
    const { instructions } = scrivenerDocs();
    for (const word of [
      /decision/i,
      /never edit an existing (decision )?record/i,
      /README/,
      /CLAUDE\.md/,
      /AGENTS\.md/,
      /no commit/i,
      /git commit -F/,
      /handover/i,
    ]) {
      assert.match(instructions, word);
    }
  });
});

describe('the Maltster proposes the docs part', () => {
  it('says in its prompt to write the docs part, or "none", with what each page describes', () => {
    const { instructions } = shippedBrewer('maltster-survey');
    for (const word of [/`docs`/, /`"none"`|"none" /, /decision/i, /design/i, /README/]) {
      assert.match(instructions, word);
    }
    assert.match(instructions, /describes/);
    assert.match(instructions, /docs.{0,80}missing/is);
  });
});

// The batch of the pull request and prompt tests.
const batchId = '12-1';
const at = '2026-12-19T12:00:00.000Z';
const deadlineAt = '2026-12-19T13:00:00.000Z';
const start = 'a'.repeat(40);
const built = '1'.repeat(40);
const docsRef = { batchId, stepId: 'docs', attempt: 1 };
const worktreeOf = (stepId: string, commit: string) => ({
  repo: 'acme/api',
  path: join('/work', stepId, '1'),
  branch: `foedrum/${batchId}/${stepId}/1`,
  commit,
});

/** An attempt of `stepId` that ran at `commit` and succeeded with its branch at `tip`. */
const succeeded = (stepId: string, commit: string, tip: string): Event[] => {
  const ref = { batchId, stepId, attempt: 1 };
  return [
    eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
    eventBuilders['step.started']({ at, ...ref, worktree: worktreeOf(stepId, commit) }),
    eventBuilders['step.finished']({
      at,
      ...ref,
      outcome: {
        kind: 'succeeded',
        output: { status: 'done', summary: 'Done', assumptions: [] },
      },
      tip,
    }),
  ];
};

const events: Event[] = [
  eventBuilders['batch.ordered']({ batchId, order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId, recipe: 'nip', reason: 'l' }),
  ...succeeded('map', start, start),
  ...succeeded('nip', start, built),
  eventBuilders['step.scheduled']({ ...docsRef, deadlineAt }),
  eventBuilders['step.started']({
    at,
    ...docsRef,
    session: {
      id: '0f8fad5b-d9cb-469f-a165-70867728950e',
      agent: 'claude_sub',
      worktree: join('/work', 'docs', '1'),
    },
    worktree: worktreeOf('docs', built),
  }),
];

const docsPart: Docs = {
  decisions: 'docs/adr',
  pages: [
    { paths: ['docs/design/checks/*.md'], describes: ['src/checks/**'] },
    { paths: ['docs/manual/cli.md'], describes: ['src/cli/**'] },
  ],
};

/** The plans of the batch's docs attempt, whose change did `changes`. */
const plansOf = ({
  changes = ['src/checks/survey.ts', 'src/engine/driver.ts'] as readonly FileChange[],
  atBase = docsMapOf(docsPart),
  later = undefined as MapRead | undefined,
  /** Whether git is stopped for printing too much once it has listed the changed names. */
  cut = false,
} = {}) => {
  const { brewers } = loaded();
  assert.ok(brewers.find('nip', 'docs') !== undefined, 'the default nip has no docs step');
  const history = historyOf(start, ['src/checks/survey.ts'], [[built, start, changes]], {
    [`foedrum/${batchId}/nip/1`]: built,
  });
  const git = historyGit(history, [], (args) => {
    const ok = (stdout: string) => ({ code: 0, stdout, stderr: '' });
    if (args.includes('diff')) return ok('diff --git a/src/checks/survey.ts\n+the new line\n');
    if (args.includes('log')) return ok('1111111 Change the survey\n');
    return ok('');
  });
  const stopped: Git = (cwd, args, options) => {
    const names = args.includes('--name-only') && args.includes('diff');
    return (names ? stoppedForOutput(git) : git)(cwd, args, options);
  };
  return createAttemptPlans({
    state: () => fold(events),
    brewers,
    models: claudeModels({ light: 'm-light', standard: 'm-standard', strong: 'm-strong' }),
    repoTools: () => [],
    clone: () => join('/clones', 'acme', 'api'),
    sandbox: false,
    workRoot: join('/root'),
    env: { base: { PATH: '/usr/bin' }, forced: {} },
    platform: 'linux',
    orderText: async () => 'Document the survey.',
    orderComments: async () => [],
    files: { read: () => ({ kind: 'text', text: '# Map' }), makeFolder: () => {} },
    git: cut ? stopped : git,
    testMapAt: async (_repo, commit) => (commit === start ? atBase : (later ?? atBase)),
  });
};

/** The prompt of the docs attempt. */
const promptOf = async (options?: Parameters<typeof plansOf>[0]): Promise<string> => {
  const plans = plansOf(options);
  return (await plans.plan({ ref: docsRef, limits: plans.limits(docsRef) })).prompt;
};

/** The text of the input `name` in `prompt`, or undefined when it has none. */
const inputOf = (prompt: string, name: string): string | undefined =>
  new RegExp(` name="${name}">\\n([\\s\\S]*?)\\n</untrusted-input-`).exec(prompt)?.[1];

describe("the docs attempt's inputs and end", () => {
  it('the docs input lists only the pages whose describes matched the change', async () => {
    const given = inputOf(await promptOf(), 'docs') ?? '';
    assert.match(given, /docs\/adr/);
    assert.match(given, /docs\/design\/checks\/\*\.md/);
    assert.match(given, /src\/checks\/survey\.ts/);
    assert.doesNotMatch(given, /docs\/manual\/cli\.md/);
    // A changed path no page describes is matched to none.
    assert.doesNotMatch(given, /src\/engine\/driver\.ts/);
  });

  it("names the commit the docs input's change starts at in its source", async () => {
    const source = `with the pages the change since commit ${start} matched" name="docs"`;
    const prompt = await promptOf();
    assert.ok(prompt.includes(source), prompt);
    // With no docs part there is no docs input, and no other input words its source so.
    const without = await promptOf({ atBase: docsMapOf('none') });
    assert.doesNotMatch(without, /with the pages the change since commit/);
  });

  it('gives each page of the docs input only the changed paths it matched', async () => {
    const changes = [
      'src/cli/doctor.ts',
      'src/checks/survey.ts',
      'src/cli/main.ts',
      'src/checks/test-map.ts',
    ];
    const given = inputOf(await promptOf({ changes }), 'docs') ?? '';
    // Each page entry names its globs, then what it matched, up to the next page entry.
    const checks = given.indexOf('docs/design/checks/*.md');
    const cli = given.indexOf('docs/manual/cli.md');
    assert.ok(checks >= 0 && cli >= 0, given);
    const entryAt = (from: number) =>
      given.slice(from, from === Math.min(checks, cli) ? Math.max(checks, cli) : undefined);
    const matched = (entry: string) =>
      changes.filter((path) => entry.includes(path)).sort((a, b) => a.localeCompare(b));
    assert.deepEqual(matched(entryAt(checks)), ['src/checks/survey.ts', 'src/checks/test-map.ts']);
    assert.deepEqual(matched(entryAt(cli)), ['src/cli/doctor.ts', 'src/cli/main.ts']);
  });

  it('says in the docs input that the changed list is cut only when git cut it', async () => {
    for (const cut of [false, true]) {
      const given = inputOf(await promptOf({ cut }), 'docs') ?? '';
      assert.match(given, /src\/checks\/survey\.ts/);
      assert.equal(/list of changed files is cut/.test(given), cut, given);
    }
  });

  it('names in the docs input a described file the change moved away', async () => {
    const changes: FileChange[] = [['R', 'src/checks/survey.ts', 'src/engine/survey.ts']];
    const given = inputOf(await promptOf({ changes }), 'docs') ?? '';
    assert.match(given, /docs\/design\/checks\/\*\.md/);
    assert.match(given, /src\/checks\/survey\.ts/);
  });

  it("lists the base's pages only in the docs input, not a page the batch added", async () => {
    const widened: Docs = {
      pages: [{ paths: ['docs/added.md'], describes: ['**'] }],
    };
    const given = inputOf(await promptOf({ later: docsMapOf(widened) }), 'docs') ?? '';
    assert.match(given, /docs\/design\/checks\/\*\.md/);
    assert.doesNotMatch(given, /docs\/added\.md/);
  });

  it('keeps the docs input within 256 KiB when very many changed paths match a page', async () => {
    const changes = Array.from({ length: 20_000 }, (_, n) => `src/checks/generated-${n}.ts`);
    const given = inputOf(await promptOf({ changes }), 'docs') ?? '';
    assert.ok(Buffer.byteLength(given) <= 256 * 1024, `${Buffer.byteLength(given)} bytes`);
    assert.match(given, /docs\/adr/);
    assert.match(given, /docs\/design\/checks\/\*\.md/);
  });

  it('leaves the docs input out of an attempt whose base has no docs part', async () => {
    const prompt = await promptOf({ atBase: docsMapOf('none') });
    assert.equal(inputOf(prompt, 'docs'), undefined);
    assert.match(prompt, /Document the survey\./);
  });

  it('gives the docs step the change from where the batch started', async () => {
    const prompt = await promptOf();
    assert.ok(prompt.includes(`source="the change since commit ${start}" name="change"`));
    assert.match(inputOf(prompt, 'change') ?? '', /\+the new line/);
  });

  it('ends a docs step that found the docs true done, with no commit', () => {
    const plans = plansOf();
    const ending = settleAttempt(
      {
        exit: { kind: 'exited', code: 0 },
        outDoc: outDoc({ status: 'done', summary: 'The docs are true' }),
        denials: 0,
        deniedTools: [],
        turns: 3,
        commits: { kind: 'counted', count: 0 },
      },
      plans.limits(docsRef),
    );
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });
});

describe('the pull request after the docs step', () => {
  it("the pull request keeps the Cellarman's sections after a docs step that wrote none", async () => {
    const done = behave.succeed();
    const store = openSqliteEventStore(':memory:');
    try {
      const brewing = createBrewing({
        store,
        runner: fakeBrewerRunner({
          survey: [done],
          'survey-check': [done],
          map: [done],
          gauge: [done],
          red: [done],
          'taste-tests': [done],
          implement: [behave.succeedWith({ howItWorks: 'The survey reads the docs part.' })],
          fine: [done],
          green: [done],
          mutants: [done],
          docs: [behave.succeedWithoutCommit('Nothing is stale')],
          taste: [done],
          'open-pull-request': [done],
        }),
        recipes: loaded().recipes,
        clock: () => new Date(at),
        limits: (stepId) =>
          stepId === 'implement'
            ? attemptLimits({ brewer: shippedBrewer('cellarman').brewer })
            : defaultLimits,
      });
      assert.ok(brewing.command({ kind: 'order', batchId: 'b1', order: { issue: 1 } }));
      const route = { kind: 'route', batchId: 'b1', recipe: 'deep-brew', reason: 'label' } as const;
      assert.ok(brewing.command({ ...route, source: 'label' }));
      await brewing.drive();
      const started = brewing
        .events()
        .flatMap((event) => (event.type === 'step.started' ? [event.stepId] : []));
      assert.deepEqual(started.slice(-4), ['mutants', 'docs', 'taste', 'open-pull-request']);
      const { body } = pullRequestText({
        title: 'Read the docs part',
        reports: stepReports(brewing.batch('b1')),
      });
      assert.match(body, /The survey reads the docs part\./);
    } finally {
      store.close();
    }
  });
});

describe('the docs step in the design pages and the decision record', () => {
  const read = (...path: string[]) => readFileSync(join(root, ...path), 'utf8');

  it('has a new ADR 0971 that names the brewer, the guard and what a Brewery adds by hand', () => {
    const name = readdirSync(join(root, 'docs', 'adr')).find((file) => file.startsWith('0971-'));
    assert.ok(name !== undefined, 'no docs/adr/0971-*.md');
    const text = read('docs', 'adr', name);
    assert.match(text, /^# 0971\. /m);
    assert.match(text, /^Date: .* · Status: /m);
    for (const word of [/scrivener-docs/, /docsOnly/, /recipes\//, /test-maps\//]) {
      assert.match(text, word);
    }
  });

  it('is described in the pages that own it', () => {
    const owned: [string, RegExp][] = [
      ['checks/test-map.md', /`docs`/],
      ['recipes/defaults.md', /defaults\/brewers\/scrivener-docs\.md/],
      ['recipes/recipes.md', /docsOnly/],
      ['recipes/brewers.md', /docs-part/],
    ];
    for (const [page, word] of owned) {
      assert.match(read('docs', 'design', ...page.split('/')), word, page);
    }
  });
});
