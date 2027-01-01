// What a brewer step's attempt records of its recipe, brewer and lens files as it starts, and what
// the status comment says of them. Real recipe files loaded from text, a store in memory and fake
// worktrees: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { wireDriver } from '../../src/cli/driver-wiring.ts';
import type { AttemptEnd } from '../../src/engine/brewer-runner.ts';
import { openDriver } from '../../src/engine/driver.ts';
import { fold } from '../../src/engine/fold.ts';
import { projectReads, projectShelf } from '../../src/engine/project-shelf.ts';
import type { BreweryFiles } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import type { CheckoutPlace, Committed, StepFiles } from '../../src/engine/step-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { brewerFile, recipeFile, writerFile } from '../helpers/brewery-files.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { ownFiles } from '../helpers/project-files.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';
import { lensFile, loadedFrom, tasterFile } from '../helpers/shelf.ts';
import { blobId, recordedFile } from '../helpers/step-files.ts';

const BASE = '1'.repeat(40);
const BREWERY_COMMIT = 'b'.repeat(40);
const DEFAULT_COMMIT = 'd'.repeat(40);
const NOW = new Date('2026-12-15T12:00:00.000Z');
const LATER = '2099-01-01T00:00:00.000Z';

const pale = recipeFile(
  'pale',
  [
    brewerStep('brew', 'brewmaster'),
    brewerStep('taste', 'taster', {
      lenses: ['diff/malt', 'diff/hops'],
      onFindings: { goto: 'brew', maxRounds: 1 },
    }),
    { action: 'openPullRequest' },
  ],
  { testFirst: false },
);
const brewmaster = writerFile('brewmaster', {
  inputs: [{ name: 'craft', from: 'lens:diff/yeast' }],
});
const yeast = lensFile('diff/yeast', 'Mind the yeast.\n');
const malt = lensFile('diff/malt', 'Mind the malt.\n');
// Not ASCII, so a length counted in characters gives another blob id.
const hops = lensFile('diff/hops', 'Mind the hops – all of them ✓.\n', 'defaults/');

const files: BreweryFiles = {
  recipes: [pale],
  brewers: [brewmaster, tasterFile],
  lenses: [yeast, malt],
  defaults: { lenses: [hops] },
};

/** A checkout whose `commit` on GitHub holds `text` at whatever path is asked. */
const holding = (commit: string, repo: string, text: string) => ({
  commit,
  repo,
  blob: blobId(text),
});

/** Both checkouts hold every file of `files` as it was read. */
const allHeld: Committed = async (place, path) => {
  const file = [pale, brewmaster, tasterFile, yeast, malt, hops].find((each) => each.path === path);
  if (file === undefined) return undefined;
  return place === 'brewery'
    ? holding(BREWERY_COMMIT, 'acme/brewery', file.text)
    : holding(DEFAULT_COMMIT, 'acme/foedrum', file.text);
};

interface Start {
  committed?: Committed;
  /** The repository's own files, read at the batch's recorded commit. */
  own?: Partial<BreweryFiles>;
}

/** The files the start of step `stepId` of a batch of `pale` records. */
const startOf = async (stepId: string, { committed, own }: Start = {}): Promise<StepFiles> => {
  const reads = projectReads();
  if (own !== undefined) reads.set('acme/web', BASE, ownFiles(own));
  const { recipes } = projectShelf(loadedFrom(files), {
    brewery: files,
    unsandboxed: false,
    counts: () => own !== undefined,
    reads,
  });
  const store = openSqliteEventStore(':memory:');
  store.replay([
    eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 1 }, routeBy: LATER }),
    recipeChosenBy.label({
      batchId: 'b1',
      recipe: 'pale',
      reason: 'label',
      base: BASE,
      ...(own === undefined ? {} : { projectFiles: true }),
    }),
    eventBuilders['step.scheduled']({ batchId: 'b1', stepId, attempt: 1, deadlineAt: LATER }),
  ]);
  const reported: unknown[] = [];
  const driver = await openDriver({
    store,
    recipes,
    repositories: [{ repo: 'acme/web' }],
    runner: {
      start: () => ({ ended: new Promise<AttemptEnd>(() => {}), stop: () => {} }),
      progress: () => undefined,
    },
    worktrees: [{ repo: 'acme/web', base: 'origin/main', manager: fakeWorktrees() }],
    reads: () => true,
    clock: () => NOW,
    lock: () => fakeLock('cellar'),
    takes: () => true,
    stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
    limits: () => defaultLimits,
    report: (notice) => void reported.push(notice),
    ...(committed === undefined ? {} : { committed }),
  });
  try {
    await driver.drive();
    const started = store
      .eventsAfter(0)
      .map(({ event }) => event)
      .find((event) => event.type === 'step.started');
    assert.ok(started, `no attempt started: ${JSON.stringify(reported)}`);
    const recorded = (started as Event & { files?: StepFiles }).files;
    assert.ok(recorded, 'the start records no files');
    return recorded;
  } finally {
    driver.close();
    store.close();
  }
};

const byName = <T extends { name: string }>(found: readonly T[]): T[] =>
  [...found].sort((a, b) => a.name.localeCompare(b.name));

describe('the start of a brewer’s step', () => {
  it('records its recipe, its brewer and the lens its brewer reads through its inputs, each with its origin and version', async () => {
    assert.deepStrictEqual(await startOf('brew'), {
      recipe: recordedFile({ path: pale.path, version: blobId(pale.text) }),
      brewer: recordedFile({
        name: 'brewmaster',
        path: brewmaster.path,
        version: blobId(brewmaster.text),
      }),
      lenses: [recordedFile({ name: 'diff/yeast', path: yeast.path, version: blobId(yeast.text) })],
    });
  });

  it('records each lens of a step of several lenses with its own origin and the blob id of its text', async () => {
    const { lenses } = await startOf('taste');

    assert.deepStrictEqual(byName(lenses), [
      recordedFile({
        origin: 'default',
        name: 'diff/hops',
        path: hops.path,
        version: blobId(hops.text),
      }),
      recordedFile({ name: 'diff/malt', path: malt.path, version: blobId(malt.text) }),
    ]);
  });

  it('records a project’s file with the batch’s recorded commit and repository', async () => {
    const recipe = { path: pale.path, text: `${pale.text}\n// Ours.\n` };
    const brewer = { path: brewmaster.path, text: `${brewmaster.text}\nOurs.\n` };
    const lens = lensFile('diff/yeast', 'Mind our own yeast.\n');
    // A checkout that holds the same text is not where a project's file comes from.
    const committed: Committed = async (_, path) => {
      const found = [recipe, brewer, lens].find((each) => path.endsWith(each.path));
      return found && holding(BREWERY_COMMIT, 'acme/brewery', found.text);
    };
    const own = { recipes: [recipe], brewers: [brewer], lenses: [lens] };
    const recorded = (name: string, path: string, text: string) =>
      recordedFile({
        origin: 'project',
        name,
        path: `.foedrum/${path}`,
        version: blobId(text),
        commit: BASE,
        repo: 'acme/web',
      });

    assert.deepStrictEqual(await startOf('brew', { own, committed }), {
      recipe: recorded('pale', recipe.path, recipe.text),
      brewer: recorded('brewmaster', brewer.path, brewer.text),
      lenses: [recorded('diff/yeast', lens.path, lens.text)],
    });
  });

  it('records a Brewery’s file with the commit of the Brewery’s checkout that holds its text', async () => {
    const { recipe, brewer } = await startOf('brew', { committed: allHeld });

    assert.deepStrictEqual(
      [recipe.commit, recipe.repo, brewer.commit, brewer.repo],
      [BREWERY_COMMIT, 'acme/brewery', BREWERY_COMMIT, 'acme/brewery'],
    );
  });

  it('records a default with the commit of Foedrum’s checkout that holds its text', async () => {
    const { lenses } = await startOf('taste', { committed: allHeld });

    assert.deepStrictEqual(byName(lenses)[0], {
      ...recordedFile({
        origin: 'default',
        name: 'diff/hops',
        path: hops.path,
        version: blobId(hops.text),
      }),
      commit: DEFAULT_COMMIT,
      repo: 'acme/foedrum',
    });
  });

  it('records no commit for a Brewery’s file or a default whose checkout’s commit holds another text', async () => {
    const committed: Committed = async (place: CheckoutPlace) =>
      holding(place === 'brewery' ? BREWERY_COMMIT : DEFAULT_COMMIT, 'acme/x', 'Edited since.\n');

    const { lenses } = await startOf('taste', { committed });

    assert.deepStrictEqual(
      byName(lenses).map(({ version, commit, repo }) => ({ version, commit, repo })),
      [
        { version: blobId(hops.text), commit: undefined, repo: undefined },
        { version: blobId(malt.text), commit: undefined, repo: undefined },
      ],
    );
  });

  it('records no commit for a default when Foedrum runs from no checkout', async () => {
    const committed: Committed = async (place, path) =>
      place === 'default' ? undefined : allHeld(place, path);

    const { lenses } = await startOf('taste', { committed });

    assert.deepStrictEqual(
      byName(lenses).map(({ commit }) => commit),
      [undefined, BREWERY_COMMIT],
    );
  });

  it('keeps a commit that no GitHub repository has, with no repository', async () => {
    const committed: Committed = async (place, path) => {
      const found = await allHeld(place, path);
      if (found === undefined) return undefined;
      const { repo: _, ...local } = found;
      return local;
    };

    const { recipe } = await startOf('brew', { committed });

    assert.deepStrictEqual([recipe.commit, recipe.repo], [BREWERY_COMMIT, undefined]);
  });
});

describe('wireDriver: the commits of a step’s files', () => {
  const f = serveFixture();

  it('asks the shell what its checkouts hold as a brewer’s step starts', async () => {
    const asked: string[] = [];
    const store = openSqliteEventStore(':memory:');
    store.replay([
      eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: LATER }),
      recipeChosenBy.label({ batchId: '12-1', recipe: 'stout', reason: 'label' }),
      eventBuilders['step.scheduled']({
        batchId: '12-1',
        stepId: 'brew',
        attempt: 1,
        deadlineAt: LATER,
      }),
    ]);
    const { driver } = await wireDriver(
      f.setup,
      f.shell({
        openStore: () => store,
        committed: async (place, path) => {
          asked.push(`${place} ${path}`);
          return undefined;
        },
      }),
      { lock: f.lock },
      { takes: () => true, say: () => {}, report: () => {} },
    );

    await driver.tick();

    const types = store.eventsAfter(0).map(({ event }) => event.type);
    assert.ok(types.includes('step.started'), types.join(', '));
    assert.ok(asked.includes('brewery recipes/stout.jsonc'), `asked: ${asked.join(', ')}`);
  });
});

const C_BREWERY = '2'.repeat(40);
const C_DEFAULT = '3'.repeat(40);
const C_PROJECT = '4'.repeat(40);

interface Ran {
  stepId: string;
  attempt?: number;
  files: StepFiles;
}

/** The status comment of a batch whose attempts `ran`, each started with its files and ended. */
const statusOf = (...ran: Ran[]): string => {
  const events: Event[] = [
    eventBuilders['batch.ordered']({ batchId: '7-1', order: { issue: 7 }, routeBy: LATER }),
    recipeChosenBy.label({ batchId: '7-1', recipe: 'pale', reason: 'label', origin: 'brewery' }),
    ...ran.flatMap(({ stepId, attempt = 1, files: recorded }) => {
      const ref = { batchId: '7-1', stepId, attempt };
      const started = { ...ref, files: recorded };
      return [
        eventBuilders['step.scheduled']({ ...ref, deadlineAt: LATER }),
        eventBuilders['step.started']({ ...started }),
        eventBuilders['step.finished']({
          ...ref,
          outcome: { kind: 'failed', retryable: true, reason: 'crash' },
        }),
      ];
    }),
  ];
  const batch = fold(events).batches.get('7-1');
  assert.ok(batch);
  return renderStatus(batch, ['brew', 'taste']);
};

const paleRecipe = recordedFile({ commit: C_BREWERY, repo: 'acme/brewery' });
const defaultBrewer = recordedFile({
  origin: 'default',
  name: 'brewmaster',
  path: 'defaults/brewers/brewmaster.md',
  commit: C_DEFAULT,
  repo: 'acme/foedrum',
});
const projectLens = (name: string, fields: Parameters<typeof recordedFile>[0] = {}) =>
  recordedFile({
    origin: 'project',
    name: `diff/${name}`,
    path: `.foedrum/lenses/diff/${name}.md`,
    commit: C_PROJECT,
    repo: 'acme/web',
    ...fields,
  });

describe('the status comment on a step’s files', () => {
  it('names the origin of the recipe, each brewer and each lens in the status comment', () => {
    const correctness = recordedFile({
      origin: 'default',
      name: 'diff/correctness',
      path: 'defaults/lenses/diff/correctness.md',
      commit: C_DEFAULT,
      repo: 'acme/foedrum',
    });

    const text = statusOf({
      stepId: 'brew',
      files: {
        recipe: paleRecipe,
        brewer: defaultBrewer,
        lenses: [projectLens('yeast'), correctness],
      },
    });

    for (const link of [
      `[brewery/pale](<https://github.com/acme/brewery/blob/${C_BREWERY}/recipes/pale.jsonc>)`,
      `[default/brewmaster](<https://github.com/acme/foedrum/blob/${C_DEFAULT}/defaults/brewers/brewmaster.md>)`,
      `[project/diff/yeast](<https://github.com/acme/web/blob/${C_PROJECT}/.foedrum/lenses/diff/yeast.md>)`,
      `[default/diff/correctness](<https://github.com/acme/foedrum/blob/${C_DEFAULT}/defaults/lenses/diff/correctness.md>)`,
    ]) {
      assert.ok(text.includes(link), `no ${link} in:\n${text}`);
    }
  });

  it('names a file with no commit, or a commit not on GitHub, with its version and no link', () => {
    const { repo: _, ...local } = defaultBrewer;

    const text = statusOf({
      stepId: 'brew',
      files: {
        recipe: recordedFile({ version: 'a1'.repeat(20) }),
        brewer: { ...local, version: 'c2'.repeat(20) },
        lenses: [],
      },
    });

    assert.match(text, /brewery\/pale.*a1a1a1a1/);
    assert.match(text, /default\/brewmaster.*c2c2c2c2/);
    assert.doesNotMatch(text, /\/blob\/|(?:pale|brewmaster)\]\(/);
  });

  it('links a file name with a space, brackets, a # and a line break to that file only, its name on one line', () => {
    const name = 'a [b]? #x\ny';

    const text = statusOf({
      stepId: 'brew',
      files: { recipe: paleRecipe, brewer: defaultBrewer, lenses: [projectLens(name)] },
    });

    const found = /\[(?:\\.|[^\]\\\n])*project\/diff\/a (?:\\.|[^\]\\\n])*\]\(<([^<>\n]*)>\)/.exec(
      text,
    );
    assert.ok(found, `no link of the lens on one line in:\n${text}`);
    const url = new URL(found[1] ?? '');
    assert.deepStrictEqual([url.host, url.search, url.hash], ['github.com', '', '']);
    assert.equal(
      decodeURIComponent(url.pathname),
      `/acme/web/blob/${C_PROJECT}/.foedrum/lenses/diff/${name}.md`,
    );
  });

  it('shows nothing of a file name that looks like a secret', () => {
    // Built at run time, so no scanner takes this file for one that holds a token.
    const secret = ['ghp', 'A1b2'.repeat(9)].join('_');

    const text = statusOf({
      stepId: 'brew',
      files: {
        recipe: paleRecipe,
        brewer: defaultBrewer,
        lenses: [projectLens(secret), projectLens('yeast')],
      },
    });

    assert.match(text, /\[project\/diff\/yeast\]/);
    assert.doesNotMatch(text, /A1b2/);
  });

  it('keeps what it said of a step that ran when a later step read another version of the recipe', () => {
    const files = (version: string): StepFiles => ({
      recipe: recordedFile({ version }),
      brewer: recordedFile({ name: 'brewmaster', path: 'brewers/brewmaster.md' }),
      lenses: [],
    });

    const text = statusOf(
      { stepId: 'brew', files: files('a1'.repeat(20)) },
      { stepId: 'taste', files: files('c2'.repeat(20)) },
    );

    assert.match(text, /a1a1a1a1/);
    assert.match(text, /c2c2c2c2/);
  });

  it('shows a second attempt that ran with another version of a brewer with its own', () => {
    const files = (version: string): StepFiles => ({
      recipe: recordedFile(),
      brewer: recordedFile({ name: 'brewmaster', path: 'brewers/brewmaster.md', version }),
      lenses: [],
    });

    const text = statusOf(
      { stepId: 'brew', files: files('a1'.repeat(20)) },
      { stepId: 'brew', attempt: 2, files: files('c2'.repeat(20)) },
    );

    assert.match(text, /brewery\/brewmaster.*a1a1a1a1/);
    assert.match(text, /brewery\/brewmaster.*c2c2c2c2/);
  });

  it('stays within GitHub’s length with the longest names', () => {
    const long = (step: number, lens: number) => `${'n'.repeat(240)}-${step}-${lens}`;

    const text = statusOf(
      ...Array.from({ length: 40 }, (_, step) => ({
        stepId: `taste-${step}`,
        files: {
          recipe: paleRecipe,
          brewer: defaultBrewer,
          lenses: Array.from({ length: 10 }, (__, lens) => projectLens(long(step, lens))),
        },
      })),
    );

    assert.ok(text.length <= 65_536, `${text.length} characters`);
    assert.match(text, new RegExp(`project/diff/n+.*/blob/${C_PROJECT}/`));
  });
});
