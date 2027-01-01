// How `foedrum status` and `foedrum stuck` describe a batch's lane: what it does or waits for.

import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import {
  boardRow,
  describeLane,
  describeState,
  formatOrderStatus,
  formatStatus,
  statusRow,
} from '../../src/cli/status.ts';
import { type Batch, emptyState, fold, type State } from '../../src/engine/fold.ts';
import type { Recipes } from '../../src/engine/recipes.ts';
import type { Event } from '../../src/schemas/events.ts';
import {
  AUTH,
  agentBrewery,
  commandOn,
  keyedAgent,
  machine,
  type Ran,
  wholeAgent,
} from '../helpers/agent-checks.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import {
  baseChecked,
  baseTip,
  checksFinished,
  checksPending,
  failedCheck,
  firstHead,
  fixPullRequest,
  heldDraft,
  openedOnTap,
  passedCheck,
  readyOnTap,
  theirHead,
} from '../helpers/open-pull-request.ts';

describe('foedrum status of a pull request that is not ready to merge (#2263)', () => {
  /** The detail cell of the row of `b1` after `events`. */
  const detailOf = (events: readonly Event[], recipes?: Recipes): string => {
    const state = fold(events);
    const batch = state.batches.get('b1') ?? assert.fail('no batch b1');
    const loaded = recipes === undefined ? undefined : () => recipes;
    return statusRow(state, batch, new Map(), undefined, undefined, loaded)[3] ?? '';
  };
  /** Says no merge, names the pull request, and matches `waitsFor`. */
  const assertWaits = (events: readonly Event[], waitsFor: RegExp): void => {
    const detail = detailOf(events);
    assert.doesNotMatch(detail, /merge a pull request/);
    assert.ok(detail.includes(fixPullRequest), detail);
    assert.match(detail.replaceAll(fixPullRequest, ''), waitsFor);
  };
  const review = eventBuilders['pull_request.reviews_read']({
    batchId: 'b1',
    pullRequest: fixPullRequest,
    reviews: [{ id: 81, by: 'ann', body: 'Name the flag.', comments: [] }],
  });

  it('says it waits for checks while they run', () => {
    assertWaits([...openedOnTap(), checksPending('b1', firstHead)], /check/i);
  });

  it('says it waits for checks once a re-run fails the head its merge brief was for', () => {
    assertWaits([...readyOnTap(), checksFinished('b1', firstHead, [failedCheck])], /check/i);
  });

  it('says it waits for a check once the merged tree of its head fails', () => {
    assertWaits([...readyOnTap(), baseChecked('b1', firstHead)], /check|merged tree/i);
  });

  it('says it is a draft a person holds, although its merge brief is current', () => {
    assertWaits(heldDraft(), /draft/i);
  });

  it('says it is not to merge while a review has to start a fix round', () => {
    assertWaits([...readyOnTap(), review], /review|draft|fix/i);
  });

  it('says it waits for checks while those on a head someone else pushed run', () => {
    assertWaits([...readyOnTap(), checksPending('b1', theirHead)], /check/i);
  });

  it('says no merge once a base check finds a push whose checks are not read yet', () => {
    const moved = baseChecked('b1', firstHead, baseTip, { branchMoved: theirHead });
    assertWaits([...readyOnTap(), moved], /check|push|hand/i);
  });

  it('says to merge a followed pull request whose merge brief is current', () => {
    assert.equal(detailOf(readyOnTap()), `merge a pull request: ${fixPullRequest}`);
  });

  it('says to merge one someone else pushed to once the checks of their head pass', () => {
    const theirs = checksFinished('b1', theirHead, [passedCheck]);
    assert.equal(detailOf([...readyOnTap(), theirs]), `merge a pull request: ${fixPullRequest}`);
  });

  it('says to merge one a review asks a fix of, which its recipe has no way back to brew', () => {
    const recipes = fakeRecipes({ ale: fakeRecipe({ steps: ['plan'], pullRequests: [] }) });
    assert.equal(
      detailOf([...readyOnTap(), review], recipes),
      `merge a pull request: ${fixPullRequest}`,
    );
  });

  it('says on the watch board too that it waits for checks, not for a merge', () => {
    const state = fold([...openedOnTap(), checksPending('b1', firstHead)]);
    const batch = state.batches.get('b1') ?? assert.fail('no batch b1');
    const [, short] = boardRow(state, batch, new Date('2026-10-15T12:00:00.000Z')).cells;
    assert.doesNotMatch(short, /merge a pull request/);
    assert.match(short, /check/i);
  });
});

describe('describeLane', () => {
  it('names the failed checks first, then which pull request failed them, on which head, after how many rounds (ADR 0219, ADR 0467)', () => {
    const batch: Batch = {
      id: '12-1',
      issue: 12,
      steps: new Map(),
      rewinds: [],
      lane: {
        kind: 'stuck',
        reason: {
          kind: 'pull_request_failed',
          stepId: 'open-pull-request',
          pullRequest: 'https://github.com/acme/api/pull/12',
          head: 'c'.repeat(40),
          rounds: 2,
          failed: [{ name: 'ci / test', conclusion: 'failure' }],
          more: 0,
        },
        options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
        remindAt: '2026-10-17T12:00:00.000Z',
      },
    };
    assert.deepStrictEqual(describeLane(batch, '12'), {
      lane: 'stuck',
      detail: `ci / test (failure) failed for https://github.com/acme/api/pull/12 on ${'c'.repeat(40)}, at open-pull-request after 2 rounds; reminder 2026-10-17 12:00 UTC`,
    });
  });

  it('names each failed check with its conclusion, and how many more failed', () => {
    const batch: Batch = {
      id: '12-1',
      issue: 12,
      steps: new Map(),
      rewinds: [],
      lane: {
        kind: 'stuck',
        reason: {
          kind: 'pull_request_failed',
          stepId: 'open-pull-request',
          pullRequest: 'https://github.com/acme/api/pull/12',
          head: 'c'.repeat(40),
          rounds: 1,
          failed: [
            { name: 'ci / test', conclusion: 'failure' },
            { name: 'ci / lint', conclusion: 'timed_out' },
          ],
          more: 3,
        },
        options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
        remindAt: '2026-10-17T12:00:00.000Z',
      },
    };
    assert.deepStrictEqual(describeLane(batch, '12'), {
      lane: 'stuck',
      detail: `ci / test (failure), ci / lint (timed_out), and 3 more failed for https://github.com/acme/api/pull/12 on ${'c'.repeat(40)}, at open-pull-request after 1 round; reminder 2026-10-17 12:00 UTC`,
    });
  });

  it('says which reviews asked for changes past the rounds, and how many more (ADR 0382): regression test', () => {
    const batch: Batch = {
      id: '12-1',
      issue: 12,
      steps: new Map(),
      rewinds: [],
      lane: {
        kind: 'stuck',
        reason: {
          kind: 'pull_request_failed',
          stepId: 'open-pull-request',
          pullRequest: 'https://github.com/acme/api/pull/12',
          head: 'c'.repeat(40),
          rounds: 2,
          failed: [],
          more: 0,
          cause: { kind: 'review', reviews: [{ id: 81, by: 'ada' }], more: 2 },
        },
        options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
        remindAt: '2026-10-17T12:00:00.000Z',
      },
    };
    assert.deepStrictEqual(describeLane(batch, '12'), {
      lane: 'stuck',
      detail: `https://github.com/acme/api/pull/12 got changes asked for on ${'c'.repeat(40)} at open-pull-request after 2 rounds: review 81 by ada, and 2 more; reminder 2026-10-17 12:00 UTC`,
    });
  });

  it('says which pull request fails its checks on the merged tree, with which base and check (ADR 0226)', () => {
    const batch: Batch = {
      id: '12-1',
      issue: 12,
      steps: new Map(),
      rewinds: [],
      lane: {
        kind: 'stuck',
        reason: {
          kind: 'pull_request_failed',
          stepId: 'open-pull-request',
          pullRequest: 'https://github.com/acme/api/pull/12',
          head: 'c'.repeat(40),
          rounds: 1,
          failed: [],
          more: 0,
          cause: {
            kind: 'merged_check',
            branch: 'main',
            tip: 'e'.repeat(40),
            check: 'the check "test" (npm test)',
          },
        },
        options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
        remindAt: '2026-10-17T12:00:00.000Z',
      },
    };
    assert.deepStrictEqual(describeLane(batch, '12'), {
      lane: 'stuck',
      detail: `https://github.com/acme/api/pull/12 fails its checks on the merged tree with main at ${'e'.repeat(40)}: the check "test" (npm test), at open-pull-request after 1 round; reminder 2026-10-17 12:00 UTC`,
    });
  });

  it('says which pull request conflicts with its base, at which tip and in which files (ADR 0244)', () => {
    const batch: Batch = {
      id: '12-1',
      issue: 12,
      steps: new Map(),
      rewinds: [],
      lane: {
        kind: 'stuck',
        reason: {
          kind: 'pull_request_failed',
          stepId: 'open-pull-request',
          pullRequest: 'https://github.com/acme/api/pull/12',
          head: 'c'.repeat(40),
          rounds: 2,
          failed: [],
          more: 0,
          cause: {
            kind: 'conflict',
            branch: 'main',
            tip: 'e'.repeat(40),
            files: ['src/a.ts', 'logo.png'],
          },
        },
        options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
        remindAt: '2026-10-17T12:00:00.000Z',
      },
    };
    assert.deepStrictEqual(describeLane(batch, '12'), {
      lane: 'stuck',
      detail: `https://github.com/acme/api/pull/12 conflicts with main at ${'e'.repeat(40)} in src/a.ts, logo.png, at open-pull-request after 2 rounds; reminder 2026-10-17 12:00 UTC`,
    });
  });
});

describe('foedrum status of a batch on tap, by how its pull requests ended', () => {
  const first = 'https://github.com/acme/api/pull/7';
  const second = 'https://github.com/acme/api/pull/8';
  const onTap = (pullRequests: string[], ends?: Record<string, 'merged' | 'closed'>): Batch => ({
    id: '7-1',
    issue: 7,
    steps: new Map(),
    rewinds: [],
    lane: { kind: 'on_tap', pullRequests },
    ...(ends === undefined ? {} : { pullRequestEnds: ends }),
  });
  const stateOf = (batch: Batch): State => ({
    ...emptyState,
    batches: new Map([[batch.id, batch]]),
  });
  /** The detail cell of the batch's row, whose layout is id, order, state, detail. */
  const detailOf = (batch: Batch): string => statusRow(stateOf(batch), batch)[3] ?? '';

  it('foedrum status of a batch whose pull request merged says so', () => {
    const batch = onTap([first], { [first]: 'merged' });
    const text = formatStatus(
      stateOf(batch),
      [],
      new Map(),
      [],
      undefined,
      undefined,
      undefined,
      true,
    );
    const row = text.split('\n').find((line) => line.includes('7-1')) ?? '';
    assert.match(row, /^ {2}7-1 +#7 +done +/);
    assert.ok(row.includes(first), row);
    assert.match(row, /\bmerged\b/);
  });

  it('keeps the four cells of the row, the state done, and the link', () => {
    const batch = onTap([first], { [first]: 'merged' });
    const row = statusRow(stateOf(batch), batch);
    assert.equal(row.length, 4);
    assert.deepStrictEqual(row.slice(0, 3), ['7-1', '#7', 'done']);
    assert.ok(row[3]?.includes(first), row[3]);
    assert.match(row[3] ?? '', /\bmerged\b/);
  });

  it('says a pull request closed without merging is closed, and not merged', () => {
    const detail = detailOf(onTap([first], { [first]: 'closed' }));
    assert.ok(detail.includes(first), detail);
    assert.match(detail, /\bclosed\b/);
    assert.doesNotMatch(detail, /\bmerged\b/);
  });

  it('says a pull request with no end waits for you to merge it', () => {
    const detail = detailOf(onTap([first]));
    assert.ok(detail.includes(first), detail);
    assert.match(detail, /^merge a pull request: /);
    assert.doesNotMatch(detail, /\b(merged|closed|done)\b/i);
  });

  it('says how each pull request ended, before its own link', () => {
    const detail = detailOf(onTap([first, second], { [first]: 'closed', [second]: 'merged' }));
    assert.equal(detail, `merged: ${second}; closed without merging: ${first}`);
  });

  it('says of a batch with one pull request merged and one still open which is which, and not that it is done', () => {
    const detail = detailOf(onTap([first, second], { [first]: 'merged' }));
    assert.equal(detail, `merge a pull request: ${second}; merged: ${first}`);
    assert.doesNotMatch(detail, /\bdone\b/i);
  });

  it('says it in the board of an order too', () => {
    const batch = onTap([first], { [first]: 'merged' });
    const text = formatOrderStatus(stateOf(batch), [batch], new Map());
    const row = text.split('\n').find((line) => line.includes('7-1')) ?? '';
    assert.match(row, /^ {2}7-1 +#7 +done +/);
    assert.match(row, /\bmerged\b/);
  });

  it('keeps the pull request’s link, waiting for you, of a batch whose pull request has not ended', () => {
    assert.deepStrictEqual(describeLane(onTap([first]), '7'), { lane: 'on tap', detail: first });
    const open = onTap([first]);
    const row = statusRow(stateOf(open), open);
    assert.deepStrictEqual(row.slice(0, 3), ['7-1', '#7', 'waiting for you']);
    assert.equal(row[3], `merge a pull request: ${first}`);
  });

  it('says a plan a person signed off with no pull request, with no person and no surface', () => {
    const approval = {
      stepId: 'plan',
      attempt: 1,
      plan: 'a'.repeat(64),
      by: 'ada',
      via: 'terminal',
      at: '2026-11-06T10:00:00.000Z',
    } as const;
    const batch: Batch = { ...onTap([]), approval };
    assert.deepStrictEqual(describeLane(batch, '7'), {
      lane: 'on tap',
      detail: 'plan approved',
    });
  });

  it('names the agent only in what a plan signed off with --as says: no person and no surface', () => {
    const approval = {
      stepId: 'plan',
      attempt: 1,
      plan: 'a'.repeat(64),
      by: 'ada as foedrum-consultant',
      via: 'terminal',
      at: '2026-11-06T10:00:00.000Z',
    } as const;
    const batch: Batch = { ...onTap([]), approval };
    assert.deepStrictEqual(describeLane(batch, '7'), {
      lane: 'on tap',
      detail: 'plan approved by foedrum-consultant',
    });
  });

  it('says a batch on tap that has no pull request is done with none', () => {
    const batch = onTap([]);
    assert.deepStrictEqual(statusRow(stateOf(batch), batch), [
      '7-1',
      '#7',
      'done',
      'no pull request',
    ]);
  });
});

describe('foedrum status shows a time as a person reads it (ADR 0386)', () => {
  const batch = (lane: Batch['lane']): Batch => ({
    id: '12-1',
    issue: 12,
    steps: new Map(),
    rewinds: [],
    lane,
  });

  it('foedrum status shows a routing time without milliseconds or a T', () => {
    const ordered = batch({ kind: 'ordered', routeBy: '2026-11-12T13:36:00.098Z' });
    assert.equal(describeLane(ordered, '12').detail, 'to be routed by 2026-11-12 13:36 UTC');
  });

  it('foedrum status shows a reminder time without milliseconds or a T', () => {
    const waiting = batch({
      kind: 'conditioning',
      on: { kind: 'merge', pullRequest: 'https://github.com/acme/api/pull/12' },
      remindAt: '2026-11-14T09:05:42.517Z',
    });
    assert.equal(
      describeLane(waiting, '12').detail,
      'waiting for the merge of https://github.com/acme/api/pull/12; reminder 2026-11-14 09:05 UTC',
    );
  });

  it("foedrum status shows a stopped batch's one line, with no reminder time to show raw, and where the rest is", () => {
    const stopped = batch({
      kind: 'stuck',
      reason: { kind: 'stopped', stepId: 'plan', by: 'ann', via: 'terminal' },
      options: ['retry', 'cancel'],
      remindAt: '2026-11-14T09:05:42.517Z',
    });
    const state: State = { ...emptyState, batches: new Map([[stopped.id, stopped]]) };
    const { detail } = describeState(state, stopped);
    assert.ok(detail.endsWith('stopped at plan (foedrum stuck)'), detail);
    assert.ok(!detail.includes('reminder') && !detail.includes('.517Z'), detail);
  });

  it('foedrum status names the agent only in a stopped batch typed with --as', () => {
    const stopped = batch({
      kind: 'stuck',
      reason: {
        kind: 'stopped',
        stepId: 'plan',
        by: 'ann as foedrum-consultant',
        via: 'terminal',
        why: 'lunch',
      },
      options: ['retry', 'cancel'],
      remindAt: '2026-11-14T09:05:42.517Z',
    });
    const state: State = { ...emptyState, batches: new Map([[stopped.id, stopped]]) };
    const { detail } = describeState(state, stopped);
    assert.ok(
      detail.endsWith('stopped at plan by foedrum-consultant: lunch (foedrum stuck)'),
      detail,
    );
    assert.doesNotMatch(detail, /\bann\b|\bvia\b/);
  });
});

describe('foedrum status lists the open batches, and every batch with --all', () => {
  const pullRequest = 'https://github.com/acme/api/pull/7';
  const batchOf = (id: string, lane: Batch['lane'], fields: Partial<Batch> = {}): Batch => ({
    id,
    issue: Number.parseInt(id, 10),
    steps: new Map(),
    rewinds: [],
    lane,
    ...fields,
  });
  const running = (id: string): Batch => batchOf(id, { kind: 'brewing' });
  const queued = (id: string): Batch =>
    batchOf(id, { kind: 'ordered', routeBy: '2026-12-31T00:00:00.000Z' });
  /** Done: its only pull request merged. */
  const merged = (id: string): Batch =>
    batchOf(
      id,
      { kind: 'on_tap', pullRequests: [pullRequest] },
      { pullRequestEnds: { [pullRequest]: 'merged' } },
    );
  /** Done: a person cancelled it. */
  const cancelled = (id: string): Batch =>
    batchOf(id, { kind: 'cancelled', by: 'ann', via: 'terminal' });
  /** Waiting for you: Stuck on a stall. */
  const stuck = (id: string): Batch =>
    batchOf(id, {
      kind: 'stuck',
      reason: {
        kind: 'stalled',
        stepId: 'plan',
        lastProgressAt: '2026-11-06T11:00:00.000Z',
        turnsWithoutProgress: 30,
      },
      options: ['retry', 'cancel'],
      remindAt: '2026-11-08T12:00:00.000Z',
    });
  /** A batch whose state cannot be read: a lane no reader knows. */
  const unreadable = (id: string): Batch =>
    batchOf(id, { kind: 'unknown' } as unknown as Batch['lane']);
  const stateOf = (...batches: readonly Batch[]): State => ({
    ...emptyState,
    batches: new Map(batches.map((one) => [one.id, one])),
  });

  /** What `foedrum status --all` prints. */
  const showAll = (state: State): string =>
    formatStatus(state, [], new Map(), [], undefined, undefined, undefined, true);
  /** The ids of the batches a text has a row for, in its order. */
  const rowIds = (text: string): string[] =>
    text.split('\n').flatMap((line) => /^ {2}(\d+-\d+) /.exec(line)?.[1] ?? []);
  const finishedLine = (count: number): string =>
    `${count} finished batches (foedrum status --all)`;

  it('lists only the batches that are not done, and says under them how many finished', () => {
    const state = stateOf(
      running('1-1'),
      merged('2-1'),
      queued('3-1'),
      cancelled('4-1'),
      stuck('5-1'),
    );
    const lines = formatStatus(state).split('\n');
    assert.deepStrictEqual(rowIds(lines.join('\n')), ['1-1', '3-1', '5-1']);
    // Under the list: the last line of the text, which ends with a newline.
    assert.equal(lines.at(-2), finishedLine(2));
    assert.equal(lines.at(-1), '');
  });

  it('counts only the batches it shows in the line above the board', () => {
    const state = stateOf(running('1-1'), merged('2-1'), merged('3-1'), cancelled('4-1'));
    assert.equal(formatStatus(state).split('\n')[0], '1 batch');
  });

  it('lists every batch with --all, finished ones included, and no finished line', () => {
    const state = stateOf(running('1-1'), merged('2-1'), queued('3-1'), cancelled('4-1'));
    const text = showAll(state);
    assert.deepStrictEqual(rowIds(text), ['1-1', '2-1', '3-1', '4-1']);
    assert.equal(text.split('\n')[0], '4 batches');
    assert.match(text, /^ {2}2-1 +#2 +done +.*\bmerged\b/m);
    assert.match(text, /^ {2}4-1 +#4 +done +cancelled/m);
    assert.doesNotMatch(text, /finished/);
  });

  it('says that no batch is open, and still says how many finished', () => {
    const lines = formatStatus(stateOf(merged('1-1'), cancelled('2-1'))).split('\n');
    const none = lines.indexOf('No open batches.');
    assert.ok(none >= 0, lines.join('\n'));
    assert.deepStrictEqual(rowIds(lines.join('\n')), []);
    assert.ok(lines.indexOf(finishedLine(2)) > none, lines.join('\n'));
    assert.doesNotMatch(lines.join('\n'), /^\d+ batch(es)?$/m);
  });

  it('prints the board as before when no batch is finished: regression test', () => {
    const text = formatStatus(stateOf(running('1-1'), queued('2-1')));
    assert.equal(text.split('\n')[0], '2 batches');
    assert.deepStrictEqual(rowIds(text), ['1-1', '2-1']);
    assert.doesNotMatch(text, /finished/);
  });

  it('lists a Stuck batch by default, since it waits for you', () => {
    const lines = formatStatus(stateOf(stuck('1-1'), merged('2-1'), cancelled('3-1'))).split('\n');
    assert.deepStrictEqual(rowIds(lines.join('\n')), ['1-1']);
    assert.match(lines.join('\n'), /^ {2}1-1 +#1 +waiting for you +/m);
    assert.equal(lines.at(-2), finishedLine(2));
  });

  it('lists a batch whose state cannot be read by default, as it does not know it is done', () => {
    const lines = formatStatus(stateOf(unreadable('1-1'), merged('2-1'), cancelled('3-1'))).split(
      '\n',
    );
    assert.deepStrictEqual(rowIds(lines.join('\n')), ['1-1']);
    assert.match(lines.join('\n'), /^ {2}1-1 .*cannot be read/m);
    assert.equal(lines.at(-2), finishedLine(2));
  });

  it('puts the lines of the limits that hold above the count of the batches it shows', () => {
    const limit = 'recipe nip: 1 of 1 at once (1-1); its next orders wait';
    const lines = formatStatus(
      stateOf(running('1-1'), merged('2-1'), cancelled('3-1')),
      [],
      new Map(),
      [limit],
    ).split('\n');
    assert.deepStrictEqual(lines.slice(0, 3), [limit, '', '1 batch']);
  });

  it('still lists the kept branches of ended batches when every batch is finished: regression test', () => {
    const kept = [
      '1 kept branch: commits of ended batches that no push recorded; take them, then drop the branch',
      '',
      '  1-1  foedrum/1-1/brew/1  2 commits past the start  in /src/app: git branch -D foedrum/1-1/brew/1',
    ];
    const lines = formatStatus(stateOf(cancelled('1-1'), merged('2-1')), kept).split('\n');
    for (const line of kept) assert.ok(lines.includes(line), line);
  });

  it('says there are no batches in an empty store with --all', () => {
    assert.equal(showAll(emptyState), 'No batches.\n');
  });

  it('says there are no batches in an empty store, and nothing of finished ones: regression test', () => {
    assert.equal(formatStatus(emptyState), 'No batches.\n');
  });
});

describe('foedrum status of an agent that is out while a backup serves', () => {
  const dirs: { remove: () => void }[] = [];
  after(() => {
    for (const dir of dirs) dir.remove();
  });
  /** A Brewery on codex_sub, on claude's own login, with codex_api behind it. */
  const breweryOf = (runs: readonly Ran[] = []): string => {
    const dir = agentBrewery({
      config: { agent: 'codex_sub' },
      models: { codex_sub: wholeAgent({ backup: 'codex_api' }), codex_api: keyedAgent() },
      runs,
    });
    dirs.push(dir);
    return dir.path;
  };
  const sentence = 'codex_sub is out, running on codex_api';

  it('says which agent is out and which runs instead, and no longer once the first can serve', async () => {
    const brewery = breweryOf();

    const out = await commandOn(brewery, ['status'], machine(AUTH.loggedOut).exec);
    const back = await commandOn(brewery, ['status'], machine().exec);

    assert.ok(out.includes(sentence), out);
    assert.match(back, /\bb1\b/);
    assert.doesNotMatch(back, /is out, running on/);
  });

  it('says that an agent is out, and of no agent running instead, when none of its chain can serve', async () => {
    const at = new Date().toISOString();
    const outOfTokens = { kind: 'spend', limit: 'monthly spend limit' } as const;
    const brewery = breweryOf([
      { at, agent: 'codex_sub', outOfTokens },
      { at, agent: 'codex_api', batch: 'b2', outOfTokens },
    ]);

    const out = await commandOn(brewery, ['status'], machine().exec);

    assert.match(out, /\bcodex_sub is out\b/);
    assert.doesNotMatch(out, /running on/);
  });

  it('says so of an agent that ran into a limit its attempts recorded', async () => {
    const brewery = breweryOf([
      {
        at: new Date().toISOString(),
        agent: 'codex_sub',
        outOfTokens: { kind: 'spend', limit: 'monthly spend limit' },
      },
    ]);

    const out = await commandOn(brewery, ['status'], machine().exec);

    assert.ok(out.includes(sentence), out);
  });
});
