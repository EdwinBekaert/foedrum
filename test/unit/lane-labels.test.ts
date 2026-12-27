// The lane labels of a batch of a Brewery issue: one `foedrum:<lane>` label at a time on its
// issue, set through the ledger by a driver as the status comment is, with a fake of the labels
// host. Nothing reaches GitHub.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { type Driver, type DriverNotice, openDriver } from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { type Batch, fold, type Lane } from '../../src/engine/fold.ts';
import {
  type LaneLabelHost,
  laneLabel,
  laneLabelEffects,
  laneLabels,
} from '../../src/engine/lane-labels.ts';
import { pullRequestKey } from '../../src/engine/pull-request.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { LaneLabelName } from '../../src/schemas/lane-label.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { learnedBatch } from '../helpers/learned-batch.ts';
import {
  checksFinished,
  checksPending,
  failedCheck,
  firstHead,
  heldDraft,
  readyOnTap,
  theirHead,
} from '../helpers/open-pull-request.ts';
import { endedAs } from '../helpers/pull-request-ledger.ts';

const at = '2026-10-23T09:00:00.000Z';
const brewery = 'alice/brewery';
const pr = 'https://github.com/alice/web/pull/12';
const succeeded: Ending = {
  kind: 'succeeded',
  output: { status: 'done', summary: 'Done', assumptions: [] },
};

/** The labels of a repository and of its issues, and the calls that changed them. */
const fakeLabels = () => {
  const created = new Set<string>();
  const onIssue = new Map<string, string[]>();
  const calls: string[] = [];
  const of = (repo: string, issue: number): string[] => {
    const key = `${repo}#${issue}`;
    const labels = onIssue.get(key) ?? [];
    onIssue.set(key, labels);
    return labels;
  };
  const host: LaneLabelHost = {
    labels: async (repo, issue) => {
      calls.push('labels');
      return [...of(repo, issue)];
    },
    createLabel: async (repo, label) => {
      calls.push(`create ${label}`);
      created.add(`${repo} ${label}`);
    },
    addLabel: async (repo, issue, label) => {
      calls.push(`add ${label}`);
      assert.ok(created.has(`${repo} ${label}`), `${label} exists in ${repo} before it is added`);
      of(repo, issue).push(label);
    },
    removeLabel: async (repo, issue, label) => {
      calls.push(`remove ${label}`);
      const labels = of(repo, issue);
      labels.splice(labels.indexOf(label), 1);
    },
  };
  return { host, calls, of };
};

/** Batch `7-1` in `lane`, with `fields`. */
const batch = (lane: Lane, fields: Partial<Batch> = {}): Batch => ({
  id: '7-1',
  issue: 7,
  lane,
  steps: new Map(),
  rewinds: [],
  ...fields,
});
const stuck = (reason: Extract<Lane, { kind: 'stuck' }>['reason']): Lane => ({
  kind: 'stuck',
  reason,
  options: ['retry', 'cancel'],
  remindAt: at,
});
const approval = {
  stepId: 'plan',
  attempt: 1,
  plan: '0123456789abcdef',
  by: 'grace',
  via: 'terminal',
  at,
} as const;

describe('laneLabel', () => {
  it('names one label for each lane, and none for a cancelled batch', () => {
    const lanes: [Lane, string | undefined][] = [
      [{ kind: 'ordered', routeBy: at }, 'foedrum:ordered'],
      [{ kind: 'brewing' }, 'foedrum:brewing'],
      [
        { kind: 'conditioning', on: { kind: 'merge', pullRequest: pr }, remindAt: at },
        'foedrum:conditioning',
      ],
      [
        {
          kind: 'stuck',
          reason: { kind: 'waiting_for_session', stepId: 'plan' },
          options: ['retry'],
          remindAt: at,
        },
        'foedrum:stuck',
      ],
      [{ kind: 'on_tap', pullRequests: [pr] }, 'foedrum:awaiting-merge'],
      [{ kind: 'cancelled', by: 'alice', via: 'terminal' }, undefined],
    ];
    for (const [lane, label] of lanes) assert.equal(laneLabel(batch(lane)), label, lane.kind);
    assert.deepEqual(
      [...laneLabels],
      [
        'foedrum:ordered',
        'foedrum:brewing',
        'foedrum:conditioning',
        'foedrum:awaiting-approval',
        'foedrum:awaiting-answer',
        'foedrum:stuck',
        'foedrum:awaiting-merge',
        'foedrum:sub-orders',
      ],
    );
  });

  it('a Brewing batch no step of which has started keeps the lane label foedrum:brewing, though it reads Ready (ADR 0385): regression test', () => {
    const scheduled = { phase: 'scheduled', attempt: 1, deadlineAt: at } as const;
    const fresh = batch(
      { kind: 'brewing' },
      {
        steps: new Map([['plan', { id: 'plan', inputs: [], attempts: new Map([[1, scheduled]]) }]]),
      },
    );
    assert.equal(laneLabel(fresh), 'foedrum:brewing');
  });

  it('a plan waiting for its review labels its issue foedrum:awaiting-approval', () => {
    const review = stuck({ kind: 'plan_review', stepId: 'plan', attempt: 1 });
    assert.equal(laneLabel(batch(review)), 'foedrum:awaiting-approval');
  });

  it('a question a brewer asked labels its issue foedrum:awaiting-answer', () => {
    const question = {
      q: 'Which flag?',
      options: ['a', 'b'],
      recommended: 'a',
      whyBlocking: 'Both work.',
    };
    const asked = stuck({ kind: 'needs_input', stepId: 'plan', questions: [question] });
    assert.equal(laneLabel(batch(asked)), 'foedrum:awaiting-answer');
  });

  it('a batch Stuck for another reason keeps foedrum:stuck', () => {
    const reasons = [
      { kind: 'waiting_for_session', stepId: 'plan' },
      { kind: 'deadline_passed', stepId: 'plan', deadlineAt: at },
      { kind: 'routing', deadlineAt: at },
    ] as const;
    for (const reason of reasons) {
      assert.equal(laneLabel(batch(stuck(reason))), 'foedrum:stuck', reason.kind);
    }
  });

  it('a batch on tap with an open pull request labels its issue foedrum:awaiting-merge', () => {
    const other = 'https://github.com/alice/lib/pull/3';
    const lane: Lane = { kind: 'on_tap', pullRequests: [pr, other] };
    assert.equal(laneLabel(batch(lane)), 'foedrum:awaiting-merge');
    // One of its two merged: the other still waits for the person.
    const one = batch(lane, { pullRequestEnds: { [pr]: 'merged' } });
    assert.equal(laneLabel(one), 'foedrum:awaiting-merge');
  });

  it('a batch on tap whose pull requests all ended has no lane label', () => {
    const lane: Lane = { kind: 'on_tap', pullRequests: [pr] };
    assert.equal(laneLabel(batch(lane, { pullRequestEnds: { [pr]: 'merged' } })), undefined);
    assert.equal(laneLabel(batch(lane, { pullRequestEnds: { [pr]: 'closed' } })), undefined);
  });

  it('a learning batch on tap is labelled foedrum:awaiting-merge until every pull request its write step opened ended', () => {
    const other = 'https://github.com/alice/lib/pull/3';
    const events = learnedBatch('7-1', 7, [pr, other]);
    const labelAfter = (...more: Event[]) => {
      const learned = fold([...events, ...more]).batches.get('7-1') ?? assert.fail('no batch');
      return laneLabel(learned);
    };
    const merged = endedAs('7-1', pr, 'merged', at);
    assert.equal(labelAfter(), 'foedrum:awaiting-merge');
    // One of its two merged: the other still waits for the person.
    assert.equal(labelAfter(merged), 'foedrum:awaiting-merge');
    assert.equal(labelAfter(merged, endedAs('7-1', other, 'closed', at)), undefined);
  });

  it('a split order on tap labels its issue foedrum:sub-orders', () => {
    const approved = batch({ kind: 'on_tap', pullRequests: [] }, { approval });
    assert.equal(laneLabel(approved), 'foedrum:sub-orders');
  });

  it("a rack batch on tap after its gate's approval has no lane label: it has no sub-orders (ADR 0383)", () => {
    const gate = { ...approval, stepId: 'approval' };
    const steps: Batch['steps'] = new Map([
      [
        'approval',
        {
          id: 'approval',
          inputs: [],
          attempts: new Map([
            [
              1,
              {
                phase: 'finished',
                finishedAt: '2026-10-15T12:00:00.000Z',
                startedAt: '2026-10-15T12:00:00.000Z',
                attempt: 1,
                deadlineAt: at,
                outcome: { kind: 'succeeded', output: { gate: 'human' } },
              },
            ],
          ]),
        },
      ],
    ]);
    const racked = batch({ kind: 'on_tap', pullRequests: [] }, { approval: gate, steps });
    assert.equal(laneLabel(racked), undefined);
  });

  it('a batch on tap with no pull request and no approved plan has no lane label', () => {
    assert.equal(laneLabel(batch({ kind: 'on_tap', pullRequests: [] })), undefined);
  });

  it('a split order whose sub-orders all merged has no lane label', () => {
    const approved = batch({ kind: 'on_tap', pullRequests: [] }, { approval });
    const other = 'https://github.com/alice/lib/pull/3';
    const merged = [
      { subOrder: 16, repo: 'alice/web', pullRequest: pr, state: 'merged' },
      { subOrder: 15, repo: 'alice/lib', pullRequest: other, state: 'merged' },
    ] as const;
    assert.equal(laneLabel(approved, merged), undefined);
    // One still open: the sub-orders brew on.
    const open = [merged[0], { ...merged[1], state: 'open' }] as const;
    assert.equal(laneLabel(approved, open), 'foedrum:sub-orders');
  });
});

describe('the lane label of a pull request that is not ready to merge (#2263)', () => {
  /** The labels of the issue of `b1`, which had `before`, once the effects ran over `events`. */
  const relabelled = async (events: readonly Event[], before: LaneLabelName): Promise<string[]> => {
    const labels = fakeLabels();
    labels.of(brewery, 100).push(before);
    const effects = laneLabelEffects({ brewery, host: labels.host });
    const recorded = eventBuilders['effect.applied']({
      key: effectKey.encode({ batchId: 'b1', effect: 'label.1' }),
      result: { label: before },
    });
    for (const key of effects.due(fold([...events, recorded]), 'b1')) {
      await effects.target.apply(effectKey.encode(key));
    }
    return labels.of(brewery, 100);
  };
  const assertNoMergeLabel = async (events: readonly Event[]): Promise<void> => {
    const labels = await relabelled(events, 'foedrum:awaiting-merge');
    assert.ok(!labels.includes('foedrum:awaiting-merge'), labels.join(' '));
  };

  it('takes foedrum:awaiting-merge off once a re-run fails the checks of its head', async () => {
    await assertNoMergeLabel([...readyOnTap(), checksFinished('b1', firstHead, [failedCheck])]);
  });

  it('takes foedrum:awaiting-merge off one a person made a draft', async () => {
    await assertNoMergeLabel(heldDraft());
  });

  it('takes foedrum:awaiting-merge off while checks run on a head someone else pushed', async () => {
    await assertNoMergeLabel([...readyOnTap(), checksPending('b1', theirHead)]);
  });

  it('labels a followed pull request whose merge brief is current foedrum:awaiting-merge', async () => {
    assert.deepEqual(await relabelled(readyOnTap(), 'foedrum:brewing'), ['foedrum:awaiting-merge']);
  });
});

describe('laneLabelEffects', () => {
  const recipes = fakeRecipes({ nip: fakeRecipe({ steps: ['plan'], pullRequests: [pr] }) });
  let store: EventStore;
  let log: CommandLog;
  let labels: ReturnType<typeof fakeLabels>;
  let notices: DriverNotice[];
  const drivers: Driver[] = [];
  const now = new Date(at);

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    labels = fakeLabels();
    notices = [];
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  const open = async (): Promise<Driver> => {
    const driver = await openDriver({
      store,
      runner: { start: () => assert.fail('no attempt starts'), progress: () => undefined },
      recipes,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      effects: laneLabelEffects({ brewery, host: labels.host }),
      report: (notice) => notices.push(notice),
    });
    drivers.push(driver);
    return driver;
  };
  const issue = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = log.issue(command, now);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  const order = (): void => issue({ kind: 'order', batchId: '7-1', order: { issue: 7 } });
  const brew = (): void => {
    issue({ kind: 'route', batchId: '7-1', recipe: 'nip', reason: 'label', source: 'label' });
    issue({
      kind: 'record',
      event: eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: '7-1',
        stepId: 'plan',
        attempt: 1,
      }),
    });
  };
  const finish = (): void =>
    issue({ kind: 'finish', batchId: '7-1', stepId: 'plan', attempt: 1, ending: succeeded });
  const revision = (n: number) => store.findEffect({ batchId: '7-1', effect: `label.${n}` });

  it("labels the order's issue with its lane, made in the Brewery first when missing", async () => {
    order();
    const driver = await open();
    await driver.tick();
    assert.deepEqual(labels.of(brewery, 7), ['foedrum:ordered']);
    assert.ok(labels.calls.includes('create foedrum:ordered'));
    assert.deepEqual(revision(1), { result: { label: 'foedrum:ordered' } });
    assert.deepEqual(notices, []);
  });

  it('keeps one lane label at a time as the batch moves, and leaves other labels alone', async () => {
    order();
    labels.of(brewery, 7).push('recipe:nip');
    const driver = await open();
    await driver.tick();
    brew();
    await driver.tick();
    assert.deepEqual(labels.of(brewery, 7), ['recipe:nip', 'foedrum:brewing']);
    assert.deepEqual(revision(2), { result: { label: 'foedrum:brewing' } });
    finish();
    await driver.tick();
    assert.deepEqual(labels.of(brewery, 7), ['recipe:nip', 'foedrum:awaiting-merge']);
    assert.deepEqual(driver.held(), [], 'the batch is let go once its label shows it on tap');
  });

  it('takes the lane label off a cancelled batch', async () => {
    order();
    const driver = await open();
    await driver.tick();
    issue({ kind: 'cancel', batchId: '7-1', by: 'alice', via: 'terminal' });
    await driver.tick();
    assert.deepEqual(labels.of(brewery, 7), []);
    assert.deepEqual(revision(2), { result: { label: null } });
  });

  it('changes nothing while the lane stays the same', async () => {
    order();
    const driver = await open();
    await driver.tick();
    const calls = labels.calls.length;
    await driver.tick();
    assert.equal(labels.calls.length, calls);
    assert.equal(revision(2), undefined);
  });

  it('finds a label a run before set and was killed before it recorded, and sets nothing again', async () => {
    order();
    labels.of(brewery, 7).push('foedrum:ordered');
    const driver = await open();
    await driver.tick();
    assert.deepEqual(revision(1), { result: { label: 'foedrum:ordered' } });
    // Found by its one read: apply, which reads again, never ran.
    assert.deepEqual(labels.calls, ['labels']);
  });

  it('takes off a lane label a run before left when it was killed between adding and removing', async () => {
    order();
    const driver = await open();
    await driver.tick();
    // The killed run added brewing and never took ordered off, nor recorded the revision.
    labels.of(brewery, 7).push('foedrum:brewing');
    brew();
    labels.calls.length = 0;
    await driver.tick();
    assert.deepEqual(labels.of(brewery, 7), ['foedrum:brewing']);
    assert.deepEqual(
      labels.calls.filter((call) => call !== 'labels'),
      ['remove foedrum:ordered'],
    );
    assert.deepEqual(revision(2), { result: { label: 'foedrum:brewing' } });
  });

  it('reads lane labels without case, as GitHub does', async () => {
    order();
    labels.of(brewery, 7).push('Foedrum:Ordered');
    const driver = await open();
    await driver.tick();
    assert.deepEqual(revision(1), { result: { label: 'foedrum:ordered' } });
    assert.deepEqual(
      labels.calls.filter((call) => call !== 'labels'),
      [],
    );
    brew();
    await driver.tick();
    assert.deepEqual(labels.of(brewery, 7), ['foedrum:brewing']);
  });

  it('labels an issue by its latest batch only, never by one it was ordered as before', async () => {
    // 7-1 went on tap before any driver labelled it; the issue was ordered again and cancelled.
    order();
    brew();
    finish();
    issue({ kind: 'order', batchId: '7-2', order: { issue: 7 } });
    issue({ kind: 'cancel', batchId: '7-2', by: 'alice', via: 'terminal' });
    const driver = await open();
    await driver.tick();
    assert.deepEqual(labels.of(brewery, 7), []);
    assert.equal(revision(1), undefined);
    // Cancelled before its first label, 7-2 has none due either.
    assert.equal(store.findEffect({ batchId: '7-2', effect: 'label.1' }), undefined);
  });

  it('a lane change takes the retired foedrum:on-tap off the issue', async () => {
    // An older Foedrum left foedrum:on-tap on the issue of a batch on tap, and recorded it.
    order();
    brew();
    finish();
    store.withTransaction((tx) =>
      tx.recordEffect({ batchId: '7-1', effect: 'label.1' }, { label: 'foedrum:on-tap' }),
    );
    labels.of(brewery, 7).push('foedrum:on-tap');
    const driver = await open();
    await driver.tick();
    // Still on tap: the issue keeps the label it has, and no revision is written on upgrade.
    assert.deepEqual(labels.of(brewery, 7), ['foedrum:on-tap']);
    assert.equal(revision(2), undefined);
    store.withTransaction((tx) =>
      tx.append(
        eventBuilders['batch.stuck']({
          at: '2026-10-15T12:00:00.000Z',
          batchId: '7-1',
          reason: { kind: 'deadline_passed', stepId: 'plan', deadlineAt: at },
          options: ['retry', 'cancel'],
          remindAt: at,
        }),
      ),
    );
    await driver.tick();
    assert.deepEqual(labels.of(brewery, 7), ['foedrum:stuck']);
    assert.ok(labels.calls.includes('remove foedrum:on-tap'));
    assert.deepEqual(revision(2), { result: { label: 'foedrum:stuck' } });
  });

  describe('a claimed target issue (ADR 0144)', () => {
    const order = { issue: 3, repo: 'alice/web' };
    /** The ledger records that `batchId` opened the Brewery issue #20 as its order. */
    const opened = (batchId: string): void =>
      store.withTransaction((tx) => tx.recordEffect({ batchId, effect: 'order.issue' }, 20));
    const untouched = (): void => {
      // Neither the Brewery issue with the target issue's number nor the target issue itself.
      assert.deepEqual(labels.of(brewery, 3), []);
      assert.deepEqual(labels.of('alice/web', 3), []);
    };

    it('labels its Brewery issue with each lane once the batch records it, and nothing before', async () => {
      issue({ kind: 'order', batchId: 'web-3', order });
      const driver = await open();
      await driver.tick();
      assert.deepEqual(labels.calls, [], 'no Brewery issue yet');
      opened('web-3');
      await driver.tick();
      assert.deepEqual(labels.of(brewery, 20), ['foedrum:ordered']);
      issue({ kind: 'route', batchId: 'web-3', recipe: 'nip', reason: 'label', source: 'label' });
      issue({
        kind: 'record',
        event: eventBuilders['step.started']({
          at: '2026-10-15T12:00:00.000Z',
          batchId: 'web-3',
          stepId: 'plan',
          attempt: 1,
        }),
      });
      await driver.tick();
      assert.deepEqual(labels.of(brewery, 20), ['foedrum:brewing']);
      issue({ kind: 'finish', batchId: 'web-3', stepId: 'plan', attempt: 1, ending: succeeded });
      await driver.tick();
      assert.deepEqual(labels.of(brewery, 20), ['foedrum:awaiting-merge']);
      untouched();
      assert.deepEqual(notices, []);
    });

    it('lets only the latest batch of the issue label the Brewery issue they share', async () => {
      issue({ kind: 'order', batchId: 'web-3', order });
      opened('web-3');
      const driver = await open();
      await driver.tick();
      assert.deepEqual(labels.of(brewery, 20), ['foedrum:ordered']);
      issue({ kind: 'cancel', batchId: 'web-3', by: 'alice', via: 'terminal' });
      // Ordered again: web-3's release is the claim effects', which this driver does not apply.
      store.withTransaction((tx) =>
        tx.append(
          eventBuilders['batch.ordered']({
            batchId: 'web-3-2',
            order,
            routeBy: '2026-10-23T10:00:00.000Z',
          }),
        ),
      );
      await driver.tick();
      // web-3's revision that would take the label off is never due: web-3-2 brews there now.
      assert.equal(store.findEffect({ batchId: 'web-3', effect: 'label.2' }), undefined);
      assert.deepEqual(store.findEffect({ batchId: 'web-3-2', effect: 'label.1' }), {
        result: { label: 'foedrum:ordered' },
      });
      assert.deepEqual(labels.of(brewery, 20), ['foedrum:ordered']);
      untouched();
    });
  });
});

describe('the lane label of a split order, through its effects (ADR 0293, ADR 0316)', () => {
  const routeBy = '2026-11-01T13:00:00.000Z';
  const lib = 'https://github.com/acme/lib/pull/8';
  const web = 'https://github.com/acme/web/pull/31';
  const subOrder = (id: string, repo: string) => ({
    id,
    title: `Build ${id}`,
    repo,
    size: { lines: 200, mechanism: 'one module' },
    doneWhen: ['its test passes'],
    touches: [{ path: 'src/index.ts' }],
    dependencies: [],
    recipe: 'tdd',
    why: 'a test can pin it',
    ready: true,
  });
  /** Order #1, planned by 1-1, approved and split into #2 in acme/lib and #3 in acme/web. */
  const split: Event[] = [
    eventBuilders['batch.ordered']({ batchId: '1-1', order: { issue: 1 }, routeBy }),
    recipeChosenBy.label({ batchId: '1-1', recipe: 'mash', reason: 'label', source: 'label' }),
    eventBuilders['step.scheduled']({
      batchId: '1-1',
      stepId: 'plan',
      attempt: 1,
      deadlineAt: routeBy,
    }),
    eventBuilders['step.started']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: '1-1',
      stepId: 'plan',
      attempt: 1,
    }),
    eventBuilders['step.finished']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: '1-1',
      stepId: 'plan',
      attempt: 1,
      outcome: {
        kind: 'succeeded',
        output: {
          status: 'done',
          summary: 'A plan',
          assumptions: [],
          subOrders: [subOrder('lib', 'acme/lib'), subOrder('web', 'acme/web')],
        },
      },
    }),
    eventBuilders['order.decomposed']({
      batchId: '1-1',
      subOrders: [
        { issue: 2, repo: 'acme/lib', entry: 'lib' },
        { issue: 3, repo: 'acme/web', entry: 'web' },
      ],
      dependencies: [],
      plan: { stepId: 'plan', attempt: 1 },
    }),
    eventBuilders['batch.approved']({
      batchId: '1-1',
      stepId: 'plan',
      attempt: 1,
      plan: '0123456789abcdef',
      by: 'grace',
      via: 'terminal',
      at,
    }),
    eventBuilders['batch.on_tap']({ batchId: '1-1', pullRequests: [] }),
    // Its label so far, as a driver left it.
    eventBuilders['effect.applied']({
      key: effectKey.encode({ batchId: '1-1', effect: 'label.1' }),
      result: { label: 'foedrum:sub-orders' },
    }),
  ];
  /** Sub-order `issue`'s batch on tap with `url`, and the pull request merged. */
  const merged = (issue: number, url: string): Event[] => [
    eventBuilders['batch.ordered']({
      batchId: `${issue}-1`,
      order: { issue },
      parentBatchId: '1-1',
      routeBy,
    }),
    eventBuilders['effect.applied']({
      key: effectKey.encode(pullRequestKey(`${issue}-1`)),
      result: url,
    }),
    eventBuilders['batch.on_tap']({ batchId: `${issue}-1`, pullRequests: [url] }),
    eventBuilders['pull_request.ended']({
      batchId: `${issue}-1`,
      pullRequest: url,
      state: 'merged',
    }),
  ];
  /** The label the next revision of 1-1 leaves, or none due. */
  const next = async (events: readonly Event[]) => {
    const labels = fakeLabels();
    const effects = laneLabelEffects({ brewery: 'alice/brewery', host: labels.host });
    const [key] = effects.due(fold(events), '1-1');
    return key === undefined ? undefined : effects.target.apply(effectKey.encode(key));
  };

  it('takes foedrum:sub-orders off once every sub-order merged: regression test', async () => {
    assert.deepEqual(await next([...split, ...merged(2, lib), ...merged(3, web)]), { label: null });
  });

  it('keeps foedrum:sub-orders while a sub-order has not merged: regression test', async () => {
    assert.equal(await next([...split, ...merged(2, lib)]), undefined);
  });

  describe("on a claimed order's Brewery issue (ADR 0144)", () => {
    /** The same plan, brewed by 1-1 as the claimed acme/web#1, whose order is the Brewery issue #20. */
    const claimed: Event[] = [
      eventBuilders['batch.ordered']({
        batchId: '1-1',
        order: { issue: 1, repo: 'acme/web' },
        routeBy,
      }),
      eventBuilders['effect.applied']({
        key: effectKey.encode({ batchId: '1-1', effect: 'order.issue' }),
        result: 20,
      }),
      ...split.slice(1),
    ];

    it("takes foedrum:sub-orders off a claimed order's Brewery issue once every sub-order merged", async () => {
      assert.deepEqual(await next([...claimed, ...merged(2, lib), ...merged(3, web)]), {
        label: null,
      });
    });

    it("keeps foedrum:sub-orders on a claimed order's Brewery issue while a sub-order has not merged", async () => {
      assert.equal(await next([...claimed, ...merged(2, lib)]), undefined);
    });
  });
});
