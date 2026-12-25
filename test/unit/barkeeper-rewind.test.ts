// Which commits the Barkeeper's `foedrum rewind` takes: those the batch's attempts started from,
// and the first-parent line from there to their tips. Through runCli with an in-memory event store
// and a fake git over a commit graph: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { firstParentLine } from '../../src/cli/rewind-commits.ts';
import { type CliContext, type CliResult, runCli } from '../../src/cli/run.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { graphGit } from '../helpers/attempt-graph-git.ts';
import { append, BARKEEPER, eventsOf, grantsOf, REASON } from '../helpers/barkeeper.ts';
import { stopRecipes } from '../helpers/barkeeper-stops.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders, proofChosenEvent, recipeChosenBy } from '../helpers/events.ts';

const at = '2026-10-15T12:00:00.000Z';
// Built at run time: a full sha written out would look like a key to the commit secret scan.
const sha = (digit: string): string => digit.repeat(40);

// acme/api: the first attempt ran from START to MIDDLE_TIP through FIRST, the second from there to
// TIP through SECOND. NEWER, OTHER and PROOF each left START another way.
const START = sha('1');
const FIRST = sha('2');
const MIDDLE_TIP = sha('3');
const SECOND = sha('4');
const TIP = sha('5');
const OTHER = sha('6');
const NEWER = sha('7');
const PROOF = sha('8');
const FAILED_START = sha('9');
const LIB_START = sha('a');
const LIB_TIP = sha('b');
const LIB_MIDDLE = sha('c');

// The base moved from START to NEWER. An attempt that rewrote its branch ended at REBASED, on the
// newer base, or at ON_OTHER, on another batch's commit.
const REBASED = sha('d');
const ON_OTHER = sha('e');

/** The commits each repository's clone holds, by its path. */
const clones: Readonly<Record<string, ReturnType<typeof graphGit>['git']>> = {
  '/clones/acme/api': graphGit(
    {
      [START]: { parents: [] },
      [FIRST]: { parents: [START] },
      [MIDDLE_TIP]: { parents: [FIRST] },
      [SECOND]: { parents: [MIDDLE_TIP] },
      [TIP]: { parents: [SECOND] },
      [OTHER]: { parents: [START] },
      [NEWER]: { parents: [START] },
      [PROOF]: { parents: [START] },
      [FAILED_START]: { parents: [NEWER] },
      [REBASED]: { parents: [NEWER] },
      [ON_OTHER]: { parents: [OTHER] },
    },
    { 'refs/remotes/origin/main': NEWER },
  ).git,
  '/clones/acme/lib': graphGit(
    {
      [LIB_START]: { parents: [] },
      [LIB_MIDDLE]: { parents: [LIB_START] },
      [LIB_TIP]: { parents: [LIB_MIDDLE] },
    },
    { 'refs/remotes/origin/main': LIB_START },
  ).git,
};

/** The line as Foedrum reads it, from a git that answers over those commits as git does. */
const lineInClone: NonNullable<CliContext['firstParentLine']> = (repo, from, to) =>
  firstParentLine(repo, from, to, {
    git: (cwd, args, options) =>
      clones[cwd]?.(cwd, args, options) ?? assert.fail(`git ran in ${cwd}`),
    cloneOf: (named) => `/clones/${named}`,
    exists: (path) => path in clones,
    baseOf: () => 'refs/remotes/origin/main',
  });

const worktree = (repo: string, commit: string) => ({
  repo,
  path: `/w/${commit.slice(0, 7)}`,
  branch: 'foedrum/b1',
  commit,
});

/** The events of one attempt that started at `from` and, when it succeeded, ended at `tip`. */
const attemptOf = (
  batchId: string,
  stepId: string,
  attempt: number,
  from: Partial<Extract<Event, { type: 'step.started' }>>,
  tip?: string,
): Event[] => {
  const ref = { batchId, stepId, attempt };
  return [
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
    eventBuilders['step.started']({ ...ref, at, ...from }),
    eventBuilders['step.finished']({
      ...ref,
      at,
      ...(tip === undefined
        ? { outcome: { kind: 'failed', retryable: true, reason: 'the check failed' } }
        : { tip }),
    }),
  ];
};

const batchOf = (batchId: string, issue: number, recipe: string): Event[] => [
  eventBuilders['batch.ordered']({ batchId, order: { issue }, routeBy: at }),
  recipeChosenBy.label({ batchId, recipe, reason: 'label' }),
];

const stuck = (batchId: string, stepId: string): Event =>
  eventBuilders['batch.stuck']({
    batchId,
    reason: { kind: 'attempts_exhausted', stepId, attempts: 2, lastReason: 'tests fail' },
    options: ['retry', 'rewind', 'cancel'],
    at,
  });

/** Batch b1 of issue 100, Stuck after two attempts in acme/api and one that failed. */
const work = (): Event[] => [
  ...batchOf('b1', 100, 'asks'),
  ...attemptOf('b1', 'plan', 1, { worktree: worktree('acme/api', START) }, MIDDLE_TIP),
  ...attemptOf('b1', 'brew', 1, { worktree: worktree('acme/api', MIDDLE_TIP) }, TIP),
  ...attemptOf('b1', 'brew', 2, { worktree: worktree('acme/api', FAILED_START) }),
  stuck('b1', 'brew'),
];

/** `work`, and another batch that ran in the same repository. */
const beside = (): Event[] => [
  ...work(),
  ...batchOf('b2', 101, 'asks'),
  ...attemptOf('b2', 'plan', 1, { worktree: worktree('acme/api', OTHER) }, OTHER),
];

/** A batch whose one attempt in acme/api ran from `from` and left its branch at `tip`. */
const left = (from: string, tip: string): Event[] => [
  ...batchOf('b1', 100, 'asks'),
  ...attemptOf('b1', 'plan', 1, { worktree: worktree('acme/api', from) }, tip),
  stuck('b1', 'plan'),
];

/** A batch that ran in acme/api and in acme/lib. */
const twoRepositories = (): Event[] => [
  ...batchOf('b1', 100, 'asks'),
  ...attemptOf('b1', 'plan', 1, { worktree: worktree('acme/api', START) }, MIDDLE_TIP),
  ...attemptOf('b1', 'brew', 1, { worktree: worktree('acme/lib', LIB_START) }, LIB_TIP),
  stuck('b1', 'brew'),
];

/** A batch whose plan read a checkout of each repository. */
const checkedOut = (): Event[] => [
  ...batchOf('b1', 100, 'asks'),
  ...attemptOf(
    'b1',
    'plan',
    1,
    {
      checkouts: [
        { repo: 'acme/api', path: '/w/api', commit: START },
        { repo: 'acme/lib', path: '/w/lib', commit: LIB_START },
      ],
    },
    undefined,
  ),
  stuck('b1', 'plan'),
];

/** A batch whose crop ran from START and whose proof of a proposal ran from PROOF. */
const proving = (): Event[] => {
  const prove = { batchId: 'b1', stepId: 'prove', attempt: 1 };
  return [
    ...batchOf('b1', 100, 'repitch'),
    ...attemptOf('b1', 'crop', 1, { worktree: worktree('acme/api', START) }, START),
    eventBuilders['step.scheduled']({ ...prove, deadlineAt: at }),
    proofChosenEvent({
      ...prove,
      proposal: 'rule-a',
      source: { batch: '908-1', step: 'taste', attempt: 1 },
    }),
    eventBuilders['step.started']({ ...prove, at, worktree: worktree('acme/api', PROOF) }),
    eventBuilders['step.finished']({ ...prove, at, tip: PROOF }),
    stuck('b1', 'prove'),
  ];
};

const storeOf = (events: readonly Event[]): EventStore => {
  const store = openSqliteEventStore(':memory:');
  append(store, events);
  return store;
};

/** The log of `events` once rewind is handed over. */
const handedOver = (events: readonly Event[]): EventStore =>
  storeOf([...events, ...grantsOf(['rewind'])]);

/** Every commit typed is a full sha, which resolves to itself. */
const resolveRewindCommits: CliContext['resolveRewindCommits'] = async (commits) => ({
  commits: commits.map(([repo, commit]) => [repo, commit]),
});

const barkeeper = (
  store: EventStore,
  step: string,
  commits: readonly string[],
  lineOf: CliContext['firstParentLine'] = lineInClone,
): Promise<CliResult> =>
  runCli(
    ['rewind', '100', step, ...commits, '--reason', REASON],
    storeCliContext(store, stopRecipes, {
      surface: BARKEEPER,
      resolveRewindCommits,
      firstParentLine: lineOf,
    }),
  );

/** The rewind of `commits` is accepted and records them. */
const takes = async (
  events: Event[],
  step: string,
  commits: Record<string, string>,
): Promise<void> => {
  const store = handedOver(events);
  const typed = Object.entries(commits).map(([repo, commit]) => `${repo}=${commit}`);
  const result = await barkeeper(store, step, typed);
  assert.equal(result.exitCode, 0, result.stderr);
  const rewound = eventsOf(store).find((event) => event.type === 'batch.rewound');
  assert.deepEqual(rewound?.type === 'batch.rewound' && rewound.shas, commits);
};

/**
 * The rewind of `commits` is refused in one line and records nothing, while the rewind to the
 * `allowed` commits of the same log is taken.
 */
const takesNot = async (
  events: Event[],
  step: string,
  commits: readonly string[],
  allowed: readonly string[],
  lineOf?: CliContext['firstParentLine'],
): Promise<void> => {
  const store = handedOver(events);
  const count = eventsOf(store).length;
  const result = await barkeeper(store, step, commits, lineOf);
  assert.notEqual(result.exitCode, 0, result.stdout);
  assert.match(result.stderr, /^foedrum rewind: [^\n]+\n$/);
  assert.equal(eventsOf(store).length, count);
  const control = await barkeeper(store, step, allowed, lineOf);
  assert.equal(control.exitCode, 0, control.stderr);
};

describe("the Barkeeper's rewind, with rewind handed over", () => {
  it('takes a commit an attempt of the batch started from', async () => {
    await takes(work(), 'plan', { 'acme/api': START });
  });

  it('takes the start of an attempt that has no tip', async () => {
    await takes(work(), 'plan', { 'acme/api': FAILED_START });
  });

  it('takes a commit of the batch whose repository is typed in another letter case', async () => {
    await takes(work(), 'plan', { 'Acme/API': START });
  });

  it('takes a commit of a later attempt when an earlier one has no tip', async () => {
    const events = [
      ...batchOf('b1', 100, 'asks'),
      ...attemptOf('b1', 'plan', 1, { worktree: worktree('acme/api', FAILED_START) }),
      ...attemptOf('b1', 'plan', 2, { worktree: worktree('acme/api', START) }, MIDDLE_TIP),
      stuck('b1', 'plan'),
    ];
    await takes(events, 'plan', { 'acme/api': FIRST });
  });

  it('takes a commit between an attempt’s start and its tip', async () => {
    await takes(work(), 'plan', { 'acme/api': FIRST });
    await takes(work(), 'plan', { 'acme/api': SECOND });
  });

  it('takes the tip of an attempt', async () => {
    await takes(work(), 'plan', { 'acme/api': TIP });
  });

  it('takes a commit of each repository the batch ran in', async () => {
    await takes(twoRepositories(), 'plan', { 'acme/api': FIRST, 'acme/lib': LIB_MIDDLE });
  });

  it('takes the commit of each checkout an attempt read', async () => {
    await takes(checkedOut(), 'plan', { 'acme/api': START, 'acme/lib': LIB_START });
  });

  it('refuses a commit of another batch and records nothing', async () => {
    await takesNot(beside(), 'plan', [`acme/api=${OTHER}`], [`acme/api=${START}`]);
  });

  it('refuses a commit newer on the base and records nothing', async () => {
    await takesNot(work(), 'plan', [`acme/api=${NEWER}`], [`acme/api=${START}`]);
  });

  it('refuses a newer base commit an attempt that started on the base rebased onto, and takes its own', async () => {
    await takesNot(left(START, REBASED), 'plan', [`acme/api=${NEWER}`], [`acme/api=${REBASED}`]);
  });

  it('refuses a newer base commit a later attempt rebased the batch’s commits onto', async () => {
    await takesNot(
      left(MIDDLE_TIP, REBASED),
      'plan',
      [`acme/api=${NEWER}`],
      [`acme/api=${MIDDLE_TIP}`],
    );
  });

  it('refuses a commit of another batch an attempt rebased onto', async () => {
    await takesNot(
      left(MIDDLE_TIP, ON_OTHER),
      'plan',
      [`acme/api=${OTHER}`],
      [`acme/api=${MIDDLE_TIP}`],
    );
  });

  it('refuses the tip of an attempt that reset its branch to a newer base', async () => {
    await takesNot(left(START, NEWER), 'plan', [`acme/api=${NEWER}`], [`acme/api=${START}`]);
  });

  it('refuses a commit of a proof’s attempt and records nothing', async () => {
    await takesNot(proving(), 'crop', [`acme/api=${PROOF}`], [`acme/api=${START}`]);
  });

  it('refuses a commit of the batch named for another of its repositories', async () => {
    await takesNot(twoRepositories(), 'plan', [`acme/lib=${START}`], [`acme/lib=${LIB_START}`]);
  });

  it('refuses the whole rewind when one repository’s commit is no commit of the batch', async () => {
    await takesNot(
      twoRepositories(),
      'plan',
      [`acme/api=${START}`, `acme/lib=${NEWER}`],
      [`acme/api=${START}`, `acme/lib=${LIB_START}`],
    );
  });

  it('refuses a commit when git cannot tell whether it is on the line, and records nothing', async () => {
    await takesNot(work(), 'plan', [`acme/api=${FIRST}`], [`acme/api=${START}`], async () => ({
      refused: 'acme/api: git could not read the line',
    }));
  });
});

describe("a person's rewind", () => {
  it('still takes any commit, reading no line: regression test', async () => {
    const store = storeOf(work());
    const result = await runCli(
      ['rewind', '100', 'plan', `acme/api=${NEWER}`],
      storeCliContext(store, stopRecipes, { resolveRewindCommits }),
    );
    assert.equal(result.exitCode, 0, result.stderr);
  });
});
