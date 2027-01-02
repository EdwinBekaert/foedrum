import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatReplay } from '../../src/cli/replay.ts';
import { fold } from '../../src/engine/fold.ts';
import {
  Event,
  GravityReading,
  MAX_HEAD_CHECK_URL_LENGTH,
  MAX_HEAD_CHECKS,
  MutantRecord,
  PullRequestUrl,
  pullRequestOf,
  ScheduleRoute,
  SessionRef,
  StuckReason,
  Surface,
  WaitCondition,
} from '../../src/schemas/events.ts';
import { MAX_CONFLICTS } from '../../src/schemas/store.ts';
import {
  attemptReadEvent,
  attemptSessionEvent,
  awaitedReadEvent,
  barkeeperComparedEvent,
  barkeeperDecidedEvent,
  barkeeperNotedEvent,
  barkeeperPickedEvent,
  eventBuilders,
  handStepAddedEvent,
  handStepDoneEvent,
  helperRanEvent,
  mergeAfterClearedEvent,
  mergeAfterSetEvent,
  problemDecidedEvent,
  proofApprovedEvent,
  proofChosenEvent,
  recipeChosenBy,
  reviewMissedEvent,
  type Unbuilt,
} from '../helpers/events.ts';
import { notCovered } from '../helpers/not-covered.ts';
import { subOrderDropped } from '../helpers/sub-order-dropped.ts';
import { subOrderMerged } from '../helpers/sub-order-merged.ts';
import { windDownEnded, windDownStarted } from '../helpers/wind-down.ts';

const sha = 'a'.repeat(40);
const pullRequest = 'https://github.com/acme/lib-core/pull/7';
const question = {
  q: 'Keep the v1 endpoint?',
  options: ['keep', 'remove'],
  recommended: 'keep',
  whyBlocking: 'Removing it breaks the mobile app',
};
const session = {
  id: '3f2c9a1e-0b7d-4c55-9e1a-2d8f6b4c0a11',
  agent: 'claude_sub',
  worktree: 'work/acme/batches/b1/lib-core',
};

const without = (value: object, key: string): unknown =>
  Object.fromEntries(Object.entries(value).filter(([name]) => name !== key));

// What a brewer attempt read: its brewer file, an input of its own, the order's comments by id and
// the rules it was given, each as a digest. Spread into `valid` so that the record
// type-checks before and after the union holds the event.
const digest = (letter: string): string => letter.repeat(64);
const attemptRead = attemptReadEvent({
  batchId: 'b1',
  stepId: 'brew',
  attempt: 1,
  at: '2026-11-19T09:00:31.000Z',
  brewer: digest('1'),
  inputs: [
    { name: 'order', digest: digest('2') },
    { name: 'focus', digest: digest('3') },
  ],
  comments: [
    { repo: 'acme/lib-core', issue: 12, id: 501, digest: digest('4') },
    { repo: 'acme/web', issue: 7, id: 502, digest: digest('5') },
  ],
  rules: [{ id: 'waits', digest: digest('6') }],
});
const attemptReadValid = { 'attempt.read': attemptRead };
// The id a session got after its start, spread into `valid` as the digests are.
const attemptSessionValid = { 'attempt.session': attemptSessionEvent() };

// The proposal a prove attempt proves, and the attempt of an earlier batch it runs again,
// spread into `valid` as the digests are.
const proofChosen = proofChosenEvent({
  batchId: 'b1',
  stepId: 'prove',
  attempt: 2,
  proposal: 'name-the-stub',
  source: { batch: '908-1', step: 'gauge', attempt: 3 },
});
const proofChosenValid = { 'proof.chosen': proofChosen };

// A person's continue approved the source issue of a prove attempt as it was up to `upTo`,
// spread into `valid` in the same way.
const proofApproved = proofApprovedEvent({
  batchId: 'b1',
  stepId: 'prove',
  attempt: 2,
  upTo: '2026-11-10T11:00:00Z',
  by: 'octocat',
  via: 'terminal',
});
const proofApprovedValid = { 'proof.approved': proofApproved };

// A decision of the Barkeeper at a question, with its suggestion, spread into `valid` in the same
// way.
const decidedValid = {
  'barkeeper.decided': barkeeperDecidedEvent({
    kind: 'questions',
    command: 'answer',
    asked: { questions: [question.q] },
    suggested: { answers: ['keep'] },
    answer: ['remove'],
    reason: 'the mobile app no longer calls it',
  }),
};

// The Barkeeper's pick at a stop and its comparison with the engineer's command, spread in the same
// way.
const pickValid = {
  'barkeeper.picked': barkeeperPickedEvent({
    kind: 'questions',
    command: 'answer',
    answer: ['remove'],
    reason: 'the mobile app no longer calls it',
  }),
  'barkeeper.compared': barkeeperComparedEvent({
    kind: 'questions',
    order: { issue: 7, repo: 'acme/web' },
    picked: { command: 'answer', answer: ['remove'], reason: 'the mobile app no longer calls it' },
    command: 'cancel',
  }),
};

// A note of the Barkeeper, spread in the same way.
const notedValid = {
  'barkeeper.noted': barkeeperNotedEvent({ text: 'ask about the v1 endpoint' }),
};

// A hand step, its end and a helper's run, spread in the same way.
const dutyValid = {
  'hand_step.added': handStepAddedEvent({ number: 2, issue: { issue: 7, repo: 'acme/web' } }),
  'hand_step.done': handStepDoneEvent({ number: 2 }),
  'helper.ran': helperRanEvent(),
};

// A problem's outcome and a missed review, spread in the same way.
const reviewPointValid: {
  'pull_request.problem_decided': Event;
  'pull_request.missed': Event;
} = {
  'pull_request.problem_decided': problemDecidedEvent({
    batchId: 'app-7',
    number: 2,
    outcome: 'fix',
    always: true,
  }),
  'pull_request.missed': reviewMissedEvent({ batchId: 'app-7' }),
};

// The events of a wait for another pull request, spread in the same way.
const waitEvents: {
  'pull_request.merge_after_set': Event;
  'pull_request.merge_after_cleared': Event;
  'pull_request.awaited_read': Event;
} = {
  'pull_request.merge_after_set': mergeAfterSetEvent({ batchId: 'app-7', via: 'barkeeper' }),
  'pull_request.merge_after_cleared': mergeAfterClearedEvent({ batchId: 'app-7' }),
  'pull_request.awaited_read': awaitedReadEvent({ batchId: 'app-7', state: 'closed' }),
};

// Typed as a record so that adding or removing an event type fails the typecheck until this list follows;
// the events of the secret scan of a claimed issue are written out by its own tests
// (test/unit/order-secret-events.test.ts).
const valid: Record<Exclude<Event['type'], Unbuilt>, Event> = {
  ...attemptReadValid,
  ...attemptSessionValid,
  ...proofChosenValid,
  ...proofApprovedValid,
  ...decidedValid,
  ...pickValid,
  ...notedValid,
  ...dutyValid,
  ...reviewPointValid,
  'batch.ordered': eventBuilders['batch.ordered']({
    batchId: 'b2',
    order: { issue: 101 },
    routeBy: '2026-12-31T00:00:00.000Z',
    parentBatchId: 'b1',
  }),
  'batch.recipe_chosen': recipeChosenBy.label({
    batchId: 'b1',
    recipe: 'pint',
    reason: 'label size:pint',
    source: 'label',
  }),
  'step.scheduled': eventBuilders['step.scheduled']({
    batchId: 'b1',
    stepId: 'brew',
    attempt: 1,
    deadlineAt: '2026-10-15T12:00:00Z',
  }),
  'step.skipped': eventBuilders['step.skipped']({
    batchId: 'b1',
    stepId: 'gauge',
    when: 'recipe.testFirst',
  }),
  'step.started': eventBuilders['step.started']({
    batchId: 'b1',
    stepId: 'brew',
    attempt: 1,
    at: '2026-11-19T09:00:30.000Z',
    session,
  }),
  'step.finished': eventBuilders['step.finished']({
    batchId: 'b1',
    stepId: 'brew',
    attempt: 1,
    at: '2026-11-19T09:05:00.000Z',
    outcome: { kind: 'succeeded', output: null },
    usage: { inputTokens: 1200, outputTokens: 300, cacheReadTokens: 9000, cacheWriteTokens: 400 },
  }),
  'input.received': eventBuilders['input.received']({
    batchId: 'b1',
    stepId: 'brew',
    by: 'octocat',
    via: 'comment',
    answers: [{ q: 'Keep the v1 endpoint?', answer: 'keep' }],
  }),
  'batch.stuck': eventBuilders['batch.stuck']({
    batchId: 'b1',
    reason: { kind: 'needs_input', stepId: 'brew', questions: [question] },
    options: ['answer', 'skip', 'cancel'],
    remindAt: '2026-10-17T10:00:00Z',
    at: '2026-10-16T10:00:00.000Z',
  }),
  'batch.resumed': eventBuilders['batch.resumed']({
    batchId: 'b1',
    by: 'octocat',
    via: 'plugin',
    action: 'answer',
  }),
  'order.decomposed': eventBuilders['order.decomposed']({
    batchId: 'b1',
    subOrders: [
      { issue: 101, repo: 'acme/lib-core' },
      { issue: 103, repo: 'acme/api' },
    ],
    dependencies: [{ subOrder: 103, blockedBy: 101, kind: 'release' }],
  }),
  'batch.waiting': eventBuilders['batch.waiting']({
    batchId: 'b3',
    on: { kind: 'release', repo: 'acme/lib-core', package: 'lib-core', minVersion: '2.4.0' },
    remindAt: '2026-10-17T12:00:00Z',
  }),
  'bottle.opened': eventBuilders['bottle.opened']({
    bottleId: 'A',
    repo: 'acme/lib-core',
    subOrders: [101, 102],
    pullRequest,
  }),
  'release.observed': eventBuilders['release.observed']({
    repo: 'acme/lib-core',
    package: 'lib-core',
    version: '2.4.0',
  }),
  'system.mapped': eventBuilders['system.mapped']({
    repo: 'acme/web',
    commit: 'a'.repeat(40),
    entry: {
      publishes: [{ name: 'web', ecosystem: 'npm' }],
      dependsOn: [
        {
          name: '@acme/lib-core',
          ecosystem: 'npm',
          via: { kind: 'git', url: 'git+https://github.com/acme/lib-core.git', ref: 'v2.4.0' },
        },
      ],
      modules: ['web'],
      unreadable: [{ path: 'tools/package.json', reason: 'it is not a JSON object' }],
    },
  }),
  'batch.rewound': eventBuilders['batch.rewound']({
    batchId: 'b1',
    toStepId: 'gauge',
    by: 'octocat',
    via: 'plugin',
    shas: { 'acme/lib-core': sha },
  }),
  'batch.on_tap': eventBuilders['batch.on_tap']({ batchId: 'b1', pullRequests: [pullRequest] }),
  'batch.approved': eventBuilders['batch.approved']({
    batchId: 'b1',
    stepId: 'plan',
    attempt: 2,
    plan: '0123456789abcdef',
    by: 'octocat',
    via: 'plugin',
    at: '2026-10-15T12:00:00.000Z',
  }),
  'batch.cancelled': eventBuilders['batch.cancelled']({
    batchId: 'b1',
    by: 'octocat',
    via: 'comment',
    at: '2026-10-16T10:00:00.000Z',
  }),
  'order.approved': eventBuilders['order.approved']({
    batchId: 'b1',
    upTo: '2026-11-10T11:00:00Z',
    by: 'octocat',
    via: 'terminal',
  }),
  'push.allowed': eventBuilders['push.allowed']({
    batchId: 'b1',
    stepId: 'open-pull-request',
    commit: 'c'.repeat(40),
    why: 'a fake token built in a test fixture',
    by: 'octocat',
    via: 'terminal',
  }),
  'batch.failing': eventBuilders['batch.failing']({
    batchId: 'b1',
    pass: 'supervisor',
    summary: 'The recipe could not be read',
    since: '2026-10-15T12:00:00.000Z',
  }),
  'batch.recovered': eventBuilders['batch.recovered']({ batchId: 'b1' }),
  'batch.taken_over': eventBuilders['batch.taken_over']({
    batchId: 'b1',
    by: 'octocat',
    via: 'terminal',
    from: 'cellar',
    to: 'session-7',
    until: '2026-10-15T12:05:00.000Z',
  }),
  'pull_request.ended': eventBuilders['pull_request.ended']({
    batchId: 'app-7',
    pullRequest,
    state: 'merged',
  }),
  'pull_request.base_checked': eventBuilders['pull_request.base_checked']({
    batchId: 'app-7',
    pullRequest,
    branch: 'main',
    tip: 'c'.repeat(40),
    conflicts: ['src/app.ts'],
  }),
  'pull_request.base_check_slot': eventBuilders['pull_request.base_check_slot']({
    batchId: 'app-7',
    pullRequest,
    phase: 'waits',
    deadlineAt: '2026-10-26T09:55:00.000Z',
  }),
  'pull_request.pair_checked': eventBuilders['pull_request.pair_checked']({
    batchId: 'app-7',
    pullRequest,
    head: sha,
    other: 'https://github.com/acme/lib-core/pull/8',
    otherHead: 'b'.repeat(40),
    conflicts: ['src/app.ts'],
  }),
  'pull_request.checks_pending': eventBuilders['pull_request.checks_pending']({
    batchId: 'app-7',
    pullRequest,
    head: sha,
    since: '2026-10-26T09:00:00.000Z',
  }),
  'pull_request.checks_finished': eventBuilders['pull_request.checks_finished']({
    batchId: 'app-7',
    pullRequest,
    head: sha,
    checks: [
      {
        name: 'check (ubuntu-latest)',
        kind: 'check_run',
        conclusion: 'failure',
        url: 'https://github.com/acme/lib-core/actions/runs/1/job/2',
      },
      { name: 'ci/coverage', kind: 'status', conclusion: 'success' },
    ],
    more: 3,
  }),
  'pull_request.reviews_read': eventBuilders['pull_request.reviews_read']({
    batchId: 'app-7',
    pullRequest,
    reviews: [
      {
        id: 80,
        by: 'octocat',
        commit: sha,
        body: 'Please name the flag.',
        comments: [{ id: 501, path: 'src/cli.ts', line: 12, body: 'Call it --json.' }],
      },
    ],
  }),
  'pull_request.checks_rerun': eventBuilders['pull_request.checks_rerun']({
    batchId: 'app-7',
    pullRequest,
    head: sha,
  }),
  'pull_request.verdict_given': eventBuilders['pull_request.verdict_given']({
    batchId: 'app-7',
    pullRequest,
    head: sha,
    leftOut: 'three design pages, wording only',
  }),
  'pull_request.review_asked': eventBuilders['pull_request.review_asked']({
    batchId: 'app-7',
    pullRequest,
    head: sha,
    files: ['src/cli.ts'],
  }),
  'pull_request.review_started': eventBuilders['pull_request.review_started']({ batchId: 'app-7' }),
  'pull_request.review_ended': eventBuilders['pull_request.review_ended']({
    batchId: 'app-7',
    end: {
      kind: 'done',
      changed: ['src/cli.ts'],
      more: 2,
      read: [],
      items: [{ item: 'a --json flag', found: 'built' }],
      files: [{ path: 'src/cli.ts', read: true, notShown: true }],
      runs: [{ command: 'npm test', result: 'passed', notShown: true }],
      problems: [{ number: 1, path: 'src/cli.ts', line: 12, what: 'no flag', evidence: 'x' }],
      notDone: [{ what: 'the suite', why: 'it needs the network' }],
      rules: [{ rule: 'a flag', main: 'node a', branch: 'node b', mainNotShown: true }],
    },
  }),
  'effect.applied': eventBuilders['effect.applied']({
    key: '["b1","brew",1,"pull_request"]',
    result: { number: 7 },
  }),
  'order.paused': eventBuilders['order.paused']({
    order: { issue: 12 },
    by: 'ada',
    via: 'terminal',
    why: 'end of the day',
    stopAt: '2026-12-31T16:30:00.000Z',
    zone: 'Europe/Brussels',
  }),
  'order.continued': eventBuilders['order.continued']({ by: 'ada', via: 'plugin' }),
  'sub_order.merged': subOrderMerged(144, 'https://github.com/acme/web/pull/1489', '136-1'),
  'sub_order.dropped': subOrderDropped(148, 'measured again first', '136-1'),
  'wind_down.started': windDownStarted(),
  'wind_down.ended': windDownEnded(),
  'order.ended': eventBuilders['order.ended']({ order: { issue: 7, repo: 'acme/web' } }),
  'order.ranked': eventBuilders['order.ranked']({
    order: { issue: 7, repo: 'acme/web' },
    place: { kind: 'position', position: 2, arrival: '2026-12-30T09:00:00.000Z', tie: 0.5 },
    by: 'ada',
    via: 'terminal',
    why: 'the release needs it',
  }),
  'step.rescheduled': eventBuilders['step.rescheduled']({
    batchId: 'b1',
    stepId: 'plan',
    attempt: 2,
    deadlineAt: '2026-12-31T17:30:00.000Z',
  }),
  'right.granted': eventBuilders['right.granted']({ kind: 'plan' }),
  'right.revoked': eventBuilders['right.revoked']({ kind: 'plan' }),
  'command.refused': eventBuilders['command.refused']({ batchId: 'b1' }),
  ...waitEvents,
};

const accepts = (
  schema: { safeParse: (value: unknown) => { success: boolean; data?: unknown; error?: unknown } },
  value: unknown,
): void => {
  const result = schema.safeParse(value);
  assert.ok(result.success, `rejected: ${String(result.error)}`);
  assert.deepEqual(result.data, value);
};
const rejects = (
  schema: { safeParse: (value: unknown) => { success: boolean } },
  value: unknown,
) => {
  assert.equal(schema.safeParse(value).success, false);
};
/** The schema refuses the value with one issue, at `path`: a near miss refused for another reason fails. */
const rejectsAt = (
  schema: {
    safeParse: (value: unknown) => {
      error?: { issues: readonly { path: readonly PropertyKey[] }[] };
    };
  },
  value: unknown,
  path: (string | number)[],
) => {
  const { error } = schema.safeParse(value);
  assert.ok(error, 'the schema accepted the value');
  assert.deepEqual(
    error.issues.map((issue) => issue.path),
    [path],
  );
};

// Each use sets its own dependencies.
const threeSubOrders = eventBuilders['order.decomposed']({
  batchId: 'b1',
  subOrders: [
    { issue: 101, repo: 'acme/lib-core' },
    { issue: 102, repo: 'acme/lib-core' },
    { issue: 103, repo: 'acme/api' },
  ],
});

describe('Event', () => {
  for (const [type, event] of Object.entries(valid)) {
    it(`accepts ${type}`, () => accepts(Event, event));
  }

  it("holds a release's page to https without credentials and its notes to 4000 characters (ADR 0291): regression test", () => {
    const release = eventBuilders['release.observed']({
      repo: 'acme/lib',
      package: 'lib',
      version: 'v1.4.0',
      url: 'https://github.com/acme/lib/releases/tag/v1.4.0',
      notes: 'n'.repeat(4000),
    });
    accepts(Event, release);
    rejects(Event, { ...release, notes: 'n'.repeat(4001) });
    rejects(Event, { ...release, url: 'http://github.com/acme/lib/releases/tag/v1.4.0' });
    rejects(Event, { ...release, url: 'https://u:p@github.com/acme/lib/releases/tag/v1.4.0' });
  });

  describe('attempt.read records the digests of what a brewer attempt read (ADR 1192a)', () => {
    it('holds the attempt, when it was recorded and each list as required, empty or not', () => {
      const bare = attemptReadEvent({ inputs: [], comments: [], rules: [] });
      accepts(Event, bare);
      for (const key of ['batchId', 'stepId', 'attempt', 'at', 'brewer', 'inputs', 'comments']) {
        rejects(Event, without(bare, key));
      }
      rejects(Event, without(bare, 'rules'));
    });

    it('holds every digest to 64 lowercase hex characters', () => {
      accepts(Event, attemptRead);
      const bad = ['not-a-digest', digest('A'), digest('1').slice(1), `${digest('1')}0`, ''];
      for (const wrong of bad) {
        rejects(Event, { ...attemptRead, brewer: wrong });
        rejects(Event, { ...attemptRead, inputs: [{ name: 'order', digest: wrong }] });
        rejects(Event, {
          ...attemptRead,
          comments: [{ repo: 'acme/web', issue: 7, id: 502, digest: wrong }],
        });
        rejects(Event, { ...attemptRead, rules: [{ id: 'waits', digest: wrong }] });
      }
    });

    it('names each digest by what it is of, and takes no text and no other field', () => {
      accepts(Event, attemptRead);
      rejects(Event, { ...attemptRead, extra: true });
      rejects(Event, { ...attemptRead, inputs: [{ digest: digest('2') }] });
      rejects(Event, {
        ...attemptRead,
        inputs: [{ name: 'order', digest: digest('2'), text: 'Add a --json flag.' }],
      });
      rejects(Event, {
        ...attemptRead,
        comments: [{ repo: 'acme/web', issue: 7, digest: digest('5') }],
      });
      rejects(Event, {
        ...attemptRead,
        comments: [{ repo: 'acme/web', issue: 0, id: 502, digest: digest('5') }],
      });
      rejects(Event, { ...attemptRead, rules: [{ digest: digest('6') }] });
    });
  });

  describe('attempt.session records the id an agent that picks its own gave after the start', () => {
    it('holds the attempt, when it was recorded and the id as required, and no other field', () => {
      const given = attemptSessionEvent();
      accepts(Event, given);
      for (const key of ['batchId', 'stepId', 'attempt', 'at', 'sessionId']) {
        rejectsAt(Event, without(given, key), [key]);
      }
      rejectsAt(Event, { ...given, sessionId: '' }, ['sessionId']);
      rejects(Event, { ...given, extra: true });
    });
  });

  // A session id names a folder and stands on the command line that resumes its session.
  describe('a session id is one path segment', () => {
    const uuid = '0F8E2C1A-7B3D-4E5F-9A6B-1C2D3E4F5A6B';
    const started = (ids: Record<string, string>) =>
      eventBuilders['step.started']({ session: { ...session, ...ids } });
    const recorded = (sessionId: string) => attemptSessionEvent({ sessionId });

    const places: [string, (id: string) => unknown, string[]][] = [
      ['the id of step.started', (id) => started({ id }), ['session', 'id']],
      ['the resumes of step.started', (resumes) => started({ resumes }), ['session', 'resumes']],
      ['the sessionId of attempt.session', recorded, ['sessionId']],
    ];
    for (const [where, event, path] of places) {
      it(`refuses ../x as ${where}, and takes a UUID of claude's in either case`, () => {
        accepts(Event, event(uuid));
        accepts(Event, event(uuid.toLowerCase()));
        rejectsAt(Event, event('../x'), path);
      });
    }

    // One schema checks all three, so each way out of the segment is shown on one of them.
    const unsafe: [string, string][] = [
      ['the folder itself', '.'],
      ['the folder above', '..'],
      ['a path with a slash', 'a/b'],
      ['a path with a backslash', 'a\\b'],
      ['an option of the command line', '--dangerously-skip-permissions'],
      ['two words of the command line', 'a b'],
      ['an id with a shell operator', 'a&b'],
      ['an id with a line feed', 'a\nb'],
      ['an id whose trailing dot Windows drops', 'other-7.'],
      ['a name longer than a file system holds', 'a'.repeat(256)],
    ];
    for (const [what, id] of unsafe) {
      it(`refuses as a session id ${what}`, () => {
        accepts(Event, recorded(uuid));
        rejectsAt(Event, recorded(id), ['sessionId']);
      });
    }

    it('takes a session id as long as any path-safe id, of 64 characters: regression test', () => {
      accepts(Event, recorded(`other-${'7'.repeat(58)}`));
    });
  });

  describe('proof.chosen records the proposal a prove attempt proves and its source (ADR 1192e)', () => {
    it('holds the attempt, the proposal and the source as required', () => {
      accepts(Event, proofChosen);
      for (const key of ['batchId', 'stepId', 'attempt', 'proposal', 'source']) {
        rejects(Event, without(proofChosen, key));
      }
    });

    it('names the proposal by an id that is one path segment, as a list does', () => {
      accepts(Event, proofChosen);
      for (const wrong of ['', 'Poll-Deadline', '../poll', 'poll/deadline']) {
        rejects(Event, { ...proofChosen, proposal: wrong });
      }
    });

    it('names its source by batch, step and a positive attempt, and takes no other field', () => {
      accepts(Event, proofChosen);
      const source = { batch: '908-1', step: 'gauge', attempt: 3 };
      for (const key of Object.keys(source)) {
        rejects(Event, { ...proofChosen, source: without(source, key) });
      }
      rejects(Event, { ...proofChosen, source: { ...source, attempt: 0 } });
      rejects(Event, { ...proofChosen, source: { ...source, step: '../gauge' } });
      rejects(Event, { ...proofChosen, source: { ...source, commit: 'a'.repeat(40) } });
      rejects(Event, { ...proofChosen, extra: true });
    });
  });

  describe('proof.approved records a continue that approved one proof alone (ADR 1192f)', () => {
    it('holds the attempt, the time it approves up to, and who did it from where, as required', () => {
      accepts(Event, proofApproved);
      for (const key of ['batchId', 'stepId', 'attempt', 'upTo', 'by', 'via']) {
        rejectsAt(Event, without(proofApproved, key), [key]);
      }
    });

    it('takes a positive attempt, a time and a known surface, and no other field', () => {
      accepts(Event, proofApproved);
      rejectsAt(Event, { ...proofApproved, attempt: 0 }, ['attempt']);
      rejectsAt(Event, { ...proofApproved, upTo: 'yesterday' }, ['upTo']);
      rejectsAt(Event, { ...proofApproved, via: 'email' }, ['via']);
      rejectsAt(Event, { ...proofApproved, extra: true }, []);
    });
  });

  describe('batch.recipe_chosen records the recipe the Innkeeper suggested (ADR 0449)', () => {
    const answered = recipeChosenBy.human({
      batchId: 'b1',
      recipe: 'deep-brew',
      reason: 'the answer at innkeep: deep-brew, not the suggested nip',
      source: 'human',
      by: 'ann',
      via: 'terminal',
      askedBy: 'innkeep',
    });

    it('accepts the suggestion on a human choice the answer made', () => {
      accepts(Event, { ...answered, suggested: 'nip' });
    });

    it('rejects an empty suggestion on a human choice: regression test', () => {
      rejects(Event, { ...answered, suggested: '' });
    });

    it('rejects a suggestion on a label choice and on the router’s, which no question asked: regression test', () => {
      const label = { ...valid['batch.recipe_chosen'], suggested: 'nip' };
      rejects(Event, label);
      rejects(Event, { ...label, source: 'router' });
    });

    it('accepts a human choice that no question asked, which has no suggestion: regression test', () => {
      const { askedBy: _asked, ...byHand } = answered;
      accepts(Event, byHand);
    });
  });

  it('accepts optional fields left out', () => {
    accepts(
      Event,
      eventBuilders['batch.ordered']({
        batchId: 'b1',
        order: { issue: 100 },
        routeBy: '2026-12-31T00:00:00.000Z',
      }),
    );
    accepts(
      Event,
      eventBuilders['step.started']({
        batchId: 'b1',
        stepId: 'gauge',
        attempt: 1,
        at: '2026-11-19T09:00:30.000Z',
      }),
    );
    accepts(
      Event,
      eventBuilders['step.finished']({
        batchId: 'b1',
        stepId: 'brew',
        attempt: 2,
        at: '2026-11-19T09:05:00.000Z',
        outcome: { kind: 'cancelled' },
      }),
    );
  });

  it('accepts an order of a claimed issue in a target repository (ADR 0043)', () => {
    accepts(
      Event,
      eventBuilders['batch.ordered']({
        batchId: 'app-7',
        order: { issue: 7, repo: 'acme/app' },
        routeBy: '2026-12-31T00:00:00.000Z',
      }),
    );
  });

  it('accepts a batch on tap without a pull request, as a recipe of brewer steps ends (ADR 0059)', () => {
    accepts(Event, { ...valid['batch.on_tap'], pullRequests: [] });
  });

  it("accepts a check step's finish with its gravity readings (ADR 0069)", () => {
    const tail = `${'x'.repeat(3990)}\nnot ok 3\n`.slice(-4000);
    accepts(Event, {
      ...valid['step.finished'],
      outcome: { kind: 'failed', retryable: false, reason: 'the check "test" failed' },
      readings: [
        { result: 'skipped', check: 'typecheck' },
        {
          result: 'exited',
          check: 'lint',
          command: 'npm run lint',
          durationMs: 3_000,
          exitCode: 0,
          tail: '',
        },
        {
          result: 'exited',
          check: 'test',
          command: 'npm test',
          durationMs: 240_000,
          exitCode: 1,
          tail,
        },
      ],
    });
    // A Brewery's literal command has no check name; Windows exit codes are unsigned.
    accepts(Event, {
      ...valid['step.finished'],
      readings: [
        {
          result: 'exited',
          command: 'make e2e',
          durationMs: 1_500,
          exitCode: 3221225477,
          tail: 'boom',
        },
      ],
    });
    for (const killed of ['timed-out', 'stopped', 'too-much-output'] as const) {
      accepts(Event, {
        ...valid['step.finished'],
        readings: [
          {
            result: 'killed',
            check: 'test',
            command: 'npm test',
            durationMs: 1_800_000,
            killed,
            tail: '',
          },
        ],
      });
    }
    accepts(Event, {
      ...valid['step.finished'],
      readings: [
        {
          result: 'unstarted',
          check: 'build',
          command: 'cargo build',
          durationMs: 0,
          tail: 'ENOENT',
        },
      ],
    });
  });

  it('accepts the reading of a check that a signal ended, and only with the signal', () => {
    const signaled = {
      result: 'signaled',
      check: 'test',
      command: 'node --test',
      durationMs: 9_000,
      tail: 'ok 1\n',
    };
    accepts(Event, { ...valid['step.finished'], readings: [{ ...signaled, signal: 'SIGSEGV' }] });
    rejects(Event, { ...valid['step.finished'], readings: [signaled] });
    rejects(Event, { ...valid['step.finished'], readings: [{ ...signaled, signal: '' }] });
  });

  it('rejects gravity readings that are empty, unbounded or not of a check', () => {
    const finished = (readings: unknown) => ({ ...valid['step.finished'], readings });
    const exited = {
      result: 'exited',
      check: 'test',
      command: 'npm test',
      durationMs: 4_000,
      exitCode: 1,
      tail: '',
    };
    accepts(Event, finished([exited]));
    rejects(Event, finished([]));
    rejects(Event, finished([{ ...exited, tail: 'x'.repeat(4001) }]));
    rejects(Event, finished([{ ...exited, check: 'e2e' }]));
    rejects(Event, finished([{ ...exited, command: '' }]));
    rejects(Event, finished([{ ...exited, exitCode: 1.5 }]));
    rejects(Event, finished([{ result: 'skipped' }]));
    rejects(Event, finished([{ result: 'passed', check: 'test' }]));
    rejects(Event, finished([{ ...exited, result: 'killed', durationMs: 0, killed: 'crashed' }]));
  });

  it('bounds the checks on a head and refuses a link that is not https (ADR 0213)', () => {
    const finished = valid['pull_request.checks_finished'];
    const check = { name: 'test', kind: 'check_run', conclusion: 'success' };
    accepts(Event, { ...finished, checks: [] });
    accepts(Event, { ...finished, checks: Array(MAX_HEAD_CHECKS).fill(check) });
    rejects(Event, { ...finished, checks: Array(MAX_HEAD_CHECKS + 1).fill(check) });
    accepts(Event, { ...finished, checks: [{ ...check, name: 'x'.repeat(200) }] });
    rejects(Event, { ...finished, checks: [{ ...check, name: 'x'.repeat(201) }] });
    rejects(Event, { ...finished, checks: [{ ...check, name: '' }] });
    rejects(Event, { ...finished, checks: [{ ...check, conclusion: 'pending' }] });
    rejects(Event, { ...finished, checks: [{ ...check, kind: 'suite' }] });
    rejects(Event, { ...finished, checks: [{ ...check, url: 'http://ci.example/1' }] });
    rejects(Event, { ...finished, checks: [{ ...check, url: 'https://u:p@ci.example/1' }] });
    const url = `https://ci.example/${'a'.repeat(MAX_HEAD_CHECK_URL_LENGTH - 19)}`;
    accepts(Event, { ...finished, checks: [{ ...check, url }] });
    rejects(Event, { ...finished, checks: [{ ...check, url: `${url}a` }] });
    rejects(Event, { ...finished, more: 0 });
    rejects(Event, { ...finished, head: 'main' });
    rejects(Event, { ...valid['pull_request.checks_pending'], since: 'yesterday' });
  });

  it('bounds a pair check of two open pull requests (ADR 0230)', () => {
    const paired = valid['pull_request.pair_checked'];
    accepts(Event, without(paired, 'conflicts'));
    accepts(Event, {
      ...paired,
      conflicts: Array.from({ length: MAX_CONFLICTS }, (_, i) => `f${i}`),
    });
    rejects(Event, { ...paired, conflicts: [] });
    rejects(Event, { ...paired, conflicts: [''] });
    rejects(Event, {
      ...paired,
      conflicts: Array.from({ length: MAX_CONFLICTS + 1 }, (_, i) => `f${i}`),
    });
    rejects(Event, { ...paired, otherHead: 'main' });
    rejects(Event, { ...paired, other: 'https://github.com/acme/lib-core/issues/8' });
    rejects(Event, without(paired, 'otherHead'));
  });

  it('accepts a rank marked first, and refuses a place it cannot sort by (ADR 0208)', () => {
    const ranked = valid['order.ranked'];
    const place = { kind: 'position', position: 2, arrival: '2026-12-30T09:00:00.000Z', tie: 0 };
    accepts(Event, { ...ranked, place: { kind: 'first' } });
    rejects(Event, { ...ranked, place: { kind: 'first', arrival: place.arrival } });
    rejects(Event, { ...ranked, place: { ...place, position: 0 } });
    rejects(Event, { ...ranked, place: { ...place, position: 1.5 } });
    rejects(Event, { ...ranked, place: { kind: 'position', position: 2 } });
    rejects(Event, { ...ranked, place: { ...place, arrival: 'yesterday' } });
    accepts(Event, { ...ranked, place });
    accepts(Event, { ...ranked, place: { ...place, tie: -1 } });
    rejects(Event, { ...ranked, place: without(place, 'tie') });
    rejects(Event, { ...ranked, place: { ...place, tie: 'x' } });
    rejects(Event, { ...ranked, place: { kind: 'last' } });
    rejects(Event, without(ranked, 'by'));
    rejects(Event, { ...ranked, why: '' });
  });

  it('accepts an attempt scheduled by an onFail or onBlocked route (ADR 0064)', () => {
    for (const why of ['failed', 'findings'] as const) {
      accepts(Event, { ...valid['step.scheduled'], route: { from: 'implement', why } });
    }
  });

  it('accepts an attempt scheduled as a retry, and refuses one marked false (ADR 0117)', () => {
    accepts(Event, { ...valid['step.scheduled'], retry: true });
    rejects(Event, { ...valid['step.scheduled'], retry: false });
  });

  it('accepts a pull request that was closed without a merge', () => {
    accepts(Event, { ...valid['pull_request.ended'], state: 'closed' });
  });

  it('accepts a retry that sends a batch back to Ordered with a routing deadline', () => {
    accepts(Event, {
      ...valid['batch.resumed'],
      action: 'retry',
      routeBy: '2026-10-15T13:00:00Z',
    });
  });

  const invalid: [string, unknown][] = [
    ['an unknown type', { type: 'batch.brewed', batchId: 'b1' }],
    ['no type', { batchId: 'b1' }],
    ['an unknown field', { ...valid['batch.cancelled'], note: 'x' }],
    ['an empty batch id', { ...valid['batch.cancelled'], batchId: '' }],
    // Batch and step ids are path segments on the state branch.
    ['an upper-case batch id', { ...valid['batch.cancelled'], batchId: 'B1' }],
    ['a batch id with a slash', { ...valid['batch.ordered'], batchId: 'a/b' }],
    ['a reserved batch id', { ...valid['batch.on_tap'], batchId: 'nul' }],
    ['an unsafe parent batch id', { ...valid['batch.ordered'], parentBatchId: '..' }],
    // Who ordered it by hand and from where are set together.
    ['an order by a person from nowhere', { ...valid['batch.ordered'], by: 'ada' }],
    ['an order from a surface by nobody', { ...valid['batch.ordered'], via: 'terminal' }],
    ['an unsafe step id', { ...valid['step.scheduled'], stepId: 'Plan' }],
    ['an unsafe skipped step id', { ...valid['step.skipped'], stepId: '..' }],
    [
      'a route of another kind',
      { ...valid['step.scheduled'], route: { from: 'implement', why: 'environment' } },
    ],
    [
      'a route from an unsafe step id',
      { ...valid['step.scheduled'], route: { from: 'Implement', why: 'findings' } },
    ],
    [
      'a route with an unknown field',
      { ...valid['step.scheduled'], route: { from: 'implement', why: 'failed', rounds: 1 } },
    ],
    ['a skip without its when', without(valid['step.skipped'], 'when')],
    ['a skip with an empty when', { ...valid['step.skipped'], when: ' ' }],
    ['an unsafe step id in an answer', { ...valid['input.received'], stepId: 'a b' }],
    ['an unsafe rewind target', { ...valid['batch.rewound'], toStepId: 'plan/..' }],
    [
      'an unsafe step id in a stuck reason',
      { ...valid['batch.stuck'], reason: { kind: 'waiting_for_session', stepId: 'con' } },
    ],
    [
      'an unsafe sibling batch id',
      { ...valid['batch.waiting'], on: { kind: 'sibling', batchId: 'B2' } },
    ],
    [
      'an unsafe batch id in an effect key',
      { ...valid['effect.applied'], key: '["a/b","brew",1,"pr"]' },
    ],
    ['attempt 0', { ...valid['step.scheduled'], attempt: 0 }],
    ['a fractional attempt', { ...valid['step.scheduled'], attempt: 1.5 }],
    [
      'a deadline that is not an ISO timestamp',
      { ...valid['step.scheduled'], deadlineAt: 'tomorrow' },
    ],
    ['an unknown recipe chooser', { ...valid['batch.recipe_chosen'], source: 'model' }],
    ['an invalid outcome', { ...valid['step.finished'], outcome: { kind: 'done' } }],
    [
      'negative token usage',
      {
        ...valid['step.finished'],
        usage: { inputTokens: -1, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      },
    ],
    ['an unknown surface', { ...valid['input.received'], via: 'email' }],
    ['no answers', { ...valid['input.received'], answers: [] }],
    ['an unknown resume action', { ...valid['batch.resumed'], action: 'rewind' }],
    ['an unknown stuck option', { ...valid['batch.stuck'], options: ['retry', 'shrug'] }],
    ['an order without an issue number', { ...valid['batch.ordered'], order: {} }],
    [
      'an order without a routing deadline',
      without(eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 } }), 'routeBy'),
    ],
    ['a repository without an owner', { ...valid['release.observed'], repo: 'lib-core' }],
    ['a pull request that is not a URL', { ...valid['bottle.opened'], pullRequest: '#7' }],
    [
      'a pull request URL over http',
      { ...valid['bottle.opened'], pullRequest: 'http://github.com/acme/lib-core/pull/7' },
    ],
    ['a bottle without sub-orders', { ...valid['bottle.opened'], subOrders: [] }],
    ['an abbreviated sha', { ...valid['batch.rewound'], shas: { 'acme/lib-core': 'abc1234' } }],
    ['a pull request that ended open', { ...valid['pull_request.ended'], state: 'open' }],
    [
      'the end of a pull request that is no https URL',
      { ...valid['pull_request.ended'], pullRequest: 'http://github.com/acme/app/pull/7' },
    ],
    [
      'an order in a repository that is no owner/name',
      { ...valid['batch.ordered'], order: { issue: 7, repo: 'acme' } },
    ],
    [
      'an unknown dependency kind',
      {
        ...valid['order.decomposed'],
        dependencies: [{ subOrder: 103, blockedBy: 101, kind: 'soft' }],
      },
    ],
    [
      'a dependency on a sub-order not in the breakdown',
      {
        ...valid['order.decomposed'],
        dependencies: [{ subOrder: 103, blockedBy: 99, kind: 'code' }],
      },
    ],
    [
      'a dependency of a sub-order not in the breakdown',
      {
        ...valid['order.decomposed'],
        dependencies: [{ subOrder: 99, blockedBy: 101, kind: 'code' }],
      },
    ],
    [
      'a sub-order depending on itself',
      {
        ...valid['order.decomposed'],
        dependencies: [{ subOrder: 101, blockedBy: 101, kind: 'code' }],
      },
    ],
    [
      'a sub-order listed twice',
      {
        ...valid['order.decomposed'],
        subOrders: [
          { issue: 101, repo: 'acme/a' },
          { issue: 101, repo: 'acme/b' },
        ],
        dependencies: [],
      },
    ],
    [
      'a dependency cycle of two sub-orders',
      {
        ...threeSubOrders,
        dependencies: [
          { subOrder: 102, blockedBy: 101, kind: 'code' },
          { subOrder: 101, blockedBy: 102, kind: 'code' },
        ],
      },
    ],
    [
      'a dependency cycle of three sub-orders',
      {
        ...threeSubOrders,
        dependencies: [
          { subOrder: 102, blockedBy: 101, kind: 'code' },
          { subOrder: 103, blockedBy: 102, kind: 'release' },
          { subOrder: 101, blockedBy: 103, kind: 'code' },
        ],
      },
    ],
    ['batch.stuck without options', { ...valid['batch.stuck'], options: [] }],
    // Every command is recorded with who issued it and from where.
    ['batch.cancelled without where it came from', without(valid['batch.cancelled'], 'via')],
    ['batch.rewound without where it came from', without(valid['batch.rewound'], 'via')],
    [
      'a human recipe choice without where it came from',
      without(
        recipeChosenBy.human({
          batchId: 'b1',
          recipe: 'nip',
          reason: 'small',
          source: 'human',
          by: 'octocat',
        }),
        'via',
      ),
    ],
    [
      'a human recipe choice without who issued it',
      without(
        recipeChosenBy.human({
          batchId: 'b1',
          recipe: 'nip',
          reason: 'small',
          source: 'human',
          via: 'terminal',
        }),
        'by',
      ),
    ],
    [
      'a human recipe choice with a blank issuer',
      recipeChosenBy.human({
        batchId: 'b1',
        recipe: 'nip',
        reason: 'small',
        source: 'human',
        by: ' ',
        via: 'terminal',
      }),
    ],
    // The router's choice takes no issuer and no surface, so its builder cannot set them.
    [
      'a recipe choice by the router with an issuer',
      {
        ...recipeChosenBy.router({
          batchId: 'b1',
          recipe: 'nip',
          reason: 'small',
          source: 'router',
        }),
        by: 'octocat',
      },
    ],
    [
      'a recipe choice by the router with a surface',
      {
        ...recipeChosenBy.router({
          batchId: 'b1',
          recipe: 'nip',
          reason: 'small',
          source: 'router',
        }),
        via: 'plugin',
      },
    ],
    // A Stuck batch waits for a human with a reminder, never silently.
    [
      'batch.stuck without a reminder',
      Object.fromEntries(
        Object.entries(valid['batch.stuck']).filter(([key]) => key !== 'remindAt'),
      ),
    ],
    ['a stuck option listed twice', { ...valid['batch.stuck'], options: ['retry', 'retry'] }],
    ['effect.applied without a result', without(valid['effect.applied'], 'result')],
    ...[
      'b1/brew/1/pr',
      '["b1","brew",1]',
      '["b1","brew",0,"pull_request"]',
      '["b1", "brew", 1, "pull_request"]',
    ].map((key): [string, unknown] => [
      `the effect key ${key}`,
      { ...valid['effect.applied'], key },
    ]),
    [
      'step.finished with a succeeded outcome without output',
      { ...valid['step.finished'], outcome: { kind: 'succeeded' } },
    ],
    [
      'a pull request URL with credentials',
      { ...valid['bottle.opened'], pullRequest: 'https://token@github.com/acme/lib-core/pull/7' },
    ],
    ...[
      'HTTPS://token@github.com/acme/lib-core/pull/7',
      'https:\\\\token@github.com/acme/lib-core/pull/7',
      'https:/token@github.com/acme/lib-core/pull/7',
      'https://:secret@github.com/acme/lib-core/pull/7',
    ].map((pullRequest): [string, unknown] => [
      `the pull request URL ${pullRequest}`,
      { ...valid['bottle.opened'], pullRequest },
    ]),
    [
      'more than 100 sub-orders',
      {
        ...threeSubOrders,
        subOrders: Array.from({ length: 101 }, (_, i) => ({ issue: i + 1, repo: 'acme/api' })),
        dependencies: [],
      },
    ],
    [
      'more than 1000 dependencies',
      {
        ...threeSubOrders,
        dependencies: Array.from({ length: 1001 }, () => ({
          subOrder: 102,
          blockedBy: 101,
          kind: 'code',
        })),
      },
    ],
    ...['../..', 'acme/..', 'acme/.', './lib-core', '-acme/lib-core', 'acme/-lib-core'].map(
      (repo): [string, unknown] => [
        `the repository ${repo}`,
        { ...valid['release.observed'], repo },
      ],
    ),
  ];
  for (const [name, value] of invalid) {
    it(`rejects ${name}`, () => rejects(Event, value));
  }

  it('accepts a human recipe choice with where it came from', () => {
    const chosen = recipeChosenBy.human({
      batchId: 'b1',
      recipe: 'nip',
      reason: 'small',
      source: 'human',
      by: 'octocat',
      via: 'terminal',
    });
    assert.equal(Event.safeParse(chosen).success, true);
  });

  it('accepts the note a person gave a rewind (ADR 0470)', () => {
    accepts(Event, { ...valid['batch.rewound'], note: 'Plan again, and keep the v1 endpoint' });
  });

  it('accepts a repository name starting with a dot', () => {
    accepts(Event, { ...valid['release.observed'], repo: 'acme/.github' });
  });

  it('accepts dependencies that form a chain, not a cycle', () => {
    accepts(Event, {
      ...threeSubOrders,
      dependencies: [
        { subOrder: 102, blockedBy: 101, kind: 'code' },
        { subOrder: 103, blockedBy: 102, kind: 'release' },
        { subOrder: 103, blockedBy: 101, kind: 'release' },
      ],
    });
  });

  it('accepts a branch dependency, beside a code one (issue #1940)', () => {
    accepts(Event, {
      ...threeSubOrders,
      dependencies: [
        { subOrder: 102, blockedBy: 101, kind: 'code' },
        { subOrder: 103, blockedBy: 101, kind: 'branch' },
      ],
    });
  });

  it('still refuses a dependency kind it does not know (issue #1940): regression test', () => {
    rejects(Event, {
      ...threeSubOrders,
      dependencies: [{ subOrder: 102, blockedBy: 101, kind: 'merge' }],
    });
  });
});

describe('SessionRef', () => {
  it('accepts a session, with or without the session it resumes', () => {
    accepts(SessionRef, session);
    accepts(SessionRef, { ...session, resumes: '0c1d2e3f-0000-4000-8000-000000000000' });
  });

  // Each refusal below is paired with the same session accepted, so that it can only pass when the
  // session is read and then refused for the one thing it names.
  for (const field of ['id', 'agent', 'worktree'] as const) {
    it(`rejects a session without ${field}, and accepts it with`, () => {
      accepts(SessionRef, session);
      rejects(SessionRef, { ...session, [field]: undefined });
    });
  }
  // The agent is foedrum.jsonc's agent name, which becomes a path segment like a step id.
  for (const agent of ['claude_sub', 'claude_api', 'agent-2']) {
    it(`accepts the agent ${agent}, with or without the session it resumes`, () => {
      accepts(SessionRef, { ...session, agent });
      accepts(SessionRef, {
        ...session,
        agent,
        resumes: '0c1d2e3f-0000-4000-8000-000000000000',
      });
    });
  }
  for (const agent of ['', 'Claude_Sub', 'claude sub', 'a/b', '..', '-claude', 'con']) {
    it(`rejects the agent ${JSON.stringify(agent)}, which is no path-safe id`, () => {
      accepts(SessionRef, session);
      rejects(SessionRef, { ...session, agent });
    });
  }
  it('rejects an agent that is no string', () => {
    accepts(SessionRef, session);
    rejects(SessionRef, { ...session, agent: 7 });
  });
  it('rejects an empty resumed session id', () => {
    accepts(SessionRef, { ...session, resumes: '0c1d2e3f-0000-4000-8000-000000000000' });
    rejects(SessionRef, { ...session, resumes: '' });
  });
  it('rejects a session with a field it does not know, and accepts it without', () => {
    accepts(SessionRef, session);
    rejects(SessionRef, { ...session, model: 'opus' });
  });
  // What claude reported goes on step.finished, once its init came.
  it("rejects claude's version", () => {
    accepts(SessionRef, session);
    rejects(SessionRef, { ...session, claudeVersion: '2.1.300' });
  });
  // Why it started fresh where its brewer would have resumed.
  it('accepts a fallback, and rejects an empty one', () => {
    accepts(SessionRef, { ...session, fallback: 'plan#1 has no session claude started' });
    rejects(SessionRef, { ...session, fallback: '' });
  });
});

describe("step.finished's claude (ADR 0116)", () => {
  const claude = { version: '2.1.301', model: 'claude-sonnet-5-5' };
  const finished = (value: unknown) => ({ ...valid['step.finished'], program: value });

  it('accepts the version and the model claude reported, or none of them', () => {
    accepts(Event, finished(claude));
    accepts(Event, valid['step.finished']);
  });
  // `program` replaces the key: there is no second reading of the old one.
  it('rejects a report under the key claude, alone or beside program', () => {
    for (const event of [valid['step.finished'], finished(claude)]) {
      accepts(Event, event);
      const { error } = Event.safeParse({ ...event, claude });
      // The one issue names the old key: a refusal for another reason fails.
      assert.deepEqual(
        error?.issues.map((issue) => ({
          path: issue.path,
          keys: issue.code === 'unrecognized_keys' ? issue.keys : [],
        })),
        [{ path: [], keys: ['claude'] }],
      );
    }
  });
  // The login claude named is not recorded: the agent a brewer ran under is on step.started.
  for (const apiKeySource of ['none', 'apiKeyHelper', '/login managed key', 'ANTHROPIC_API_KEY']) {
    it(`rejects a report that holds the login source ${apiKeySource}`, () => {
      accepts(Event, finished(claude));
      rejects(Event, finished({ ...claude, apiKeySource }));
    });
  }
  for (const field of ['version', 'model'] as const) {
    it(`rejects claude without its ${field}, or with an empty one`, () => {
      rejects(Event, finished(without(claude, field)));
      rejects(Event, finished({ ...claude, [field]: '' }));
    });
  }
  it('rejects an unknown field', () => rejects(Event, finished({ ...claude, sessionId: 's1' })));
});

// The engine's own work in a step has a time beside the model session's: the
// step's events say when they happened, each reading and each mutant run how long it took.
describe("step.started's and step.finished's time (ADR 0436)", () => {
  // A batch Stuck or cancelled while an attempt ran ends its wall time there.
  for (const type of ['batch.stuck', 'batch.cancelled'] as const) {
    it(`${type} says when it happened, and no event reads without it`, () => {
      accepts(Event, { ...valid[type], at: '2026-11-19T09:05:00.000Z' });
      rejects(Event, without(valid[type], 'at'));
      rejects(Event, { ...valid[type], at: 'yesterday' });
    });
  }
  for (const type of ['step.started', 'step.finished'] as const) {
    it(`${type} says when it happened, and no event reads without it`, () => {
      accepts(Event, { ...valid[type], at: '2026-11-19T09:05:00.000Z' });
      rejects(Event, without(valid[type], 'at'));
      rejects(Event, { ...valid[type], at: 'yesterday' });
      rejects(Event, { ...valid[type], at: 1_763_543_100_000 });
    });
  }
});

describe("a gravity reading's duration (ADR 0436)", () => {
  const ranBy = {
    exited: { exitCode: 0 },
    killed: { killed: 'timed-out' },
    signaled: { signal: 'SIGSEGV' },
    unstarted: {},
  } as const;
  const reading = (result: keyof typeof ranBy, more: object = {}) => ({
    result,
    check: 'test',
    command: 'npm test',
    tail: '',
    ...ranBy[result],
    ...more,
  });

  for (const result of Object.keys(ranBy) as (keyof typeof ranBy)[]) {
    it(`the ${result} reading says how long its run took, in whole milliseconds`, () => {
      accepts(GravityReading, reading(result, { durationMs: 4_000 }));
      accepts(GravityReading, reading(result, { durationMs: 0 }));
      rejects(GravityReading, reading(result));
      rejects(GravityReading, reading(result, { durationMs: -1 }));
      rejects(GravityReading, reading(result, { durationMs: 1.5 }));
    });
  }

  it("a repository's setup reading says how long the setup took", () => {
    const setup = { ...reading('exited', { durationMs: 45_000 }), setup: true, check: undefined };
    accepts(GravityReading, setup);
    rejects(GravityReading, without(setup, 'durationMs'));
  });

  // A check the repository has none of never ran: there is no time to record.
  it('a skipped reading has no duration (regression test)', () => {
    accepts(GravityReading, { result: 'skipped', check: 'typecheck' });
    rejects(GravityReading, { result: 'skipped', check: 'typecheck', durationMs: 0 });
  });

  it('a step.finished with a reading that has no duration is refused', () => {
    const exited = reading('exited', { durationMs: 4_000 });
    accepts(Event, { ...valid['step.finished'], readings: [exited] });
    rejects(Event, { ...valid['step.finished'], readings: [without(exited, 'durationMs')] });
  });
});

describe("a mutant record's duration (ADR 0436)", () => {
  const mutant = {
    file: 'src/add.mjs',
    line: 1,
    description: 'add subtracts',
    verdict: { kind: 'killed', by: 'adds two numbers' },
    durationMs: 30_000,
  };

  it('says how long its run took, in whole milliseconds, and a record without it is refused', () => {
    accepts(MutantRecord, mutant);
    accepts(MutantRecord, { ...mutant, durationMs: 0 });
    rejects(MutantRecord, without(mutant, 'durationMs'));
    rejects(MutantRecord, { ...mutant, durationMs: -1 });
    rejects(MutantRecord, { ...mutant, durationMs: 0.5 });
  });

  it('is kept by a step.finished that holds the mutants', () => {
    accepts(Event, { ...valid['step.finished'], mutants: [mutant] });
    rejects(Event, { ...valid['step.finished'], mutants: [without(mutant, 'durationMs')] });
  });
});

// A mutant no named test and no test file of the batch covers does not run.
describe("a mutant record's not covered verdict (ADR 0489)", () => {
  const record = {
    file: 'src/add.mjs',
    line: 2,
    description: 'clamp at ten',
    verdict: { kind: 'notCovered' },
    durationMs: 0,
  };

  /** The issues the record schema finds in `value`: each one's code and its path as dotted text. */
  const issuesOf = (value: unknown) => {
    const read = MutantRecord.safeParse(value);
    return read.success
      ? []
      : read.error.issues.map((issue) => ({ code: issue.code, path: issue.path.join('.') }));
  };

  it('is a verdict of its own, which holds nothing more', () => {
    accepts(MutantRecord, record);
    // An extra key of the verdict is refused for that key, not for the kind.
    const extra = issuesOf({ ...record, verdict: { kind: 'notCovered', why: 'no test' } });
    assert.deepStrictEqual(
      extra.map((issue) => issue.code),
      ['unrecognized_keys'],
    );
    assert.ok(extra.every((issue) => issue.path.startsWith('verdict')));
    // A kind spelled otherwise is refused at the verdict, and no key of it is the trouble.
    const spelled = issuesOf({ ...record, verdict: { kind: 'not covered' } });
    assert.ok(spelled.length > 0 && spelled.every((issue) => issue.path.startsWith('verdict')));
    assert.ok(spelled.every((issue) => issue.code !== 'unrecognized_keys'));
  });

  it("the helper's not covered verdict is one the schema accepts", () => {
    accepts(MutantRecord, { ...record, verdict: notCovered });
  });

  it('a step.finished keeps a mutant record whose verdict is not covered', () => {
    accepts(Event, { ...valid['step.finished'], mutants: [record] });
  });
});

// An event that holds claude's cost still reads, without it.
describe("step.finished's receipt from before ADR 0181", () => {
  const tokens = { inputTokens: 2, outputTokens: 4, cacheReadTokens: 1670, cacheWriteTokens: 2452 };
  const receipt = { complete: true, turns: 1, edits: 0, toolErrors: [], denied: [] };
  const model = { model: 'claude-haiku-5-5', ...tokens };
  const old = {
    ...valid['step.finished'],
    receipt: { ...receipt, costUsd: 0.82, models: [{ ...model, costUsd: 0.82 }] },
  };

  it('accepts its cost and a model cost, and drops both', () => {
    const parsed = Event.safeParse(old);
    assert.ok(parsed.success, String(parsed.error));
    assert.deepEqual(parsed.data, {
      ...valid['step.finished'],
      receipt: { ...receipt, models: [model] },
    });
  });

  // What the runner records, with no cost at all.
  it('accepts a receipt and its models without a cost, as they are', () => {
    accepts(Event, { ...valid['step.finished'], receipt: { ...receipt, models: [model] } });
  });

  it('replays without its cost', () => {
    const ordered: Event = eventBuilders['batch.ordered']({
      batchId: 'b1',
      order: { issue: 7 },
      routeBy: '2026-12-31T00:00:00.000Z',
    });
    const batch = fold([ordered]).batches.get('b1');
    assert.ok(batch);
    const text = formatReplay(batch, [{ id: 1, event: Event.parse(old) }]);
    assert.match(text, /"receipt":\{"complete":true,"turns":1,/);
    assert.doesNotMatch(text, /cost/i);
  });
});

describe("step.finished's receipt records its tool errors by tool family", () => {
  const receipt = { complete: true, turns: 1, edits: 0, denied: [] };
  const finished = (toolErrors: unknown) => ({
    ...valid['step.finished'],
    receipt: { ...receipt, toolErrors },
  });

  it('accepts the families in the order each first erred, each with its count and prefixes', () => {
    accepts(
      Event,
      finished([
        { tool: 'Read', count: 2, prefixes: [] },
        { tool: 'Bash', count: 1, prefixes: ['npm'] },
      ]),
    );
  });

  it('accepts an attempt with no tool error as an empty list', () => accepts(Event, finished([])));

  it('rejects a count of tool errors, which was the receipt before', () => {
    rejects(Event, finished(3));
  });

  // Regression: the field stays required, with no default for a receipt that lacks it.
  it('rejects a receipt with no toolErrors', () => {
    rejects(Event, { ...valid['step.finished'], receipt });
  });
});

describe('WorktreeRef', () => {
  const worktree = {
    repo: 'acme/app',
    path: 'work/acme.app/attempts/b1/plan/1',
    branch: 'foedrum/b1/plan/1',
    commit: 'a'.repeat(40),
  };
  const started = eventBuilders['step.started']({
    batchId: 'b1',
    stepId: 'plan',
    attempt: 1,
    at: '2026-11-19T09:00:30.000Z',
  });

  it('is accepted in step.started', () => accepts(Event, { ...started, worktree }));
  it('rejects an unknown field', () =>
    rejects(Event, { ...started, worktree: { ...worktree, extra: 1 } }));
  it('rejects a commit that is not a full sha', () =>
    rejects(Event, { ...started, worktree: { ...worktree, commit: 'abc123' } }));
  it('rejects a repository that is no owner/name', () =>
    rejects(Event, { ...started, worktree: { ...worktree, repo: 'app' } }));
  for (const field of ['repo', 'path', 'branch', 'commit'] as const) {
    it(`rejects a worktree without ${field}`, () =>
      rejects(Event, { ...started, worktree: { ...worktree, [field]: undefined } }));
  }
});

describe('Surface', () => {
  it('is plugin, terminal, comment or dashboard', () => {
    for (const surface of ['plugin', 'terminal', 'comment', 'dashboard']) accepts(Surface, surface);
    rejects(Surface, 'email');
    rejects(Surface, 'Plugin');
  });
});

describe('StuckReason', () => {
  // A proof whose source issue changed after its approval, spread in so that the record
  // type-checks before and after the union holds the kind.
  const proofChangedReasons = {
    proof_changed: {
      kind: 'proof_changed',
      stepId: 'prove',
      attempt: 2,
      repo: 'acme/web',
      issue: 908,
      changes: [{ what: 'comment', comment: 501, at: '2026-11-10T11:30:00Z' }],
      more: 0,
      upTo: '2026-11-10T11:30:00Z',
    } as unknown as StuckReason,
  };
  // Typed as a record so that adding or removing a kind fails the typecheck until this list follows;
  // the secret scan's `sanitize` is written out by its own tests (test/unit/order-secret-events.test.ts).
  const reasons: Record<Exclude<StuckReason['kind'], 'sanitize'>, StuckReason> = {
    ...proofChangedReasons,
    needs_input: { kind: 'needs_input', stepId: 'brew', questions: [question] },
    blocked: {
      kind: 'blocked',
      stepId: 'brew',
      blockerKind: 'environment',
      summary: 'No database',
    },
    attempts_exhausted: {
      kind: 'attempts_exhausted',
      stepId: 'brew',
      attempts: 3,
      lastReason: 'Out doc missing',
    },
    deadline_passed: {
      kind: 'deadline_passed',
      stepId: 'brew',
      deadlineAt: '2026-10-15T12:00:00Z',
    },
    waiting_for_session: { kind: 'waiting_for_session', stepId: 'analyze' },
    stalled: {
      kind: 'stalled',
      stepId: 'brew',
      lastProgressAt: '2026-10-15T12:00:00Z',
      turnsWithoutProgress: 60,
    },
    failing: {
      kind: 'failing',
      stepId: 'brew',
      pass: 'drive',
      summary: 'The recipe could not be read',
      since: '2026-10-15T12:00:00Z',
    },
    routing: { kind: 'routing', deadlineAt: '2026-10-15T12:00:00Z' },
    plan_review: { kind: 'plan_review', stepId: 'plan', attempt: 2 },
    stopped: { kind: 'stopped', stepId: 'brew', by: 'ada', via: 'terminal', why: 'lunch' },
    order_changed: {
      kind: 'order_changed',
      stepId: 'brew',
      changes: [
        { what: 'body', by: 'mallory', at: '2026-11-10T11:00:00Z' },
        { what: 'comment', comment: 501, at: '2026-11-10T11:30:00Z' },
      ],
      more: 0,
      upTo: '2026-11-10T11:30:00Z',
    },
    pull_request_failed: {
      kind: 'pull_request_failed',
      stepId: 'open-pull-request',
      pullRequest: 'https://github.com/acme/api/pull/12',
      head: 'c'.repeat(40),
      rounds: 2,
      failed: [{ name: 'ci / test', conclusion: 'failure' }],
      more: 0,
    },
    head_moved: {
      kind: 'head_moved',
      stepId: 'brew',
      approved: 'a'.repeat(40),
      now: 'b'.repeat(40),
    },
    push_refused: {
      kind: 'push_refused',
      stepId: 'open-pull-request',
      commit: 'c'.repeat(40),
      findings: [
        { commit: 'c'.repeat(40), place: 'notes/aws.txt', line: 3, kind: 'AWS access key id' },
        { commit: 'd'.repeat(40), place: 'logo.png', kind: 'binary file' },
      ],
      more: 2,
    },
    guest_brief: { kind: 'guest_brief', stepId: 'taste' },
    broken_project: {
      kind: 'broken_project',
      repo: 'acme/web',
      commit: 'c'.repeat(40),
      digest: 'd'.repeat(64),
      files: [{ path: '.foedrum/lenses/security.md', problem: 'no heading', instead: 'default' }],
      more: 0,
      askedAt: '2026-10-15T12:00:00Z',
    },
  };
  for (const [kind, reason] of Object.entries(reasons)) {
    it(`accepts ${kind}`, () => accepts(StuckReason, reason));
  }

  it('rejects an unknown kind', () => rejects(StuckReason, { kind: 'bored', stepId: 'brew' }));

  it('rejects push_refused with no finding, more than 10, or a line that is no line (ADR 0418)', () => {
    const finding = { commit: 'c'.repeat(40), place: 'a.txt', line: 1, kind: 'GitHub token' };
    const refused = { kind: 'push_refused', stepId: 'open', commit: 'c'.repeat(40), more: 0 };
    accepts(StuckReason, { ...refused, findings: Array.from({ length: 10 }, () => finding) });
    rejects(StuckReason, { ...refused, findings: [] });
    rejects(StuckReason, { ...refused, findings: Array.from({ length: 11 }, () => finding) });
    rejects(StuckReason, { ...refused, findings: [{ ...finding, line: 0 }] });
  });
  it('rejects needs_input without questions', () =>
    rejects(StuckReason, { kind: 'needs_input', stepId: 'brew', questions: [] }));
  it('rejects blocked without a blocker kind', () =>
    rejects(StuckReason, { kind: 'blocked', stepId: 'brew', summary: 'x' }));
  it('rejects attempts_exhausted with zero attempts', () =>
    rejects(StuckReason, { ...reasons.attempts_exhausted, attempts: 0 }));
  it('accepts stopped without a reason, and rejects it without who stopped it', () => {
    accepts(StuckReason, { kind: 'stopped', stepId: 'brew', by: 'ada', via: 'plugin' });
    rejects(StuckReason, { kind: 'stopped', stepId: 'brew', via: 'plugin' });
  });
});

describe('PullRequestUrl and pullRequestOf', () => {
  it('reads the repository and number of a pull request URL', () => {
    accepts(PullRequestUrl, 'https://github.com/o/n/pull/5');
    assert.deepEqual(pullRequestOf('https://github.com/o/n/pull/5'), { repo: 'o/n', number: 5 });
    assert.deepEqual(pullRequestOf('https://github.com/acme/lib.core-2/pull/120'), {
      repo: 'acme/lib.core-2',
      number: 120,
    });
  });

  const refused: [string, string][] = [
    ['a trailing slash', 'https://github.com/o/n/pull/5/'],
    ['number 0', 'https://github.com/o/n/pull/0'],
    ['a number with a leading zero', 'https://github.com/o/n/pull/05'],
    ['an issue', 'https://github.com/o/n/issues/5'],
    ['an owner that starts with -', 'https://github.com/-x/n/pull/5'],
    ['a name ..', 'https://github.com/o/../pull/5'],
    ['a name .', 'https://github.com/o/./pull/5'],
    ['another path', 'https://github.com/o/n/pull/5/files'],
    ['no repository', 'https://github.com/pull/5'],
    ['a query', 'https://github.com/o/n/pull/5?tab=files'],
    ['a fragment', 'https://github.com/o/n/pull/5#issuecomment-1'],
    ['http', 'http://github.com/o/n/pull/5'],
    ['credentials', 'https://token@github.com/o/n/pull/5'],
    ['a password only', 'https://:pw@github.com/o/n/pull/5'],
    ['a URL the parser writes otherwise', 'HTTPS://github.com/o/n/pull/5'],
    ['a URL with one slash after the scheme', 'https:/github.com/o/n/pull/5'],
    ['no URL', 'not a url'],
  ];
  for (const [what, url] of refused) {
    it(`refuses ${what}: ${url}`, () => {
      rejects(PullRequestUrl, url);
      assert.throws(() => pullRequestOf(url), /is not a pull request URL/);
    });
  }

  it("still takes a check run's link as a check's url", () => {
    const finished = valid['pull_request.checks_finished'];
    const check = { name: 'test', kind: 'check_run', conclusion: 'failure' };
    for (const url of [
      'https://github.com/acme/lib-core/actions/runs/1/job/2',
      'https://github.com/acme/lib-core/runs/42?check_suite_focus=true',
      'https://ci.example/build/7/',
    ]) {
      accepts(Event, { ...finished, checks: [{ ...check, url }] });
    }
  });
});

describe('WaitCondition', () => {
  // Typed as a record so that adding or removing a kind fails the typecheck until this list follows.
  const conditions: Record<WaitCondition['kind'], WaitCondition> = {
    merge: { kind: 'merge', pullRequest },
    release: { kind: 'release', repo: 'acme/lib-core', package: 'lib-core', minVersion: '2.4.0' },
    sibling: { kind: 'sibling', batchId: 'b2' },
  };
  for (const [kind, condition] of Object.entries(conditions)) {
    it(`accepts ${kind}`, () => accepts(WaitCondition, condition));
  }

  it('rejects an unknown kind', () => rejects(WaitCondition, { kind: 'ci', batchId: 'b2' }));
  it('rejects a release without a minimum version', () =>
    rejects(WaitCondition, { kind: 'release', repo: 'acme/lib-core', package: 'lib-core' }));
  it('rejects a merge without a pull request URL', () =>
    rejects(WaitCondition, { kind: 'merge', pullRequest: '' }));
});

describe("ScheduleRoute's merged-tree cause (ADR 0226)", () => {
  const route = { from: 'open-pull-request', why: 'pull_request', pullRequest, head: sha };
  const tip = 'b'.repeat(40);

  it('takes a pull-request route with both its cause and tip, or neither', () => {
    assert.equal(ScheduleRoute.safeParse(route).success, true);
    assert.equal(ScheduleRoute.safeParse({ ...route, cause: 'merged_check', tip }).success, true);
  });

  it('refuses a cause without its tip, and a tip without its cause', () => {
    assert.equal(ScheduleRoute.safeParse({ ...route, cause: 'merged_check' }).success, false);
    assert.equal(ScheduleRoute.safeParse({ ...route, tip }).success, false);
  });
});
