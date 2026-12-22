// The documentation step's skip: the decision from plain data, the reads of the base's docs part and
// of the changed paths through an injected map reader and a fake git over the batch's commits, and
// the driver that ends a skipped attempt with no session.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { MapRead } from '../../src/checks/test-map.ts';
import { baseMergeKey } from '../../src/engine/base-merge.ts';
import type { AttemptEnd, AttemptStart, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { createDocsSkip, type Docs, type DocsSkip, docsSkip } from '../../src/engine/docs-step.ts';
import { type Driver, openDriver } from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import type { Event, ScheduleRoute } from '../../src/schemas/events.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { docsMapOf } from '../helpers/docs-map.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import {
  type Commit,
  type FileChange,
  historyGit,
  historyOf,
  killedOnce,
  stoppedForOutput,
} from '../helpers/history-git.ts';
import { claimOrigin } from '../helpers/pull-request-claim.ts';

const batchId = '12-1';
const at = '2026-12-19T12:00:00.000Z';
const deadlineAt = '2026-12-19T13:00:00.000Z';
// The commits of the batch: where its change starts, then each step's tip.
const start = 'a'.repeat(40);
const built = '1'.repeat(40);
const documented = '2'.repeat(40);
const fixed = '3'.repeat(40);
/** Where the branch of a docs attempt that did not succeed ends. */
const halfway = '4'.repeat(40);
const documentedAgain = '5'.repeat(40);
const fixedAgain = '6'.repeat(40);

const docs: Docs = {
  decisions: 'docs/adr',
  pages: [
    { paths: ['docs/design/checks/*.md'], describes: ['src/checks/**'] },
    { paths: ['README.md'], describes: ['src/cli/**', 'package.json'] },
  ],
};
const described = 'src/checks/survey.ts';
const undescribed = 'src/engine/driver.ts';

/** A design page a docs step wrote, which no page describes. */
const page = 'docs/design/checks/test-map.md';
const atStart = [described, undescribed, page, 'README.md', 'package.json'];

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
  /** What each commit of the batch changed, by the commit. */
  changed?: Readonly<Record<string, readonly FileChange[]>>;
  /** What every git read answers instead. */
  diff?: GitResult;
  /** Commits no attempt of the batch made, such as the base's own. */
  also?: readonly Commit[];
  /** What git answers to the commands the history does not. */
  rest?: (args: readonly string[]) => GitResult;
  /** What stands between the skip and that git. */
  through?: (git: Git) => Git;
}

/** The commits and branches the finished attempts of `events` left, each changing `changed`. */
const historyFrom = (
  events: Event[],
  changed: NonNullable<Setup['changed']>,
  also: readonly Commit[],
) => {
  const startedAt = new Map<string, string>();
  const commits: Commit[] = [];
  const branches: Record<string, string> = {};
  for (const event of events) {
    if (event.type === 'step.started' && event.worktree !== undefined) {
      startedAt.set(`${event.stepId}/${event.attempt}`, event.worktree.commit);
    }
    if (event.type !== 'step.finished' || event.tip === undefined) continue;
    const name = `${event.stepId}/${event.attempt}`;
    const parent = startedAt.get(name) ?? assert.fail(`${name} has a tip and no start`);
    commits.push([event.tip, parent, changed[event.tip] ?? []]);
    branches[`foedrum/${batchId}/${name}`] = event.tip;
  }
  // Each commit after its parent: a merge commit made by no attempt stands between two that were.
  const pending = [...also, ...commits];
  const inOrder: Commit[] = [];
  const known = new Set([start]);
  for (let next = 0; next !== -1; ) {
    next = pending.findIndex(([, parent]) => known.has(parent));
    for (const commit of next === -1 ? [] : pending.splice(next, 1)) {
      known.add(commit[0]);
      inOrder.push(commit);
    }
  }
  return historyOf(start, atStart, [...inOrder, ...pending], branches);
};

/** How the latest scheduled attempt of the batch is skipped, and what git was asked. */
const skipOf = async ({
  events = firstRound,
  atBase = docsMapOf(docs),
  later = atBase,
  keptIn = 'repo',
  changed = { [built]: [described] },
  diff,
  also = [],
  rest,
  through = (git) => git,
}: Setup = {}): Promise<{ skip: DocsSkip | undefined; asked: string[] }> => {
  const asked: string[] = [];
  const failing: Git = async () => diff as GitResult;
  const git =
    diff === undefined ? historyGit(historyFrom(events, changed, also), asked, rest) : failing;
  const skip = createDocsSkip({
    state: () => fold(events),
    docsStep: ({ stepId }) => stepId === 'docs',
    repository: () => 'acme/api',
    keptIn: () => keptIn,
    mapAt: async (_repo, commit) => (commit === start ? atBase : later),
    git: through(git),
    clone: () => join('/work', 'acme.api', 'clone.git'),
  });
  const last = events.findLast((event) => event.type === 'step.scheduled');
  assert.ok(last?.type === 'step.scheduled');
  const found = await skip({ batchId, stepId: last.stepId, attempt: last.attempt });
  return { skip: found, asked };
};

describe('createDocsSkip: how a scheduled docs attempt is skipped', () => {
  it('the docs step is skipped when no changed path is described by a page', async () => {
    const { skip } = await skipOf({ changed: { [built]: [undescribed, 'docs/notes.md'] } });
    assert.equal(skip?.when, 'no doc describes the change');
    const running = await skipOf({ changed: { [built]: [undescribed, described] } });
    assert.equal(running.skip, undefined);
  });

  it('the docs step runs when the change moved a described file away or deleted it', async () => {
    const moves: FileChange[] = [
      ['R', described, 'src/engine/survey.ts'],
      ['D', described],
    ];
    for (const change of moves) {
      const { skip } = await skipOf({ changed: { [built]: [change] } });
      assert.equal(skip, undefined, JSON.stringify(change));
    }
  });

  it('the docs step is skipped when the base has no docs part', async () => {
    const bases: MapRead[] = [docsMapOf(), docsMapOf('none'), { kind: 'none' }];
    for (const atBase of bases) {
      const { skip } = await skipOf({ atBase });
      assert.equal(skip?.when, 'no docs part', JSON.stringify(atBase));
      // The survey's proposal takes effect once a person merged it.
      assert.match(skip?.note ?? '', /merge/);
    }
  });

  it('a docs step skipped for a Brewery map with no docs part names the Brewery file', async () => {
    const { skip } = await skipOf({ atBase: docsMapOf(), keptIn: 'brewery' });
    assert.equal(skip?.when, 'no docs part');
    assert.match(skip?.note ?? '', /test-maps\/acme\/api\.jsonc/);
  });

  it('a docs step skipped for a Brewery map that cannot be read names the Brewery file', async () => {
    const atBase: MapRead = { kind: 'unreadable', reason: 'line 3: a trailing comma' };
    const { skip } = await skipOf({ atBase, keptIn: 'brewery' });
    assert.equal(skip?.when, 'no docs part');
    assert.match(skip?.note ?? '', /test-maps\/acme\/api\.jsonc cannot be read/);
  });

  it('a docs part only the batch added does not run the docs step', async () => {
    const { skip } = await skipOf({ atBase: docsMapOf(), later: docsMapOf(docs) });
    assert.equal(skip?.when, 'no docs part');
  });

  it('a page the batch added to the docs part does not run the docs step', async () => {
    const widened: Docs = { pages: [{ paths: ['README.md'], describes: ['**'] }] };
    const { skip } = await skipOf({
      later: docsMapOf(widened),
      changed: { [built]: [undescribed] },
    });
    assert.equal(skip?.when, 'no doc describes the change');
  });

  it('a fix round that changed no described path skips the docs step again', async () => {
    const { skip } = await skipOf({
      events: fixRound,
      // The whole change still holds a described path: the docs step documented it already.
      changed: { [built]: [described, undescribed], [documented]: [page], [fixed]: [undescribed] },
    });
    assert.equal(skip?.when, 'no doc describes the change');
  });

  it('a fix round that changed a described path runs the docs step again', async () => {
    const { skip } = await skipOf({
      events: fixRound,
      changed: { [built]: [described], [documented]: [page], [fixed]: [described] },
    });
    assert.equal(skip, undefined);
  });

  it('a docs attempt that did not succeed does not move where the next one compares from', async () => {
    const failed: Outcome = { kind: 'failed', retryable: true, reason: 'docsOnly' };
    const afterNone: Event[] = [
      ...firstRound,
      ...ran('docs', 1, built, halfway, failed),
      scheduled('docs', 2, { retry: true }),
    ];
    const first = await skipOf({
      events: afterNone,
      changed: { [built]: [described], [halfway]: [page] },
    });
    assert.equal(first.skip, undefined);
    const afterOne: Event[] = [
      ...fixRound,
      ...ran('docs', 2, fixed, halfway, failed),
      scheduled('docs', 3, { retry: true }),
    ];
    const next = await skipOf({
      events: afterOne,
      changed: { [documented]: [page], [fixed]: [described], [halfway]: [page] },
    });
    assert.equal(next.skip, undefined);
  });

  it('a third round compares from the tip of the latest docs run, not of the first', async () => {
    const thirdRound: Event[] = [
      ...fixRound,
      ...ran('docs', 2, fixed, documentedAgain),
      scheduled('implement', 3, { route: { from: 'taste', why: 'findings' } }),
      ...ran('implement', 3, documentedAgain, fixedAgain),
      scheduled('docs', 3),
    ];
    const { skip } = await skipOf({
      events: thirdRound,
      changed: { [fixed]: [described], [documentedAgain]: [page], [fixedAgain]: [undescribed] },
    });
    assert.equal(skip?.when, 'no doc describes the change');
  });

  it('a docs step skipped after a docs run keeps comparing from that run', async () => {
    const events: Event[] = [
      ...fixRound,
      eventBuilders['step.skipped']({
        batchId,
        stepId: 'docs',
        when: 'no doc describes the change',
      }),
      eventBuilders['step.started']({ at, batchId, stepId: 'docs', attempt: 2 }),
      eventBuilders['step.finished']({ at, batchId, stepId: 'docs', attempt: 2, outcome: done }),
      scheduled('implement', 3, { route: { from: 'taste', why: 'findings' } }),
      ...ran('implement', 3, fixed, fixedAgain),
      scheduled('docs', 3),
    ];
    const { skip } = await skipOf({
      events,
      changed: {
        [built]: [described],
        [documented]: [page],
        [fixed]: [undescribed],
        [fixedAgain]: [undescribed],
      },
    });
    assert.equal(skip?.when, 'no doc describes the change');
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
    const still = await skipOf({
      events,
      changed: { [built]: [undescribed], [fixed]: [undescribed] },
    });
    assert.equal(still.skip?.when, 'no doc describes the change');
    const now = await skipOf({ events, changed: { [built]: [described], [fixed]: [undescribed] } });
    assert.equal(now.skip, undefined);
  });

  it('a docs run before a later recipe choice does not say where the next one compares from', async () => {
    const rounds = (chosen: Event[]): Event[] => [
      ...firstRound,
      ...ran('docs', 1, built, documented),
      ...chosen,
      scheduled('implement', 2),
      ...ran('implement', 2, documented, fixed),
      scheduled('docs', 2),
    ];
    const changed = { [built]: [described], [documented]: [page], [fixed]: [undescribed] };
    const choice = recipeChosenBy.human({ batchId, recipe: 'nip' });
    const rechosen = await skipOf({ events: rounds([choice]), changed });
    assert.equal(rechosen.skip, undefined);
    // Within one run, the earlier docs run has documented the described path.
    const sameRun = await skipOf({ events: rounds([]), changed });
    assert.equal(sameRun.skip?.when, 'no doc describes the change');
  });

  it("a first docs run reads the change from the base merged into its line, not the base's own files", async () => {
    const mainTip = '7'.repeat(40);
    const merged = '8'.repeat(40);
    const attempt = { batchId, stepId: 'implement', attempt: 2 };
    const before: Event[] = [
      ...firstRound.slice(0, -1),
      scheduled('implement', 2, { route: { from: 'taste', why: 'findings' } }),
    ];
    const after: Event[] = [...ran('implement', 2, built, merged), scheduled('docs', 1)];
    const merge = eventBuilders['effect.applied']({
      key: effectKey.encode(baseMergeKey(attempt)),
      result: { base: mainTip, merged },
    });
    const head = `refs/heads/foedrum/${batchId}/implement/2`;
    // The merge commit is on the line to the head of the task tree, and to no other revision.
    const rest = (args: readonly string[]): GitResult => {
      const [commit, of] = args.slice(args.indexOf('--is-ancestor') + 1);
      return { code: commit === merged && of === head ? 0 : 1, stdout: '', stderr: '' };
    };
    // The base removed a described file, and the merge commit brought that into the line.
    const setup = {
      also: [[mainTip, start, [['D', described]]]] satisfies Commit[],
      changed: { [built]: [undescribed], [merged]: [['D', described]] } satisfies Setup['changed'],
      rest,
    };
    const counted = await skipOf({ ...setup, events: [...before, merge, ...after] });
    assert.equal(counted.skip?.when, 'no doc describes the change');
    // With no merge recorded, the same removal is the batch's own change.
    const own = await skipOf({ ...setup, events: [...before, ...after] });
    assert.equal(own.skip, undefined);
  });

  /**
   * The second docs round of a batch whose fix round started on a merge of main that had removed a
   * described file, the fix round then changing `after`.
   */
  const mergedRound = (after: FileChange): Setup => {
    const mainTip = '7'.repeat(40);
    const merged = '8'.repeat(40);
    const removed: FileChange[] = [['D', 'package.json']];
    const merge = eventBuilders['effect.applied']({
      key: effectKey.encode(baseMergeKey({ batchId, stepId: 'implement', attempt: 2 })),
      result: { base: mainTip, merged },
    });
    const parents: Record<string, readonly string[]> = {
      [fixed]: [merged],
      [merged]: [documented, mainTip],
      [documented]: [built],
      [built]: [start],
      [mainTip]: [start],
    };
    const reaches = (of: string, commit: string): boolean =>
      of === commit || (parents[of] ?? []).some((parent) => reaches(parent, commit));
    const head = `refs/heads/foedrum/${batchId}/implement/2`;
    return {
      events: [
        ...firstRound,
        ...ran('docs', 1, built, documented),
        scheduled('implement', 2, { route: { from: 'taste', why: 'findings' } }),
        merge,
        ...ran('implement', 2, merged, fixed),
        scheduled('docs', 2),
      ],
      also: [
        [mainTip, start, removed],
        [merged, documented, removed],
      ],
      changed: { [built]: [described], [documented]: [page], [fixed]: [after] },
      rest: (args) => {
        const [commit = '', of = ''] = args.slice(args.indexOf('--is-ancestor') + 1);
        const code = reaches(of === head ? fixed : of, commit) ? 0 : 1;
        return { code, stdout: '', stderr: '' };
      },
    };
  };

  it("does not count files a merge of main brought in as the batch's change in a later docs round", async () => {
    const { skip } = await skipOf(mergedRound(undescribed));
    assert.equal(skip?.when, 'no doc describes the change');
  });

  it('runs the docs step in a later round when the batch changed a described file after the merge of main', async () => {
    const { skip } = await skipOf(mergedRound(described));
    assert.equal(skip, undefined);
  });

  it('says why the docs step is skipped when the map cannot be read or the batch claimed a pull request', async () => {
    const unreadable = await skipOf({
      atBase: { kind: 'unreadable', reason: 'line 3: a trailing comma' },
    });
    const claimed = await skipOf({
      events: [
        eventBuilders['batch.ordered']({
          batchId,
          order: { issue: 12 },
          routeBy: deadlineAt,
          claimedPullRequest: claimOrigin(),
        }),
        ...firstRound.slice(1),
      ],
    });
    const notes = [unreadable.skip?.note ?? '', claimed.skip?.note ?? ''] as const;
    assert.match(notes[0], /read/i);
    assert.match(notes[1], /claimed|pull request/i);
    // Neither map was found to name none, so no survey's proposal or edit is the answer.
    for (const note of notes) assert.doesNotMatch(note, /names none|survey|add or change/);
  });

  it('a step skipped again without a note, or scheduled to run, keeps no note of its old skip', () => {
    const note = 'no docs part, add one to the map';
    const noted: Event[] = [
      ...firstRound,
      eventBuilders['step.skipped']({ batchId, stepId: 'docs', when: 'no docs part', note }),
    ];
    const batchOf = (events: Event[]) =>
      fold(events).batches.get(batchId) ?? assert.fail('no batch');
    assert.equal(batchOf(noted).skipNotes?.get('docs'), note);

    const rescheduled = batchOf([
      ...noted,
      eventBuilders['step.started']({ at, batchId, stepId: 'docs', attempt: 1 }),
      eventBuilders['step.finished']({ at, batchId, stepId: 'docs', attempt: 1, outcome: done }),
      scheduled('docs', 2),
    ]);
    assert.equal(rescheduled.skipped, undefined);
    assert.equal(rescheduled.skipNotes, undefined);

    const again = batchOf([
      ...noted,
      eventBuilders['step.skipped']({ batchId, stepId: 'docs', when: 'recipe.testFirst' }),
    ]);
    assert.equal(again.skipNotes, undefined);
    const status = renderStatus(again, ['implement', 'docs']);
    const line = status.split('\n').find((each) => each.includes('`docs`')) ?? '';
    assert.match(line, /skipped/);
    assert.doesNotMatch(line, /add one to the map/);
  });

  it('an attempt a route scheduled to the docs step is not skipped', async () => {
    const route = { from: 'taste', why: 'findings' } as const;
    const before = firstRound.slice(0, -1);
    const sent: Event[] = [...before, scheduled('docs', 1, { route })];
    for (const atBase of [docsMapOf(docs), docsMapOf()]) {
      const { skip } = await skipOf({ events: sent, atBase, changed: { [built]: [undescribed] } });
      assert.equal(skip, undefined);
    }
    // A retry in the round the route sent back is of that round.
    const retried: Event[] = [
      ...sent,
      ...ran('docs', 1, built, undefined, { kind: 'failed', retryable: true, reason: 'docsOnly' }),
      scheduled('docs', 2, { retry: true }),
    ];
    const again = await skipOf({ events: retried, changed: { [built]: [undescribed] } });
    assert.equal(again.skip, undefined);
    // The same change with no route is skipped.
    const unsent = await skipOf({ changed: { [built]: [undescribed] } });
    assert.equal(unsent.skip?.when, 'no doc describes the change');
  });

  it('a step that is not the docs step is never skipped for the docs, and git is not read', async () => {
    const events: Event[] = [...ordered, scheduled('implement', 1)];
    const { skip, asked } = await skipOf({ events, atBase: docsMapOf() });
    assert.equal(skip, undefined);
    assert.deepEqual(asked, []);
  });

  it('the skip asks git again for the changed files when the deadline killed the listing', async () => {
    const changed = { [built]: [undescribed] };
    const { skip } = await skipOf({ changed, through: killedOnce });
    assert.equal(skip?.when, 'no doc describes the change');
  });

  it('the skip gives git 30 seconds to list the changed files', async () => {
    const limits: (number | undefined)[] = [];
    const through =
      (git: Git): Git =>
      async (cwd, args, options) => {
        limits.push(options?.timeoutMs);
        return git(cwd, args, options);
      };
    await skipOf({ through });
    assert.deepEqual(limits, [30_000]);
  });

  it('a change git cannot list skips no docs step: the read rejects with why', async () => {
    const diff = { code: 128, stdout: '', stderr: 'fatal: bad object\n' };
    await assert.rejects(skipOf({ diff }), /bad object/);
  });

  it("gives git's exit code as the reason when a failed listing has an empty stderr", async () => {
    const diff = { code: 128, stdout: '', stderr: '' };
    await assert.rejects(skipOf({ diff }), /git exited with 128/);
  });

  it('a listing git was stopped on part way skips no docs step: the read rejects with why', async () => {
    // What git had listed by then is described by no page, so reading it as the whole would skip.
    const changed = { [built]: [undescribed] };
    await assert.rejects(
      skipOf({ changed, through: stoppedForOutput }),
      /cannot be read: git printed too much output/,
    );
  });
});

describe('the driver and a skipped docs step', () => {
  const t0 = new Date(at);
  const recipes = fakeRecipes({
    pint: fakeRecipe({ steps: ['implement', 'docs', 'review'] }),
    grouped: fakeRecipe({
      steps: ['implement', 'closing'],
      groups: { closing: ['docs', 'review'] },
    }),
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

  it('a docs step skipped with no note of its own records why as its note', async () => {
    const { events } = await brew({ when: 'no doc describes the change' });
    assert.deepEqual(
      events.flatMap((event) => (event.type === 'step.skipped' ? [event.note] : [])),
      ['no doc describes the change'],
    );
  });

  it("starts the step beside a skipped docs step before the next batch's steps", async () => {
    for (const [batchId, issue] of [
      ['b2', 2],
      ['b3', 3],
    ] as const) {
      const order = { kind: 'order', batchId, order: { issue } } as const;
      assert.equal(log.issue(order, t0).kind, 'accepted');
      const route = { kind: 'route', batchId, recipe: 'grouped', reason: 'label' } as const;
      assert.equal(log.issue({ ...route, source: 'label' }, t0).kind, 'accepted');
    }
    const started: string[] = [];
    const runner: BrewerRunner = {
      start: ({ ref }: AttemptStart) => {
        started.push(`${ref.batchId} ${ref.stepId}`);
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
      docsSkip: async ({ batchId, stepId }) =>
        batchId === 'b2' && stepId === 'docs' ? { when: 'no docs part' } : undefined,
    });
    drivers.push(driver);
    await driver.tick();
    // b1 is the block's own batch, with no group.
    assert.deepEqual(
      started.filter((each) => !each.startsWith('b1 ') && !each.endsWith(' implement')),
      ['b2 review', 'b3 docs', 'b3 review'],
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
