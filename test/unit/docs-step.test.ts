// The documentation step's skip: the decision from plain data, the reads of the base's docs part and
// of the changed paths through an injected map reader and a fake git, and the driver that ends a
// skipped attempt with no session.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { MapRead } from '../../src/checks/test-map.ts';
import type { AttemptEnd, AttemptStart, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { createDocsSkip, type Docs, type DocsSkip, docsSkip } from '../../src/engine/docs-step.ts';
import { type Driver, openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import type { Event, ScheduleRoute } from '../../src/schemas/events.ts';
import type { TestMap } from '../../src/schemas/test-map.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';

const batchId = '12-1';
const at = '2026-12-19T12:00:00.000Z';
const deadlineAt = '2026-12-19T13:00:00.000Z';
// The commits of the batch: where its change starts, then each step's tip.
const start = 'a'.repeat(40);
const built = '1'.repeat(40);
const documented = '2'.repeat(40);
const fixed = '3'.repeat(40);

const docs: Docs = {
  decisions: 'docs/adr',
  pages: [
    { paths: ['docs/design/checks/*.md'], describes: ['src/checks/**'] },
    { paths: ['README.md'], describes: ['src/cli/**', 'package.json'] },
  ],
};
const described = 'src/checks/survey.ts';
const undescribed = 'src/engine/driver.ts';

const testMap = {
  derivedFrom: { globs: ['**/package.json'], paths: ['package.json'] },
  modules: [
    {
      name: 'api',
      code: ['src/**'],
      tests: { paths: ['test/**'] },
      testReport: { format: 'tap', path: 'reports/test.tap' },
      coverage: 'none',
    },
  ],
};

/** The test map as it is read, with `part` as its docs part, or without one. */
const mapOf = (part?: Docs): MapRead => ({
  kind: 'map',
  map: (part === undefined ? testMap : { ...testMap, docs: part }) as unknown as TestMap,
});

describe('docsSkip: why the docs step has nothing to do', () => {
  it('docsSkip says there is no docs part, or that no page describes what changed', () => {
    assert.equal(docsSkip([described], undefined), 'no docs part');
    assert.equal(docsSkip([described], 'none'), 'no docs part');
    assert.equal(
      docsSkip([undescribed, 'docs/adr/0001-a.md'], docs),
      'no doc describes the change',
    );
    assert.equal(docsSkip([], docs), 'no doc describes the change');
    assert.equal(docsSkip([undescribed, described], docs), undefined);
    assert.equal(docsSkip(['package.json'], docs), undefined);
  });

  it("docsSkip reads a page's describes globs as the test map's other globs are read", () => {
    const of = (glob: string): Docs => ({ pages: [{ paths: ['README.md'], describes: [glob] }] });
    assert.equal(docsSkip(['.github/workflows/ci.yml'], of('**')), undefined);
    assert.equal(docsSkip(['src/a/b.ts'], of('src/**')), undefined);
    assert.equal(docsSkip(['src/a/b.ts'], of('src/*')), 'no doc describes the change');
    assert.equal(docsSkip(['lib/src/a.ts'], of('src/**')), 'no doc describes the change');
  });
});

const ordered: Event[] = [
  eventBuilders['batch.ordered']({ batchId, order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId, recipe: 'pint', reason: 'l' }),
];

type Outcome = Extract<Event, { type: 'step.finished' }>['outcome'];
const done: Outcome = {
  kind: 'succeeded',
  output: { status: 'done', summary: 'Done', assumptions: [] },
};

const scheduled = (
  stepId: string,
  attempt: number,
  more: { route?: ScheduleRoute; retry?: true } = {},
): Event => eventBuilders['step.scheduled']({ batchId, stepId, attempt, deadlineAt, ...more });

/** An attempt that ran in a worktree at `commit` and ended as `outcome`, its branch at `tip`. */
const ran = (
  stepId: string,
  attempt: number,
  commit: string,
  tip: string | undefined,
  outcome: Outcome = done,
): Event[] => [
  eventBuilders['step.started']({
    at,
    batchId,
    stepId,
    attempt,
    worktree: {
      repo: 'acme/api',
      path: join('/work', stepId, String(attempt)),
      branch: `foedrum/${batchId}/${stepId}/${attempt}`,
      commit,
    },
  }),
  eventBuilders['step.finished']({
    at,
    batchId,
    stepId,
    attempt,
    outcome,
    ...(tip === undefined ? {} : { tip }),
  }),
];

/** The batch up to its first docs attempt, scheduled. */
const firstRound: Event[] = [
  ...ordered,
  scheduled('implement', 1),
  ...ran('implement', 1, start, built),
  scheduled('docs', 1),
];

/** A docs step that committed, then a fix round, up to the second docs attempt, scheduled. */
const fixRound: Event[] = [
  ...firstRound,
  ...ran('docs', 1, built, documented),
  scheduled('implement', 2, { route: { from: 'taste', why: 'findings' } }),
  ...ran('implement', 2, documented, fixed),
  scheduled('docs', 2),
];

interface Setup {
  events?: Event[];
  /** The map at the commit the batch started at. */
  atBase?: MapRead;
  /** The map at every later commit, the batch's own. */
  later?: MapRead;
  keptIn?: 'repo' | 'brewery';
  /** The paths git says changed since a commit, by the commit. */
  changed?: Readonly<Record<string, readonly string[]>>;
  /** What every diff answers instead. */
  diff?: GitResult;
}

/** How the latest scheduled attempt of the batch is skipped, and what git was asked. */
const skipOf = async ({
  events = firstRound,
  atBase = mapOf(docs),
  later = atBase,
  keptIn = 'repo',
  changed = { [start]: [described] },
  diff,
}: Setup = {}): Promise<{ skip: DocsSkip | undefined; asked: string[] }> => {
  const asked: string[] = [];
  const git: Git = async (_cwd, args) => {
    asked.push(args.join(' '));
    if (!args.includes('diff')) return { code: 0, stdout: '', stderr: '' };
    if (diff !== undefined) return diff;
    const from = Object.keys(changed).find((sha) => args.some((arg) => arg.startsWith(sha)));
    const paths = changed[from ?? ''] ?? [];
    return { code: 0, stdout: paths.map((path) => `${path}\0`).join(''), stderr: '' };
  };
  const skip = createDocsSkip({
    state: () => fold(events),
    docsStep: ({ stepId }) => stepId === 'docs',
    repository: () => 'acme/api',
    keptIn: () => keptIn,
    mapAt: async (_repo, commit) => (commit === start ? atBase : later),
    git,
    clone: () => join('/work', 'acme.api', 'clone.git'),
  });
  const last = events.findLast((event) => event.type === 'step.scheduled');
  assert.ok(last?.type === 'step.scheduled');
  const found = await skip({ batchId, stepId: last.stepId, attempt: last.attempt });
  return { skip: found, asked };
};

describe('createDocsSkip: how a scheduled docs attempt is skipped', () => {
  it('the docs step is skipped when no changed path is described by a page', async () => {
    const { skip } = await skipOf({ changed: { [start]: [undescribed, 'docs/notes.md'] } });
    assert.equal(skip?.when, 'no doc describes the change');
    const running = await skipOf({ changed: { [start]: [undescribed, described] } });
    assert.equal(running.skip, undefined);
  });

  it('the docs step is skipped when the base has no docs part', async () => {
    const bases: MapRead[] = [mapOf(), mapOf('none'), { kind: 'none' }];
    for (const atBase of bases) {
      const { skip } = await skipOf({ atBase });
      assert.equal(skip?.when, 'no docs part', JSON.stringify(atBase));
      // The survey's proposal takes effect once a person merged it.
      assert.match(skip?.note ?? '', /merge/);
    }
  });

  it('a docs step skipped for a Brewery map with no docs part names the Brewery file', async () => {
    const { skip } = await skipOf({ atBase: mapOf(), keptIn: 'brewery' });
    assert.equal(skip?.when, 'no docs part');
    assert.match(skip?.note ?? '', /test-maps\/acme\/api\.jsonc/);
  });

  it('a docs part only the batch added does not run the docs step', async () => {
    const { skip } = await skipOf({ atBase: mapOf(), later: mapOf(docs) });
    assert.equal(skip?.when, 'no docs part');
  });

  it('a page the batch added to the docs part does not run the docs step', async () => {
    const widened: Docs = { pages: [{ paths: ['README.md'], describes: ['**'] }] };
    const { skip } = await skipOf({
      later: mapOf(widened),
      changed: { [start]: [undescribed] },
    });
    assert.equal(skip?.when, 'no doc describes the change');
  });

  it('a fix round that changed no described path skips the docs step again', async () => {
    const { skip } = await skipOf({
      events: fixRound,
      // The whole change still holds a described path: the docs step documented it already.
      changed: { [start]: [described, undescribed], [documented]: [undescribed] },
    });
    assert.equal(skip?.when, 'no doc describes the change');
  });

  it('a fix round that changed a described path runs the docs step again', async () => {
    const { skip } = await skipOf({
      events: fixRound,
      changed: { [start]: [described], [documented]: [described] },
    });
    assert.equal(skip, undefined);
  });

  it('a docs step that was only skipped before reads the change from where it starts', async () => {
    const events: Event[] = [
      ...firstRound,
      eventBuilders['step.skipped']({
        batchId,
        stepId: 'docs',
        when: 'no doc describes the change',
      }),
      eventBuilders['step.started']({ at, batchId, stepId: 'docs', attempt: 1 }),
      eventBuilders['step.finished']({ at, batchId, stepId: 'docs', attempt: 1, outcome: done }),
      scheduled('implement', 2, { route: { from: 'taste', why: 'findings' } }),
      ...ran('implement', 2, built, fixed),
      scheduled('docs', 2),
    ];
    const still = await skipOf({ events, changed: { [start]: [undescribed] } });
    assert.equal(still.skip?.when, 'no doc describes the change');
    const now = await skipOf({ events, changed: { [start]: [described] } });
    assert.equal(now.skip, undefined);
  });

  it('an attempt a route scheduled to the docs step is not skipped', async () => {
    const route = { from: 'taste', why: 'findings' } as const;
    const before = firstRound.slice(0, -1);
    const sent: Event[] = [...before, scheduled('docs', 1, { route })];
    for (const atBase of [mapOf(docs), mapOf()]) {
      const { skip } = await skipOf({ events: sent, atBase, changed: { [start]: [undescribed] } });
      assert.equal(skip, undefined);
    }
    // A retry in the round the route sent back is of that round.
    const retried: Event[] = [
      ...sent,
      ...ran('docs', 1, built, undefined, { kind: 'failed', retryable: true, reason: 'docsOnly' }),
      scheduled('docs', 2, { retry: true }),
    ];
    const again = await skipOf({ events: retried, changed: { [start]: [undescribed] } });
    assert.equal(again.skip, undefined);
    // The same change with no route is skipped.
    const unsent = await skipOf({ changed: { [start]: [undescribed] } });
    assert.equal(unsent.skip?.when, 'no doc describes the change');
  });

  it('a step that is not the docs step is never skipped for the docs, and git is not read', async () => {
    const events: Event[] = [...ordered, scheduled('implement', 1)];
    const { skip, asked } = await skipOf({ events, atBase: mapOf() });
    assert.equal(skip, undefined);
    assert.deepEqual(asked, []);
  });

  it('a change git cannot list skips no docs step: the read rejects with why', async () => {
    const diff = { code: 128, stdout: '', stderr: 'fatal: bad object\n' };
    await assert.rejects(skipOf({ diff }), /bad object/);
  });
});

describe('the driver and a skipped docs step', () => {
  const t0 = new Date(at);
  const recipes = fakeRecipes({
    pint: fakeRecipe({ steps: ['implement', 'docs', 'review'] }),
  });
  let store: EventStore;
  let log: CommandLog;
  const drivers: Driver[] = [];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    const order = { kind: 'order', batchId: 'b1', order: { issue: 1 } } as const;
    assert.equal(log.issue(order, t0).kind, 'accepted');
    const route = { kind: 'route', batchId: 'b1', recipe: 'pint', reason: 'label' } as const;
    assert.equal(log.issue({ ...route, source: 'label' }, t0).kind, 'accepted');
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  /** The batch brewed until its review started, with `skip` for its docs step. */
  const brew = async (skip: DocsSkip) => {
    const started: string[] = [];
    const runner: BrewerRunner = {
      start: ({ ref }: AttemptStart) => {
        started.push(ref.stepId);
        const ended = Promise.resolve<AttemptEnd>({
          ending: {
            kind: 'succeeded',
            output: { status: 'done', summary: 'Done', assumptions: [] },
          },
        });
        return { ended, stop: () => {} };
      },
      progress: () => undefined,
    };
    const driver = await openDriver({
      store,
      runner,
      recipes,
      clock: () => t0,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      docsSkip: async ({ stepId }) => (stepId === 'docs' ? skip : undefined),
    });
    drivers.push(driver);
    for (let ticks = 0; ticks < 8 && !started.includes('review'); ticks++) await driver.tick();
    const batch = driver.state().batches.get('b1') ?? assert.fail('no batch');
    const events = store.eventsAfter(0).map(({ event }) => event);
    return { started, batch, events };
  };

  it('the driver starts no session for a skipped docs step, records why and goes on', async () => {
    const { started, batch, events } = await brew({ when: 'no doc describes the change' });
    assert.deepEqual(started, ['implement', 'review']);
    assert.deepEqual(
      events.flatMap((event) =>
        event.type === 'step.skipped' ? [[event.stepId, event.when]] : [],
      ),
      [['docs', 'no doc describes the change']],
    );
    const attempts = [...(batch.steps.get('docs')?.attempts.values() ?? [])];
    assert.deepEqual(
      attempts.map((one) => [one.phase, one.phase === 'finished' && one.outcome.kind]),
      [['finished', 'succeeded']],
    );
  });

  it("the status comment's docs line says why it was skipped, with what a person does", async () => {
    const { batch } = await brew({
      when: 'no docs part',
      note: 'add docs to test-maps/acme/api.jsonc',
    });
    const status = renderStatus(batch, ['implement', 'docs', 'review']);
    const line = status.split('\n').find((each) => each.includes('`docs`')) ?? '';
    assert.match(line, /skipped/);
    assert.match(line, /no docs part/);
    assert.match(line, /test-maps\/acme\/api\.jsonc/);
  });
});
