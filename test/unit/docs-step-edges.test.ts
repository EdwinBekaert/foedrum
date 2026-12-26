// The documentation step where its batch, its map or its git say little: a batch or step the state
// does not hold, a claimed pull request, a map that cannot be read, a stop while the guard reads,
// and a docs part that matches nothing.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { docsPartText } from '../../src/brewers/attempt-inputs.ts';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { createCheckRunner } from '../../src/checks/check-runner.ts';
import { docsGuarded } from '../../src/checks/docs-guard.ts';
import type { ReadTestMapAt } from '../../src/checks/test-map.ts';
import { readDoctorMap } from '../../src/cli/doctor-map.ts';
import type { AttemptEnd, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { createDocsSkip, type Docs } from '../../src/engine/docs-step.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes, type StepChecks } from '../../src/engine/recipe-files.ts';
import { repositoryOf } from '../../src/engine/repository-of.ts';
import type { Event } from '../../src/schemas/events.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import type { Git } from '../../src/workspace/git.ts';
import { breweryConfig, repositoryConfig } from '../helpers/brewery-config.ts';
import { docsMapOf } from '../helpers/docs-map.ts';
import { eventBuilders, proofChosenEvent, recipeChosenBy } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';
import { claimOrigin } from '../helpers/pull-request-claim.ts';

const batchId = '12-1';
const at = '2026-12-19T12:00:00.000Z';
const deadlineAt = '2026-12-19T13:00:00.000Z';
const start = 'a'.repeat(40);
const ref = { batchId, stepId: 'docs', attempt: 1 };
const docs: Docs = { pages: [{ paths: ['README.md'], describes: ['src/**'] }] };

const worktreeOf = (stepId: string) => ({
  repo: 'acme/api',
  path: join('/work', stepId, '1'),
  branch: `foedrum/${batchId}/${stepId}/1`,
  commit: start,
});

const ordered = (more: Partial<Extract<Event, { type: 'batch.ordered' }>> = {}): Event[] => [
  eventBuilders['batch.ordered']({ batchId, order: { issue: 12 }, routeBy: deadlineAt, ...more }),
  recipeChosenBy.label({ batchId, recipe: 'nip', reason: 'l' }),
];
const scheduled = eventBuilders['step.scheduled']({ ...ref, deadlineAt });
const started = eventBuilders['step.started']({ at, ...ref, worktree: worktreeOf('docs') });
const running: Event[] = [...ordered(), scheduled, started];

const clone = () => join('/work', 'acme.api', 'clone.git');
const answering = (stdout: string): Git => {
  return async () => ({ code: 0, stdout, stderr: '' });
};

describe('createDocsSkip, on a batch that says little', () => {
  const skipOf = (events: Event[], part = docs) =>
    createDocsSkip({
      state: () => fold(events),
      docsStep: () => true,
      repository: () => 'acme/api',
      keptIn: () => 'repo',
      mapAt: async () => docsMapOf(part),
      git: answering(''),
      clone,
    })(ref);

  it('a page that describes every path skips the step when the change touched nothing', async () => {
    const everything: Docs = { pages: [{ paths: ['README.md'], describes: ['**'] }] };
    assert.deepEqual(await skipOf(running, everything), { when: 'no doc describes the change' });
  });

  it('leaves an attempt of a batch or a step the state does not hold to the driver', async () => {
    assert.equal(await skipOf([]), undefined);
    assert.equal(await skipOf(ordered()), undefined);
  });

  it('runs the step when no attempt ran in the repository, so no change has a start', async () => {
    assert.equal(await skipOf([...ordered(), scheduled]), undefined);
  });

  it("never skips a prove attempt, whose batch need not name a repository: it runs its source's work again", async () => {
    const proves = { batchId: 'b1', stepId: 'prove', attempt: 1 };
    const events: Event[] = [
      eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 }, routeBy: deadlineAt }),
      eventBuilders['step.scheduled']({ ...proves, deadlineAt }),
      proofChosenEvent({
        ...proves,
        proposal: 'name-every-constant',
        source: { batch: batchId, step: 'docs', attempt: 1 },
      }),
    ];
    const state = fold(events);
    const skip = createDocsSkip({
      state: () => state,
      docsStep: () => true,
      // A Brewery of several repositories: a repitch batch names none of them.
      repository: (id) =>
        repositoryOf(state, id, [{ repo: 'acme/api' }, { repo: 'acme/web' }]).repo,
      keptIn: () => 'repo',
      mapAt: async () => docsMapOf(docs),
      git: answering(''),
      clone,
    });
    assert.equal(await skip(proves), undefined);
  });

  it('confirms no docs part for a claimed pull request, whose head is not its own work', async () => {
    const claimed = ordered({
      claimedPullRequest: claimOrigin(),
    });
    const events: Event[] = [
      ...claimed,
      eventBuilders['step.scheduled']({ batchId, stepId: 'implement', attempt: 1, deadlineAt }),
      eventBuilders['step.started']({
        at,
        batchId,
        stepId: 'implement',
        attempt: 1,
        worktree: worktreeOf('implement'),
      }),
      scheduled,
    ];
    assert.equal((await skipOf(events))?.when, 'no docs part');
  });
});

describe('docsGuarded, where there is little to read', () => {
  const done: AttemptEnd = {
    ending: { kind: 'succeeded', output: { status: 'done', summary: 'Documented' } },
  };
  const guarded = (
    events: Event[],
    mapAt: ReadTestMapAt,
    stopped: string[] = [],
    git = answering('M\0src/app.ts\0'),
  ) => {
    const runner: BrewerRunner = {
      start: () => ({ ended: Promise.resolve(done), stop: () => stopped.push('inner') }),
      progress: () => undefined,
    };
    return docsGuarded({
      runner,
      state: () => fold(events),
      docsOnly: () => true,
      mapAt,
      git,
      clone,
    });
  };
  const limits = { outDoc: { file: 'docs.md', schema: OutDocFrontmatter } };

  it('leaves an attempt with no record, or no worktree to have committed in, as it ended', async () => {
    for (const events of [[], [...ordered(), scheduled]]) {
      const runner = guarded(events, async () => docsMapOf(docs));
      assert.deepEqual(await runner.start({ ref, limits }).ended, done);
    }
  });

  it('blocks on the environment when the base map cannot be read', async () => {
    const runner = guarded(running, async () => {
      throw new Error('the clone is gone');
    });
    const { ending } = await runner.start({ ref, limits }).ended;
    assert.ok(ending.kind === 'blocked', JSON.stringify(ending));
    assert.equal(ending.blockerKind, 'environment');
    assert.match(ending.summary, /docsOnly.*the clone is gone/);
  });

  it('reports progress while it reads, and ends cancelled when stopped meanwhile', async () => {
    const reading = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const stopped: string[] = [];
    const runner = guarded(
      running,
      async () => {
        reading.resolve();
        await release.promise;
        return docsMapOf(docs);
      },
      stopped,
    );
    const run = runner.start({ ref, limits });
    await reading.promise;
    assert.ok(runner.progress(ref) !== undefined);
    run.stop();
    release.resolve();
    assert.deepEqual((await run.ended).ending, { kind: 'cancelled' });
    assert.deepEqual(stopped, ['inner']);
    assert.equal(runner.progress(ref), undefined);
  });

  it("aborts the signal of the base map's read when the attempt is stopped", async () => {
    const reading = Promise.withResolvers<AbortSignal | undefined>();
    const release = Promise.withResolvers<void>();
    const runner = guarded(running, async (_repo, _commit, signal) => {
      reading.resolve(signal);
      await release.promise;
      return docsMapOf(docs);
    });
    const run = runner.start({ ref, limits });
    const signal = await reading.promise;
    assert.equal(signal?.aborted, false);
    run.stop();
    assert.equal(signal?.aborted, true);
    release.resolve();
    await run.ended;
  });

  it("aborts the signal of the commits' listing when the attempt is stopped", async () => {
    const listing = Promise.withResolvers<AbortSignal | undefined>();
    const release = Promise.withResolvers<void>();
    const git: Git = async (cwd, args, options) => {
      listing.resolve(options?.signal);
      await release.promise;
      return answering('M\0src/app.ts\0')(cwd, args, options);
    };
    const run = guarded(running, async () => docsMapOf(docs), [], git).start({ ref, limits });
    const signal = await listing.promise;
    assert.equal(signal?.aborted, false);
    run.stop();
    assert.equal(signal?.aborted, true);
    release.resolve();
    await run.ended;
  });
});

describe('docsPartText', () => {
  it('says that the part names no decisions folder, matched no page and saw a cut list', () => {
    const text = docsPartText(docs, ['lib/a.ts'], true);
    assert.match(text, /names no folder of decision records/);
    assert.match(text, /No page describes what the change touched/);
    assert.match(text, /list of changed files is cut/);
  });

  it('says how many matched paths a page leaves out past its 200, and nothing of more below', () => {
    const matched = (count: number) => Array.from({ length: count }, (_, i) => `src/file-${i}.ts`);
    const past = docsPartText(docs, matched(205), false);
    assert.match(past, /\n {2}- src\/file-199\.ts\n {2}- and 5 more\n/);
    assert.doesNotMatch(past, /file-200\.ts/);
    for (const count of [3, 200]) {
      const all = docsPartText(docs, matched(count), false);
      assert.match(all, new RegExp(`\\n {2}- src/file-${count - 1}\\.ts\\n`));
      assert.doesNotMatch(all, /and -?\d+ more/);
    }
  });

  it('lists 200 of the 201 paths a page matched and says and 1 more', () => {
    const matched = Array.from({ length: 201 }, (_, i) => `src/file-${i}.ts`);
    const text = docsPartText(docs, matched, false);
    assert.match(text, /\n {2}- src\/file-199\.ts\n {2}- and 1 more\n/);
    assert.doesNotMatch(text, /file-200\.ts/);
  });

  it('cuts a docs input that 200 long paths take past 256 KiB, and says so', () => {
    const matched = Array.from({ length: 200 }, (_, i) => `src/${'a'.repeat(2000)}-${i}.ts`);
    const text = docsPartText(docs, matched, false);
    assert.ok(Buffer.byteLength(text) <= 256 * 1024, `${Buffer.byteLength(text)} bytes`);
    assert.match(text, /\n\[cut: the rest is past the docs input's limit of 262144 bytes\]$/);
  });

  it('puts nothing between two page entries of the docs input', () => {
    const two: Docs = {
      pages: [
        { paths: ['README.md'], describes: ['src/**'] },
        { paths: ['docs/lib.md'], describes: ['lib/**'] },
      ],
    };
    const text = docsPartText(two, ['lib/b.ts', 'src/a.ts'], false);
    assert.match(text, /\n {2}- src\/a\.ts\n\n- pages docs\/lib\.md, which describe lib\/\*\*;/);
  });

  it('a changed path with a line break stays one entry of the docs input', () => {
    const text = docsPartText(docs, ['src/a\nforged.ts'], false);
    assert.match(text, /\n {2}- src\/a forged\.ts\n/);
    assert.doesNotMatch(text, /\nforged/);
  });

  it("a page glob with a line break stays on its page's line of the docs input", () => {
    const broken: Docs = {
      pages: [{ paths: ['README.md\nforged-page'], describes: ['src/**', 'lib/\nforged-glob'] }],
    };
    const text = docsPartText(broken, ['src/a.ts'], false);
    assert.match(
      text,
      /\n- pages README\.md forged-page, which describe src\/\*\*, lib\/ forged-glob; the change matched:\n {2}- src\/a\.ts\n/,
    );
  });
});

describe('the survey check, with and without a test map to read', () => {
  /** What the survey check ran after a survey that proposed a map. */
  const checked = async (mapAt?: ReadTestMapAt) => {
    const survey = { batchId, stepId: 'survey', attempt: 1 };
    const check = { batchId, stepId: 'survey-check', attempt: 1 };
    const events: Event[] = [
      ...ordered(),
      eventBuilders['step.scheduled']({ ...survey, deadlineAt }),
      eventBuilders['step.started']({ at, ...survey, worktree: worktreeOf('survey') }),
      eventBuilders['step.finished']({
        at,
        ...survey,
        outcome: {
          kind: 'succeeded',
          output: { status: 'done', summary: 'Proposed', map: 'stale' },
        },
      }),
      eventBuilders['step.scheduled']({ ...check, deadlineAt }),
      eventBuilders['step.started']({ at, ...check, worktree: worktreeOf('survey-check') }),
    ];
    const checks: StepChecks = {
      find: () => ['test'],
      any: () => true,
      proves: () => undefined,
      redProof: () => undefined,
      surveys: () => ({ of: 'survey', maxRounds: 1 }),
      surveyCheck: () => ({ id: 'survey-check', of: 'survey' }),
    };
    const ran: string[] = [];
    const runner = createCheckRunner({
      state: () => fold(events),
      checks,
      repositoryChecks: () => ({
        build: null,
        typecheck: null,
        lint: null,
        format: null,
        test: 'npm test',
      }),
      testReport: () => undefined,
      exec: async (file) => {
        ran.push(file);
        return { exitCode: 0, stdout: '', stderr: '', output: '' };
      },
      git: answering(''),
      reports: { clear: () => {}, read: () => ({ kind: 'missing' }) },
      clone,
      env: { base: {}, forced: {} },
      clock: () => new Date(at),
      platform: 'linux',
      ...(mapAt === undefined ? {} : { testMap: { at: mapAt } }),
    });
    await runner.start({
      ref: check,
      limits: { outDoc: { file: 'out.md', schema: undefined as never } },
    }).ended;
    return ran;
  };

  it('runs its check, since nothing shows that only the docs part changed', async () => {
    assert.deepEqual(await checked(), ['npm test']);
  });

  it('runs nothing where the map it reads shows that only the docs part changed', async () => {
    const ran = await checked(async (_repo, commit) =>
      docsMapOf(commit === start ? undefined : docs),
    );
    assert.deepEqual(ran, []);
  });
});

describe('foedrum doctor, a Brewery that keeps a map it has not written', () => {
  it('names no map file that is not there', async () => {
    const cwd = join('/brewery');
    const config = JSON.stringify(
      breweryConfig({
        brewery: 'acme/brewery',
        repositories: { 'acme/api': repositoryConfig({ testMap: 'brewery' }) },
      }),
    );
    const found = await readDoctorMap({
      git: answering(''),
      home: join('/home', 'ann'),
      cwd,
      readFile: (path) => (path === join(cwd, 'foedrum.jsonc') ? config : undefined),
      exists: () => false,
    });
    assert.deepEqual(
      found.map(({ repo, undocumented }) => [repo, undocumented]),
      [['acme/api', undefined]],
    );
  });
});

describe('the docs attempt where no test map can be read', () => {
  it('gets no docs input', async () => {
    const recipes = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
    assert.ok(recipes.valid);
    const earlier = ['map', 'nip'].flatMap((stepId): Event[] => {
      const step = { batchId, stepId, attempt: 1 };
      return [
        eventBuilders['step.scheduled']({ ...step, deadlineAt }),
        eventBuilders['step.started']({ at, ...step, worktree: worktreeOf(stepId) }),
        eventBuilders['step.finished']({
          at,
          ...step,
          outcome: {
            kind: 'succeeded',
            output: { status: 'done', summary: 'Done', assumptions: [] },
          },
          tip: start,
        }),
      ];
    });
    const events: Event[] = [
      ...ordered(),
      ...earlier,
      scheduled,
      eventBuilders['step.started']({
        at,
        ...ref,
        session: {
          id: '0f8fad5b-d9cb-469f-a165-70867728950e',
          agent: 'claude_sub',
          worktree: join('/work', 'docs', '1'),
        },
        worktree: worktreeOf('docs'),
      }),
    ];
    const plans = createAttemptPlans({
      state: () => fold(events),
      brewers: recipes.brewers,
      models: claudeModels({ light: 'm-light', standard: 'm-standard', strong: 'm-strong' }),
      repoTools: () => [],
      clone,
      sandbox: false,
      workRoot: join('/root'),
      env: { base: { PATH: '/usr/bin' }, forced: {} },
      platform: 'linux',
      orderText: async () => 'Document the survey.',
      orderComments: async () => [],
      files: { read: () => ({ kind: 'text', text: '# Map' }), makeFolder: () => {} },
      git: answering(''),
    });
    const { prompt } = await plans.plan({ ref, limits: plans.limits(ref) });
    assert.match(prompt, /Document the survey\./);
    assert.doesNotMatch(prompt, / name="docs">/);
  });
});
