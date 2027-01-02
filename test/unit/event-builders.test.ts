import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Event } from '../../src/schemas/events.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import { type EventBuilders, eventBuilders, recipeChosenBy } from '../helpers/events.ts';

const sha = 'd'.repeat(40);
const pullRequest = 'https://github.com/acme/web/pull/12';

// Typed as a record so that an event type with no overrides here fails the typecheck. Each value
// sets a field of its own, one that no default is likely to hold, and adds an optional field where
// the type has one.
type OverrideTable = {
  [Type in keyof EventBuilders]: NonNullable<Parameters<EventBuilders[Type]>[0]>;
};
// The overrides of attempt.read, spread in so that the table type-checks before and after the
// `Event` union holds the event.
const attemptReadOverrides = {
  'attempt.read': {
    batchId: 'b-over',
    stepId: 'taste',
    attempt: 2,
    at: '2031-01-02T03:04:05.000Z',
    brewer: '9'.repeat(64),
    inputs: [{ name: 'focus', digest: '8'.repeat(64) }],
    comments: [{ repo: 'acme/web', issue: 4242, id: 77, digest: '7'.repeat(64) }],
    rules: [{ id: 'waits', digest: '6'.repeat(64) }],
  },
};
// The overrides of proof.chosen, spread in the same way.
const proofChosenOverrides = {
  'proof.chosen': {
    batchId: 'b-over',
    stepId: 'prove-two',
    attempt: 2,
    proposal: 'name-the-stub',
    source: { batch: '2-1', step: 'gauge', attempt: 3 },
  },
};
// The overrides of proof.approved, spread in the same way.
const proofApprovedOverrides = {
  'proof.approved': {
    batchId: 'b-over',
    stepId: 'prove-two',
    attempt: 2,
    upTo: '2031-01-02T03:04:05.000Z',
    by: 'grace',
    via: 'dashboard' as const,
  },
};
// The overrides of the Barkeeper's rights and of its refusal, spread in the same way.
const rightOverrides = {
  'right.granted': {
    kind: 'plan',
    by: 'grace',
    via: 'plugin' as const,
    at: '2031-01-02T03:04:05.000Z',
  },
  'right.revoked': {
    kind: 'gate',
    by: 'grace',
    via: 'plugin' as const,
    at: '2031-01-02T03:04:05.000Z',
  },
  'command.refused': {
    batchId: 'b-over',
    kind: 'rewind',
    command: 'rewind',
    by: 'grace',
    at: '2031-01-02T03:04:05.000Z',
  },
};
// The overrides of a decision of the Barkeeper, spread in the same way.
const decidedOverrides = {
  'barkeeper.decided': {
    kind: 'questions',
    command: 'answer',
    order: { issue: 4242, repo: 'acme/web' },
    asked: { questions: ['Ship it?'] },
    suggested: { answers: ['yes'] },
    answer: ['no'],
    reason: 'the release is frozen',
    by: 'grace',
    at: '2031-01-02T03:04:05.000Z',
  },
};
// The overrides of the Barkeeper's pick and of its comparison, spread in the same way.
const pickOverrides = {
  'barkeeper.picked': {
    batchId: 'b-over',
    kind: 'questions',
    command: 'answer',
    answer: ['no'],
    reason: 'the release is frozen',
    by: 'grace',
    at: '2031-01-02T03:04:05.000Z',
  },
  'barkeeper.compared': {
    kind: 'questions',
    order: { issue: 4242, repo: 'acme/web' },
    picked: { command: 'answer', answer: ['no'], reason: 'the release is frozen' },
    command: 'cancel',
    answer: ['yes'],
    by: 'grace',
    via: 'dashboard' as const,
    at: '2031-01-02T03:04:05.000Z',
  },
};
// The overrides of attempt.session, spread in the same way.
const attemptSessionOverrides = {
  'attempt.session': {
    batchId: 'b-over',
    stepId: 'taste',
    attempt: 2,
    at: '2031-01-02T03:04:05.000Z',
    sessionId: 'other-4242',
  },
};
// The overrides of a note of the Barkeeper, spread in the same way.
const notedOverrides = {
  'barkeeper.noted': {
    text: 'ask about the release',
    by: 'grace',
    at: '2031-01-02T03:04:05.000Z',
  },
};
// The overrides of a hand step and of a helper's run, spread in the same way.
const dutyOverrides = {
  'hand_step.added': {
    number: 4,
    text: 'renew the certificate',
    issue: { issue: 4242, repo: 'acme/web' },
    by: 'grace',
    via: 'plugin' as const,
    at: '2031-01-02T03:04:05.000Z',
  },
  'hand_step.done': {
    number: 4,
    by: 'grace',
    via: 'dashboard' as const,
    at: '2031-01-02T03:04:05.000Z',
  },
  'helper.ran': {
    usage: { inputTokens: 11, outputTokens: 22, cacheReadTokens: 33, cacheWriteTokens: 44 },
    by: 'grace',
    via: 'terminal' as const,
    at: '2031-01-02T03:04:05.000Z',
  },
};
// The overrides of a problem's outcome and of a missed review, spread in the same way.
const reviewPointOverrides = {
  'pull_request.problem_decided': {
    batchId: 'b-over',
    pullRequest,
    number: 4,
    outcome: 'fix',
    why: 'it loses money',
    always: true,
    by: 'grace',
    via: 'dashboard' as const,
    at: '2031-01-02T03:04:05.000Z',
  },
  'pull_request.missed': {
    batchId: 'b-over',
    pullRequest,
    repo: 'acme/web',
    issue: 4242,
    at: '2031-01-02T03:04:05.000Z',
  },
};
// The overrides of a wait for another pull request, spread in the same way.
const waitOverride = {
  batchId: 'b-over',
  pullRequest,
  other: 'https://github.com/acme/api/pull/13',
};
const mergeAfterOverrides = {
  'pull_request.merge_after_set': {
    ...waitOverride,
    by: 'grace',
    via: 'dashboard' as const,
    at: '2031-01-02T03:04:05.000Z',
  },
  'pull_request.merge_after_cleared': {
    ...waitOverride,
    by: 'grace',
    via: 'dashboard' as const,
    at: '2031-01-02T03:04:05.000Z',
  },
  'pull_request.awaited_read': { ...waitOverride, state: 'closed' },
};
const overrides: OverrideTable = {
  ...mergeAfterOverrides,
  ...notedOverrides,
  ...dutyOverrides,
  ...reviewPointOverrides,
  ...attemptReadOverrides,
  ...attemptSessionOverrides,
  ...proofChosenOverrides,
  ...proofApprovedOverrides,
  ...rightOverrides,
  ...decidedOverrides,
  ...pickOverrides,
  'batch.ordered': {
    batchId: 'b-over',
    order: { issue: 4242, repo: 'acme/web' },
    routeBy: '2031-01-02T03:04:05.000Z',
    parentBatchId: 'b-parent',
    by: 'grace',
    via: 'dashboard',
  },
  'batch.recipe_chosen': {
    batchId: 'b-over',
    recipe: 'deep-brew',
    reason: 'the router found a deep change',
    source: 'router',
  },
  'step.scheduled': {
    batchId: 'b-over',
    stepId: 'taste',
    attempt: 3,
    deadlineAt: '2031-01-02T03:04:05.000Z',
    route: { from: 'check', why: 'findings' },
    retry: true,
  },
  'step.skipped': { batchId: 'b-over', stepId: 'taste', when: 'recipe.fast' },
  'step.started': {
    batchId: 'b-over',
    stepId: 'taste',
    attempt: 2,
    at: '2031-01-02T03:04:05.000Z',
    session: {
      id: '9a8b7c6d-0000-4000-8000-000000000001',
      agent: 'claude_sub',
      worktree: 'work/acme/b-over/web',
    },
    interactiveSince: '2031-01-02T03:00:00.000Z',
  },
  'step.finished': {
    batchId: 'b-over',
    stepId: 'taste',
    attempt: 2,
    at: '2031-01-02T03:04:05.000Z',
    outcome: { kind: 'failed', retryable: true, reason: 'the check failed' },
    tip: sha,
    usage: { inputTokens: 11, outputTokens: 22, cacheReadTokens: 33, cacheWriteTokens: 44 },
  },
  'input.received': {
    batchId: 'b-over',
    stepId: 'taste',
    by: 'grace',
    via: 'dashboard',
    answers: [{ q: 'Ship it?', answer: 'yes' }],
  },
  'batch.stuck': {
    batchId: 'b-over',
    reason: {
      kind: 'needs_input',
      stepId: 'taste',
      questions: [
        { q: 'Ship it?', options: ['yes', 'no'], recommended: 'no', whyBlocking: 'It is risky' },
      ],
    },
    options: ['retry', 'cancel'],
    remindAt: '2031-01-03T03:04:05.000Z',
    at: '2031-01-02T03:04:05.000Z',
  },
  'batch.resumed': {
    batchId: 'b-over',
    by: 'grace',
    via: 'dashboard',
    action: 'answer',
    findings: { fix: [1, 3], ignore: [2], gauger: [1] },
    note: 'Fix the first and third.',
  },
  'batch.approved': {
    batchId: 'b-over',
    stepId: 'plan-two',
    attempt: 3,
    plan: 'fedcba9876543210',
    by: 'grace',
    via: 'dashboard',
    at: '2031-01-02T03:04:05.000Z',
  },
  'order.decomposed': {
    batchId: 'b-over',
    subOrders: [
      { issue: 201, repo: 'acme/web' },
      { issue: 202, repo: 'acme/api' },
    ],
    dependencies: [{ subOrder: 202, blockedBy: 201, kind: 'code' }],
    plan: { stepId: 'plan', attempt: 2 },
  },
  'order.ended': {
    order: { issue: 4242, repo: 'acme/web' },
  },
  'order.ranked': {
    order: { issue: 9, repo: 'acme/web' },
    place: { kind: 'first' },
    by: 'grace',
    via: 'dashboard',
    why: 'the release needs it',
  },
  'batch.waiting': {
    batchId: 'b-over',
    on: { kind: 'sibling', batchId: 'b-sibling' },
    remindAt: '2031-01-02T03:04:05.000Z',
  },
  'bottle.opened': {
    bottleId: 'bottle-over',
    repo: 'acme/web',
    subOrders: [201, 202],
    pullRequest,
  },
  'release.observed': {
    repo: 'acme/web',
    package: 'web',
    version: 'v9.9.9',
    url: 'https://github.com/acme/web/releases/tag/v9.9.9',
    notes: 'Fixes the flag',
  },
  'system.mapped': {
    repo: 'acme/api',
    commit: sha,
    entry: {
      publishes: [{ name: 'api', ecosystem: 'npm' }],
      dependsOn: [],
      modules: ['api'],
      unreadable: [],
    },
  },
  'batch.rewound': {
    batchId: 'b-over',
    toStepId: 'brew',
    by: 'grace',
    via: 'dashboard',
    shas: { 'acme/web': sha },
    note: 'Try the other way',
  },
  'batch.on_tap': { batchId: 'b-over', pullRequests: [pullRequest] },
  'batch.cancelled': {
    batchId: 'b-over',
    by: 'grace',
    via: 'dashboard',
    at: '2031-01-02T03:04:05.000Z',
  },
  'order.approved': {
    batchId: 'b-over',
    upTo: '2031-01-02T03:04:05.000Z',
    by: 'grace',
    via: 'dashboard',
  },
  'push.allowed': {
    batchId: 'b-over',
    stepId: 'open-pull-request',
    commit: sha,
    why: 'a build output the scan flagged',
    by: 'grace',
    via: 'dashboard',
  },
  'batch.failing': {
    batchId: 'b-over',
    pass: 'effects',
    summary: 'An effect could not be applied',
    since: '2031-01-02T03:04:05.000Z',
  },
  'batch.recovered': { batchId: 'b-over' },
  'batch.taken_over': {
    batchId: 'b-over',
    by: 'grace',
    via: 'dashboard',
    from: 'session-1',
    to: 'cellar-2',
    until: '2031-01-02T03:04:05.000Z',
    resumes: 'brew',
  },
  'sub_order.merged': {
    batchId: 'b-over',
    issue: 88,
    pullRequest,
    by: 'grace',
    via: 'dashboard',
    at: '2031-01-02T03:04:05.000Z',
  },
  'sub_order.dropped': {
    batchId: 'b-over',
    issue: 148,
    reason: 'any repeat still worth it becomes its own issue',
    by: 'grace',
    via: 'dashboard',
    at: '2031-01-02T03:04:05.000Z',
  },
  'pull_request.ended': { batchId: 'b-over', pullRequest, state: 'closed' },
  'pull_request.base_checked': {
    batchId: 'b-over',
    pullRequest,
    branch: 'develop',
    tip: sha,
    head: 'e'.repeat(40),
    conflicts: ['src/a.ts'],
  },
  'pull_request.base_check_slot': {
    batchId: 'b-over',
    pullRequest,
    phase: 'taken',
    deadlineAt: '2031-01-02T03:04:05.000Z',
    lapsesAt: '2031-01-02T04:04:05.000Z',
  },
  'pull_request.pair_checked': {
    batchId: 'b-over',
    pullRequest,
    head: sha,
    other: 'https://github.com/acme/web/pull/13',
    otherHead: 'e'.repeat(40),
    conflicts: ['src/a.ts'],
  },
  'pull_request.checks_pending': {
    batchId: 'b-over',
    pullRequest,
    head: sha,
    since: '2031-01-02T03:04:05.000Z',
  },
  'pull_request.checks_finished': {
    batchId: 'b-over',
    pullRequest,
    head: sha,
    checks: [{ name: 'ci/coverage', kind: 'status', conclusion: 'success' }],
    more: 2,
  },
  'pull_request.reviews_read': { batchId: 'b-over', pullRequest, reviews: [], more: 1 },
  'pull_request.checks_rerun': {
    batchId: 'b-over',
    pullRequest,
    head: sha,
    never: ['ci/slow'],
  },
  'pull_request.verdict_given': {
    batchId: 'b-over',
    pullRequest,
    head: sha,
    name: 'Assistant',
    reviewed: 'the two changed files',
    leftOut: 'a design page',
    by: 'grace',
    via: 'dashboard',
    at: '2031-01-02T03:04:05.000Z',
  },
  'pull_request.review_asked': {
    batchId: 'b-over',
    pullRequest,
    head: sha,
    files: ['src/a.ts'],
    by: 'grace',
    via: 'dashboard',
    at: '2031-01-02T03:04:05.000Z',
  },
  'pull_request.review_started': {
    batchId: 'b-over',
    review: 2,
    at: '2031-01-02T03:04:05.000Z',
  },
  'pull_request.review_ended': {
    batchId: 'b-over',
    review: 2,
    end: {
      kind: 'done',
      changed: ['src/a.ts'],
      read: ['src/a.ts'],
      items: [],
      files: [{ path: 'src/a.ts', read: true }],
      runs: [{ command: 'npm test', result: 'passed', notShown: true }],
      problems: [],
      notDone: [],
      rules: [],
    },
    at: '2031-01-02T03:04:05.000Z',
  },
  'effect.applied': { key: '["b-over","brew",2,"pull_request"]', result: { number: 9 } },
  'order.paused': {
    order: { issue: 5 },
    by: 'grace',
    via: 'dashboard',
    why: 'a release freeze',
    stopAt: '2031-01-02T03:04:05.000Z',
    zone: 'Europe/Brussels',
  },
  'order.continued': { order: { issue: 5 }, by: 'grace', via: 'dashboard' },
  'wind_down.started': { by: 'grace', via: 'dashboard' },
  'wind_down.ended': {},
  'step.rescheduled': {
    batchId: 'b-over',
    stepId: 'taste',
    attempt: 2,
    deadlineAt: '2031-01-02T03:04:05.000Z',
  },
};
const overridesOf: Readonly<Record<string, object>> = overrides;

const without = (value: object, keys: string[]): unknown =>
  Object.fromEntries(Object.entries(value).filter(([name]) => !keys.includes(name)));

const parsed = (value: unknown) => {
  const result = Event.safeParse(value);
  assert.ok(result.success, `rejected: ${String(result.error)}`);
  return result.data;
};

/** Whether `a` and `b` hold the same object or array at the same place. */
const sharesObject = (a: unknown, b: unknown): boolean => {
  if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) return false;
  if (a === b) return true;
  const inB = new Map(Object.entries(b));
  return Object.entries(a).some(([key, value]) => sharesObject(value, inB.get(key)));
};

describe('event builders', () => {
  for (const [type, builder] of Object.entries(eventBuilders)) {
    describe(type, () => {
      it(`builds a ${type} that Event accepts as it is`, () => {
        const built = builder();
        assert.equal(built.type, type);
        assert.deepEqual(parsed(built), built);
      });

      it(`takes the fields of a ${type} that a test sets, and keeps the others`, () => {
        const given = overridesOf[type];
        assert.ok(given, `no overrides for ${type}`);
        const built = builder(given);
        assert.equal(built.type, type);
        assert.deepEqual(parsed(built), built);
        for (const [key, value] of Object.entries(given)) {
          assert.deepEqual(new Map(Object.entries(built)).get(key), value, key);
        }
        assert.deepEqual(
          without(built, Object.keys(given)),
          without(builder(), Object.keys(given)),
        );
      });
    });
  }

  it('gives each call its own objects and arrays, so a test that changes one leaves the next', () => {
    const nested = { list: [1] };
    assert.equal(sharesObject({ a: nested }, { a: nested }), true);
    assert.equal(sharesObject({ a: { list: [1] } }, { a: { list: [1] } }), false);
    for (const [type, builder] of Object.entries(eventBuilders)) {
      assert.equal(sharesObject(builder(), builder()), false, type);
    }
  });

  describe('step.finished', () => {
    it('ends in a succeeded outcome whose output is a done out doc', () => {
      const { outcome } = eventBuilders['step.finished']();
      if (outcome.kind !== 'succeeded') assert.fail(`the outcome is ${outcome.kind}`);
      const outDoc = OutDocFrontmatter.safeParse(outcome.output);
      assert.ok(outDoc.success, `rejected: ${String(outDoc.error)}`);
      assert.equal(outDoc.data.status, 'done');
    });

    it('takes an outcome of each kind', () => {
      const outcomes: StepOutcome[] = [
        {
          kind: 'succeeded',
          output: { status: 'done', summary: 'Nothing to do', assumptions: [] },
        },
        { kind: 'failed', retryable: false, reason: 'the check failed' },
        {
          kind: 'needs_input',
          questions: [
            { q: 'Ship it?', options: ['yes', 'no'], recommended: 'yes', whyBlocking: 'x' },
          ],
        },
        { kind: 'cancelled' },
      ];
      for (const outcome of outcomes) {
        const built = eventBuilders['step.finished']({ outcome });
        assert.deepEqual(built.outcome, outcome);
        assert.deepEqual(parsed(built), built);
      }
    });
  });

  describe('batch.recipe_chosen by source', () => {
    it('builds the label’s choice by default', () => {
      const built = eventBuilders['batch.recipe_chosen']();
      assert.equal(built.source, 'label');
      assert.deepEqual(parsed(built), built);
    });

    it('builds a label’s choice with no by or via', () => {
      const built = recipeChosenBy.label();
      assert.equal(built.source, 'label');
      assert.equal('by' in built, false);
      assert.equal('via' in built, false);
      assert.deepEqual(parsed(built), built);
    });

    it('builds the router’s choice with no by or via', () => {
      const built = recipeChosenBy.router();
      assert.equal(built.source, 'router');
      assert.equal('by' in built, false);
      assert.equal('via' in built, false);
      assert.deepEqual(parsed(built), built);
    });

    it('builds a human’s choice with who chose it and from where', () => {
      const built = recipeChosenBy.human();
      assert.equal(built.source, 'human');
      assert.ok(built.by.length > 0);
      assert.ok(built.via.length > 0);
      assert.deepEqual(parsed(built), built);
    });

    it('takes the recipe and the reason of a label’s choice and of the router’s', () => {
      for (const choose of [recipeChosenBy.label, recipeChosenBy.router]) {
        const built = choose({ batchId: 'b-over', recipe: 'deep-brew', reason: 'a deep change' });
        assert.equal(built.batchId, 'b-over');
        assert.equal(built.recipe, 'deep-brew');
        assert.equal(built.reason, 'a deep change');
        assert.deepEqual(parsed(built), built);
      }
    });

    it('takes who chose, from where, the step that asked and the recipe suggested to a human’s choice', () => {
      const built = recipeChosenBy.human({
        batchId: 'b-over',
        recipe: 'deep-brew',
        by: 'grace',
        via: 'dashboard',
        askedBy: 'innkeep',
        suggested: 'nip',
      });
      assert.equal(built.batchId, 'b-over');
      assert.equal(built.recipe, 'deep-brew');
      assert.equal(built.by, 'grace');
      assert.equal(built.via, 'dashboard');
      assert.equal(built.askedBy, 'innkeep');
      assert.equal(built.suggested, 'nip');
      assert.deepEqual(parsed(built), built);
    });
  });
});

// biome-plugins/event-literal-in-test.grit keeps its own copy of the event types, since a Biome
// plugin cannot read the schema: a new event type the copy misses would pass the lint as a literal.
describe('the lint plugin that refuses an event literal in a test', () => {
  it('names every event type, and no other', () => {
    const file = join(
      import.meta.dirname,
      '..',
      '..',
      'biome-plugins',
      'event-literal-in-test.grit',
    );
    assert.ok(existsSync(file), 'the plugin is missing');
    const types = readFileSync(file, 'utf8').match(/\(\?:([^)]*)\)/)?.[1] ?? '';
    const named = types.split('|').map((type) => type.replaceAll('\\', ''));
    assert.deepEqual([...named].sort(), Object.keys(overrides).sort());
  });
});
