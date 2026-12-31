// The openPullRequest action's effects: the push of the task tree to the bottle branch,
// then the pull request, each found by being there before it is applied, through a fake push and a
// fake code host; and how the attempt ends.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sensitivePathsOf, TEST_MAP_PATH } from '../../src/checks/test-map.ts';
import { baseMergeKey } from '../../src/engine/base-merge.ts';
import { type Context, decide } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold, type State } from '../../src/engine/fold.ts';
import { withoutSecrets } from '../../src/engine/out-doc-text.ts';
import {
  allowedPushKey,
  knownCommits,
  latestPush,
  openedPullRequest,
} from '../../src/engine/pull-request.ts';
import {
  type BranchPush,
  type FoundPullRequest,
  type PullRequestHost,
  type PullRequestRepository,
  type PullRequestRequest,
  pullRequestActions,
} from '../../src/engine/pull-request-actions.ts';
import type { ChangedFile } from '../../src/engine/read-first.ts';
import { stillDraft } from '../../src/engine/ready-for-review.ts';
import type { VisibilityOf } from '../../src/engine/sibling-pull-requests.ts';
import { renderStatus, sensitiveLine } from '../../src/engine/status-comment.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { ScanFinding } from '../../src/schemas/store.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';

const tip = 'c'.repeat(40);
const other = 'd'.repeat(40);
const url = 'https://github.com/acme/api/pull/9';
const branch = 'foedrum/acme.brewery/12-1/acme.api';
const action = { batchId: '12-1', stepId: 'open-pull-request', attempt: 1 };
const push = effectKey.encode({ batchId: '12-1', effect: 'push' });
const open = effectKey.encode({ batchId: '12-1', effect: 'pull_request' });

const base = 'b'.repeat(40);
const from = 'refs/heads/foedrum/12-1/implement/1';

/**
 * A clone whose revisions name `tip`, but for `origin/main` at `main`, and a remote with the
 * branches it was pushed, whose main is at `fetched`.
 */
const fakePush = (
  remote: Record<string, string> = {},
  main = base,
  behind: string[] = [],
  found: ScanFinding[] = [],
  fetched = main,
  touched: string[] = [],
  commits: Record<string, string> = {},
  files: Record<string, string | { unread: string }> = {},
  sized: ChangedFile[] = [],
  /**
   * The commits that are in the batch's history already, and what the remote answers a push or a
   * replace with when it refuses it.
   */
  remotely: { history?: string[]; refuses?: string; replaceRefuses?: string } = {},
) => {
  const asked: string[] = [];
  const pushes: string[] = [];
  const replaces: string[] = [];
  const scans: string[] = [];
  const diffs: string[] = [];
  const reads: string[] = [];
  const sizes: string[] = [];
  const target: BranchPush = {
    commit: async (revision) => {
      asked.push(revision);
      return commits[revision] ?? (revision === 'origin/main' ? main : tip);
    },
    baseTip: async (name) => {
      asked.push(`fetch ${name}`);
      return fetched;
    },
    // A commit is an ancestor of itself, and of the remote's base when it moved past it, and of
    // the task tree's tip when it is in the batch's history.
    isAncestor: async (commit, of) =>
      commit === of ||
      (of === fetched && behind.includes(commit)) ||
      (of === tip && (remotely.history ?? []).includes(commit)),
    remoteTip: async (name) => remote[name],
    push: async (commit, name) => {
      pushes.push(`${commit} ${name}`);
      if (remotely.refuses !== undefined) return { rejected: remotely.refuses };
      remote[name] = commit;
      return undefined;
    },
    replace: async (commit, name, expected) => {
      replaces.push(`${commit} ${name} over ${expected}`);
      if (remotely.replaceRefuses !== undefined) return { rejected: remotely.replaceRefuses };
      remote[name] = commit;
      return undefined;
    },
    secretScan: async (from, to) => {
      scans.push(`${from}..${to}`);
      return found;
    },
    touchedFiles: async (since, to) => {
      diffs.push(`${since}..${to}`);
      return touched;
    },
    changedLines: async (since, to) => {
      sizes.push(`${since}..${to}`);
      return sized;
    },
    fileAt: async (commit, path) => {
      reads.push(`${commit}:${path}`);
      const file = files[`${commit}:${path}`];
      return typeof file === 'string' ? { text: file } : file;
    },
  };
  return { target, asked, pushes, replaces, remote, scans, diffs, reads, sizes };
};

/**
 * A code host with the pull requests the Brewery opened, by head branch, and their bodies by URL.
 * `opened` are open ones at the task tree's tip; `held` are others it lists, of any state, which it
 * lists first.
 */
const fakeHost = (
  opened: Record<string, string> = {},
  answer = url,
  bodies: Record<string, string> = {},
  held: Record<string, FoundPullRequest[]> = {},
) => {
  const requests: { repo: string; request: PullRequestRequest }[] = [];
  const updates: { url: string; body: string }[] = [];
  const host: PullRequestHost = {
    find: async (repo, head) => {
      if (repo !== 'acme/api') return [];
      const own = opened[head];
      return [
        ...(held[head] ?? []),
        ...(own === undefined ? [] : [{ url: own, open: true, commit: tip }]),
      ];
    },
    open: async (repo, request) => {
      requests.push({ repo, request });
      opened[request.head] = answer;
      bodies[answer] = request.body;
      return answer;
    },
    body: async (at) => bodies[at] ?? assert.fail(`no pull request ${at}`),
    update: async (at, body) => {
      updates.push({ url: at, body });
      bodies[at] = body;
    },
  };
  return { host, requests, updates, bodies };
};

/** The fields of the order of batch 12-1, but for the order itself. */
const order12 = { batchId: '12-1', routeBy: '2026-12-31T00:00:00.000Z' };
/** Batch 12-1, ordered from the Brewery issue #12. */
const ordered = eventBuilders['batch.ordered']({ ...order12, order: { issue: 12 } });
const brewed: Event[] = [
  recipeChosenBy.label({ batchId: '12-1', recipe: 'ale', reason: 'label' }),
  eventBuilders['step.scheduled']({
    batchId: '12-1',
    stepId: 'implement',
    attempt: 1,
    deadlineAt: '2026-10-15T13:00:00.000Z',
  }),
  eventBuilders['step.started']({
    at: '2026-10-15T12:00:00.000Z',
    batchId: '12-1',
    stepId: 'implement',
    attempt: 1,
    worktree: {
      repo: 'acme/api',
      path: '/work/acme.api/12-1/implement/1',
      branch: 'foedrum/12-1/implement/1',
      commit: other,
    },
  }),
  eventBuilders['step.finished']({
    at: '2026-10-15T12:00:00.000Z',
    batchId: '12-1',
    stepId: 'implement',
    attempt: 1,
    outcome: {
      kind: 'succeeded',
      output: { status: 'done', summary: 'Added --json', assumptions: [] },
    },
  }),
];
const opening: Event[] = [
  eventBuilders['step.scheduled']({
    batchId: '12-1',
    stepId: 'open-pull-request',
    attempt: 1,
    deadlineAt: '2026-10-15T14:00:00.000Z',
  }),
  eventBuilders['step.started']({
    at: '2026-10-15T12:00:00.000Z',
    batchId: '12-1',
    stepId: 'open-pull-request',
    attempt: 1,
  }),
];

const actionsWith = (
  options: {
    remote?: Record<string, string>;
    main?: string;
    behind?: string[];
    opened?: Record<string, string>;
    answer?: string;
    found?: ScanFinding[];
    fetched?: string;
    touched?: string[];
    sensitivePaths?: string[];
    unmeasured?: PullRequestRepository['unmeasured'];
    commits?: Record<string, string>;
    files?: Record<string, string | { unread: string }>;
    sized?: ChangedFile[];
    bodies?: Record<string, string>;
    visibility?: VisibilityOf;
    held?: Record<string, FoundPullRequest[]>;
    history?: string[];
    refuses?: string;
    replaceRefuses?: string;
    writerOf?: (recipe: string) => string | undefined;
  } = {},
) => {
  const pushed = fakePush(
    options.remote,
    options.main,
    options.behind,
    options.found,
    options.fetched,
    options.touched,
    options.commits,
    options.files,
    options.sized,
    {
      ...(options.history === undefined ? {} : { history: options.history }),
      ...(options.refuses === undefined ? {} : { refuses: options.refuses }),
      ...(options.replaceRefuses === undefined ? {} : { replaceRefuses: options.replaceRefuses }),
    },
  );
  const code = fakeHost(options.opened, options.answer, options.bodies, options.held);
  const titles: unknown[] = [];
  const actions = pullRequestActions({
    brewery: 'acme/brewery',
    repositories: [
      {
        repo: 'acme/api',
        base: 'main',
        push: pushed.target,
        ...(options.sensitivePaths === undefined ? {} : { sensitivePaths: options.sensitivePaths }),
        ...(options.unmeasured === undefined ? {} : { unmeasured: options.unmeasured }),
      },
    ],
    host: code.host,
    orderTitle: async ({ issue, repo }) => {
      titles.push(repo === undefined ? { issue } : { issue, repo });
      return 'Add a --json flag';
    },
    visibility: options.visibility ?? (() => 'public'),
    ...(options.writerOf === undefined ? {} : { writerOf: options.writerOf }),
  });
  return { actions, ...pushed, ...code, titles };
};
const brewing = (order = { issue: 12 }): State =>
  fold([eventBuilders['batch.ordered']({ ...order12, order }), ...brewed, ...opening]);
const keysOf = (state: State, actions: ReturnType<typeof actionsWith>['actions']) =>
  actions.due(state, action).map((key) => effectKey.encode(key));

describe('pullRequestActions: what the action calls for', () => {
  it('pushes, then opens the pull request, both keyed by the batch', () => {
    const { actions } = actionsWith();
    assert.deepEqual(keysOf(brewing(), actions), [push, open]);
  });

  it('calls for nothing when no attempt that succeeded made a worktree: there is nothing to push', () => {
    const { actions } = actionsWith();
    const state = fold([ordered, brewed[0] as Event, ...opening]);
    assert.deepEqual(actions.due(state, action), []);
  });
});

describe('pullRequestActions: what the ledger says of the draft it opened', () => {
  /** The ledger's state once every effect the action calls for is applied against `code`. */
  const applied = async ({ actions }: ReturnType<typeof actionsWith>): Promise<State> => {
    const events: Event[] = [ordered, ...brewed, ...opening];
    for (;;) {
      const state = fold(events);
      const next = keysOf(state, actions).find((key) => !state.effects.has(key));
      if (next === undefined) return state;
      const result = await actions.target.apply(next);
      events.push(eventBuilders['effect.applied']({ key: next, result }));
    }
  };

  it('is that it is a draft, when the host opened one', async () => {
    const state = await applied(actionsWith());
    assert.equal(openedPullRequest(state, '12-1'), url);
    assert.equal(stillDraft(state, '12-1'), true);
  });

  it('is that it is no draft, when its repository cannot have drafts and it opened ready', async () => {
    const code = actionsWith();
    // What a host answers for a draft its repository refused.
    code.host.open = async () => ({ url, draftless: true }) as unknown as string;
    const state = await applied(code).catch((error: Error) => assert.fail(error.message));
    assert.equal(openedPullRequest(state, '12-1'), url);
    assert.equal(stillDraft(state, '12-1'), false);
  });

  /** What the open effect finds when the host already lists the batch's open pull request. */
  const foundOpen = (draft: boolean) => {
    const held = { [branch]: [{ url, open: true, commit: tip, draft }] };
    const { actions } = actionsWith({ held });
    keysOf(brewing(), actions);
    return actions.target.find(open);
  };

  it('is that it is no draft, when a retry finds it already opened ready', async () => {
    assert.deepEqual(await foundOpen(false), { result: { url, draftless: true } });
  });

  it('is its URL alone, when a retry finds it already opened as a draft: regression test', async () => {
    assert.deepEqual(await foundOpen(true), { result: url });
  });
});

describe('pullRequestActions: the push', () => {
  it('pushes the tip of the task tree, read in the clone, to the bottle branch', async () => {
    const { actions, asked, pushes } = actionsWith();
    keysOf(brewing(), actions);
    assert.deepEqual(await actions.target.apply(push), { branch, commit: tip, from });
    assert.deepEqual(asked, [from, 'fetch main']);
    assert.deepEqual(pushes, [`${tip} ${branch}`]);
  });

  it('finds the push when the remote branch is at that tip already, and not otherwise', async () => {
    const at = actionsWith({ remote: { [branch]: tip } });
    keysOf(brewing(), at.actions);
    assert.deepEqual(await at.actions.target.find(push), {
      result: { branch, commit: tip, from },
    });
    const elsewhere = actionsWith({ remote: { [branch]: other } });
    keysOf(brewing(), elsewhere.actions);
    assert.equal(await elsewhere.actions.target.find(push), undefined);
    const none = actionsWith();
    keysOf(brewing(), none.actions);
    assert.equal(await none.actions.target.find(push), undefined);
  });
});

describe("pullRequestActions: the bottle branch an earlier batch's name left (ADR 0507)", () => {
  const closedUrl = 'https://github.com/acme/api/pull/7';
  const openUrl = 'https://github.com/acme/api/pull/8';
  const closedAt = (commit: string): FoundPullRequest => ({ url: closedUrl, open: false, commit });
  const openAt = (commit: string): FoundPullRequest => ({ url: openUrl, open: true, commit });
  const history = '1'.repeat(40);
  const declined = '! [remote rejected] cccc -> foedrum/x (pre-receive hook declined)';
  const stale = '! [rejected] cccc -> foedrum/x (stale info)';
  const pushedAs = (result: unknown) =>
    fold([ordered, ...brewed, ...opening, eventBuilders['effect.applied']({ key: push, result })]);

  it('pushes over the branch of an ended batch, whose pull request is closed, with a lease on that exact tip, and records the tip it replaced', async () => {
    const { actions, pushes, replaces, remote } = actionsWith({
      remote: { [branch]: other },
      held: { [branch]: [closedAt(other)] },
    });
    keysOf(brewing(), actions);
    assert.deepEqual(await actions.target.apply(push), {
      branch,
      commit: tip,
      from,
      replaced: other,
    });
    assert.deepEqual(replaces, [`${tip} ${branch} over ${other}`]);
    assert.deepEqual(pushes, []);
    assert.equal(remote[branch], tip);
  });

  it('pushes over a branch that has no pull request at all, with a lease on its tip, and records it', async () => {
    const { actions, pushes, replaces } = actionsWith({ remote: { [branch]: other } });
    keysOf(brewing(), actions);
    assert.deepEqual(await actions.target.apply(push), {
      branch,
      commit: tip,
      from,
      replaced: other,
    });
    assert.deepEqual(replaces, [`${tip} ${branch} over ${other}`]);
    assert.deepEqual(pushes, []);
  });

  it('pushes a branch only closed pull requests are left on, whatever their number', async () => {
    const older = { url: 'https://github.com/acme/api/pull/3', open: false, commit: history };
    const { actions, replaces } = actionsWith({
      remote: { [branch]: other },
      held: { [branch]: [closedAt(other), older] },
    });
    keysOf(brewing(), actions);
    assert.deepEqual(await actions.target.apply(push), {
      branch,
      commit: tip,
      from,
      replaced: other,
    });
    assert.deepEqual(replaces, [`${tip} ${branch} over ${other}`]);
  });

  it('leaves a branch with an open pull request as it is, and records whose it is', async () => {
    const { actions, pushes, replaces, remote } = actionsWith({
      remote: { [branch]: other },
      held: { [branch]: [openAt(other)] },
    });
    keysOf(brewing(), actions);
    assert.deepEqual(await actions.target.apply(push), {
      branch,
      commit: tip,
      from,
      held: { tip: other, pullRequest: openUrl },
    });
    assert.deepEqual(pushes, []);
    assert.deepEqual(replaces, []);
    assert.equal(remote[branch], other);
  });

  it('leaves a branch alone when an open pull request is listed with closed ones', async () => {
    const { actions, pushes, replaces } = actionsWith({
      remote: { [branch]: other },
      held: { [branch]: [closedAt(history), openAt(other)] },
    });
    keysOf(brewing(), actions);
    const result = (await actions.target.apply(push)) as { held?: unknown; replaced?: unknown };
    assert.deepEqual(result.held, { tip: other, pullRequest: openUrl });
    assert.equal(result.replaced, undefined);
    assert.deepEqual([...pushes, ...replaces], []);
  });

  it('leaves a branch alone when its tip is not the commit its closed pull request ended at, and records whose it is', async () => {
    const ended = '2'.repeat(40);
    const { actions, pushes, replaces, remote } = actionsWith({
      remote: { [branch]: other },
      held: { [branch]: [closedAt(ended)] },
    });
    keysOf(brewing(), actions);
    const result = (await actions.target.apply(push)) as { held?: unknown; replaced?: unknown };
    assert.deepEqual(result.held, { tip: other, pullRequest: closedUrl });
    assert.equal(result.replaced, undefined);
    assert.deepEqual([...pushes, ...replaces], []);
    assert.equal(remote[branch], other);
  });

  it("stops the batch Stuck on the branch's owner: naming the branch, the pull request that holds it and the line to type, with nothing more due", () => {
    const { actions } = actionsWith();
    const state = pushedAs({
      branch,
      commit: tip,
      from,
      held: { tip: other, pullRequest: openUrl },
    });
    assert.deepEqual(actions.due(state, action), []);
    const ending = actions.ending(state, action);
    assert.equal(ending.kind, 'blocked');
    assert.equal(ending.kind === 'blocked' ? ending.blockerKind : undefined, 'environment');
    const summary = ending.kind === 'blocked' ? ending.summary : '';
    assert.ok(summary.includes(branch), summary);
    assert.ok(summary.includes(openUrl), summary);
    assert.match(summary, new RegExp(`git push \\S+ --delete ${branch}`));
  });

  it("records the remote's reason for a push it refuses, and pushes nothing else", async () => {
    const { actions, pushes, replaces } = actionsWith({ refuses: declined });
    keysOf(brewing(), actions);
    assert.deepEqual(await actions.target.apply(push), {
      branch,
      commit: tip,
      from,
      rejected: declined,
    });
    assert.deepEqual(pushes, [`${tip} ${branch}`]);
    assert.deepEqual(replaces, []);
  });

  it("records the remote's reason when the branch moved after the check, and has not replaced it", async () => {
    const { actions, remote } = actionsWith({
      remote: { [branch]: other },
      held: { [branch]: [closedAt(other)] },
      replaceRefuses: stale,
    });
    keysOf(brewing(), actions);
    assert.deepEqual(await actions.target.apply(push), {
      branch,
      commit: tip,
      from,
      rejected: stale,
    });
    assert.equal(remote[branch], other);
  });

  it("stops the attempt on the remote's refusal, naming it and the branch, with nothing more due", () => {
    const { actions } = actionsWith();
    const state = pushedAs({ branch, commit: tip, from, rejected: declined });
    assert.deepEqual(actions.due(state, action), []);
    const ending = actions.ending(state, action);
    assert.equal(ending.kind, 'blocked');
    assert.equal(ending.kind === 'blocked' ? ending.blockerKind : undefined, 'environment');
    const summary = ending.kind === 'blocked' ? ending.summary : '';
    assert.ok(summary.includes(declined), summary);
    assert.ok(summary.includes(branch), summary);
  });

  // Regression tests: what stays as it is.
  it('pushes without force when the branch is at a commit of the batch history already (regression test)', async () => {
    const { actions, pushes, replaces } = actionsWith({
      remote: { [branch]: history },
      history: [history],
      held: { [branch]: [closedAt(history)] },
    });
    keysOf(brewing(), actions);
    assert.deepEqual(await actions.target.apply(push), { branch, commit: tip, from });
    assert.deepEqual(pushes, [`${tip} ${branch}`]);
    assert.deepEqual(replaces, []);
  });

  it("scans the commits before it pushes over an ended batch's branch, and pushes nothing when they hold a secret (regression test)", async () => {
    const found = [{ commit: tip, place: 'a.txt', kind: 'GitHub token' }];
    const { actions, pushes, replaces, remote } = actionsWith({
      remote: { [branch]: other },
      held: { [branch]: [closedAt(other)] },
      found,
    });
    keysOf(brewing(), actions);
    assert.deepEqual(await actions.target.apply(push), {
      branch,
      commit: tip,
      from,
      refused: found,
    });
    assert.deepEqual([...pushes, ...replaces], []);
    assert.equal(remote[branch], other);
  });
});

// A person's `foedrum retry` of a batch Stuck on a push the remote refused pushes once more: the
// refusal can be one-off. The batch goes through `decide`, as the driver and the CLI take it.
describe('pullRequestActions: a retry of a push the remote refused', () => {
  const declined = '! [remote rejected] cccc -> foedrum/x (pre-receive hook declined)';
  const raced = '! [rejected] cccc -> foedrum/x (fetch first)';
  const openUrl = 'https://github.com/acme/api/pull/8';
  const by = { by: 'ada', via: 'terminal' } as const;
  const second = { ...action, attempt: 2 };
  const context: Context = {
    now: new Date('2026-12-04T12:00:00.000Z'),
    reminderMs: 48 * hour,
    routingMs: hour,
    recipes: fakeRecipes({ ale: fakeRecipe({ steps: ['implement', 'open-pull-request'] }) }),
  };
  const accepted = (decision: ReturnType<typeof decide>): Event[] => {
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    return decision.kind === 'accepted' ? [...decision.events] : [];
  };

  /** The ledger of a batch whose open attempt recorded `result` for its push, and is Stuck on it. */
  const stuckOn = (result: unknown): Event[] => {
    const events = [
      ordered,
      ...brewed,
      ...opening,
      eventBuilders['effect.applied']({ key: push, result }),
    ];
    const { actions } = actionsWith();
    const ending = actions.ending(fold(events), action);
    return [
      ...events,
      ...accepted(decide(fold(events), { kind: 'finish', ...action, ending }, context)),
    ];
  };
  /** The ledger once a person ran `foedrum retry` on it. */
  const retried = (events: Event[]): Event[] => [
    ...events,
    ...accepted(decide(fold(events), { kind: 'retry', batchId: '12-1', ...by }, context)),
  ];
  const keysAfter = (
    events: Event[],
    actions: ReturnType<typeof actionsWith>['actions'],
  ): string[] => actions.due(fold(events), second).map((key) => effectKey.encode(key));
  const rejectedPush = (reason: string) => ({ branch, commit: tip, from, rejected: reason });

  it('pushes once more, and records that push, where the first was refused', async () => {
    const stuck = stuckOn(rejectedPush(declined));
    const { actions, pushes, remote } = actionsWith();
    const [again] = keysAfter(retried(stuck), actions);
    assert.ok(again !== undefined, 'a retry calls for a push');
    assert.deepEqual(await actions.target.apply(again), { branch, commit: tip, from });
    assert.deepEqual(pushes, [`${tip} ${branch}`]);
    assert.equal(remote[branch], tip);
  });

  it('stops the batch again on a second refusal, with the new reason and not the first', async () => {
    const retriedEvents = retried(stuckOn(rejectedPush(declined)));
    const { actions, pushes } = actionsWith({ refuses: raced });
    const [again] = keysAfter(retriedEvents, actions);
    assert.ok(again !== undefined, 'a retry calls for a push');
    const result = await actions.target.apply(again);
    assert.deepEqual(result, rejectedPush(raced));
    assert.deepEqual(pushes, [`${tip} ${branch}`]);
    const state = fold([...retriedEvents, eventBuilders['effect.applied']({ key: again, result })]);
    assert.deepEqual(actions.due(state, second), []);
    const ending = actions.ending(state, second);
    assert.equal(ending.kind, 'blocked');
    assert.equal(ending.kind === 'blocked' ? ending.blockerKind : undefined, 'environment');
    const summary = ending.kind === 'blocked' ? ending.summary : '';
    assert.ok(summary.includes(raced), summary);
    assert.ok(summary.includes(branch), summary);
    assert.ok(!summary.includes(declined), summary);
  });

  it("says in the status comment's Next: line that retry pushes again", () => {
    const batch = fold(stuckOn(rejectedPush(declined))).batches.get('12-1');
    assert.ok(batch !== undefined);
    const next = renderStatus(batch)
      .split('\n')
      .find((line) => line.startsWith('Next:'));
    assert.match(next ?? '', /`foedrum retry 12` \([^)]*\bpush/);
  });

  // A push held by a branch another holds is checked again at a person's retry (#1758):
  // deleting the branch and one retry is enough, with no cancel and no new order.
  const held = { branch, commit: tip, from, held: { tip: other, pullRequest: openUrl } };
  const openAt = (commit: string) => ({ url: openUrl, open: true, commit });
  const againKey = (n: number) => effectKey.encode({ batchId: '12-1', effect: `push.again.${n}` });

  it('pushes again on a retry of a held push once the branch is gone, so deleting the branch and one retry is enough', async () => {
    const events = retried(stuckOn(held));
    // The remote has no such branch now: the person deleted it.
    const { actions, pushes, remote } = actionsWith();
    const [again] = keysAfter(events, actions);
    assert.equal(again, againKey(1));
    assert.deepEqual(await actions.target.apply(againKey(1)), { branch, commit: tip, from });
    assert.deepEqual(pushes, [`${tip} ${branch}`]);
    assert.equal(remote[branch], tip);
  });

  it('holds the push again on a retry while the pull request still holds the branch, naming it, and pushes nothing', async () => {
    const events = retried(stuckOn(held));
    const { actions, pushes, replaces } = actionsWith({
      remote: { [branch]: other },
      held: { [branch]: [openAt(other)] },
    });
    const [again] = keysAfter(events, actions);
    assert.equal(again, againKey(1));
    const result = await actions.target.apply(againKey(1));
    assert.deepEqual(result, {
      branch,
      commit: tip,
      from,
      held: { tip: other, pullRequest: openUrl },
    });
    assert.deepEqual([...pushes, ...replaces], []);
    // Recorded under the retry's own key, the batch is blocked on it again, and nothing is due.
    const state = fold([...events, eventBuilders['effect.applied']({ key: againKey(1), result })]);
    assert.deepEqual(actions.due(state, second), []);
    const ending = actions.ending(state, second);
    assert.equal(ending.kind, 'blocked');
    const summary = ending.kind === 'blocked' ? ending.summary : '';
    assert.ok(summary.includes(openUrl), summary);
    assert.match(summary, new RegExp(`git push \\S+ --delete ${branch}`));
  });

  it('gives each retry of a held push a key of its own: the second retry pushes under push.again.2', async () => {
    const first = retried(stuckOn(held));
    const { actions } = actionsWith({
      remote: { [branch]: other },
      held: { [branch]: [openAt(other)] },
    });
    assert.equal(keysAfter(first, actions)[0], againKey(1));
    const result = await actions.target.apply(againKey(1));
    const heldAgain = [
      ...first,
      eventBuilders['effect.applied']({ key: againKey(1), result }),
      eventBuilders['step.started']({ batchId: '12-1', stepId: 'open-pull-request', attempt: 2 }),
    ];
    const state = fold(heldAgain);
    const ending = actions.ending(state, second);
    const stopped = accepted(decide(state, { kind: 'finish', ...second, ending }, context));
    const retriedTwice = retried([...heldAgain, ...stopped]);
    const keys = actions
      .due(fold(retriedTwice), { ...action, attempt: 3 })
      .map((key) => effectKey.encode(key));
    assert.equal(keys[0], againKey(2));
  });

  it('says in the Next: line that retry pushes again over a branch another held', () => {
    const batch = fold(stuckOn(held)).batches.get('12-1');
    assert.ok(batch !== undefined);
    const next = renderStatus(batch)
      .split('\n')
      .find((line) => line.startsWith('Next:'));
    assert.match(next ?? '', /`foedrum retry 12` \([^)]*\bpush/);
  });

  it('says in the stop that retry pushes the branch once more, and no longer that the batch is to be cancelled and ordered again', () => {
    const { actions } = actionsWith();
    const ending = actions.ending(fold(stuckOn(held)), action);
    const summary = ending.kind === 'blocked' ? ending.summary : '';
    assert.match(summary, /foedrum retry/);
    assert.doesNotMatch(summary, /order the issue again/);
  });

  // Regression tests: what stays as it is.
  it('leaves a held push final until a person retries: nothing is due, and the batch stays Stuck on it (regression test)', () => {
    const { actions } = actionsWith();
    const events = stuckOn(held);
    assert.deepEqual(actions.due(fold(events), action), []);
    const ending = actions.ending(fold(events), action);
    assert.equal(ending.kind, 'blocked');
    const summary = ending.kind === 'blocked' ? ending.summary : '';
    assert.ok(summary.includes(openUrl), summary);
    assert.match(summary, new RegExp(`git push \\S+ --delete ${branch}`));
  });
});

describe('pullRequestActions: the pull request', () => {
  it("opens a sub-order's pull request with the section that names its order's other pull requests (ADR 0292)", async () => {
    const { actions, requests } = actionsWith();
    const split: Event[] = [
      eventBuilders['batch.ordered']({
        batchId: '1-1',
        order: { issue: 1 },
        routeBy: '2026-12-31T00:00:00.000Z',
      }),
      eventBuilders['order.decomposed']({
        batchId: '1-1',
        subOrders: [
          { issue: 12, repo: 'acme/api' },
          { issue: 13, repo: 'acme/web' },
        ],
        dependencies: [{ subOrder: 13, blockedBy: 12, kind: 'code' }],
      }),
    ];
    keysOf(fold([...split, ordered, ...brewed, ...opening]), actions);
    await actions.target.apply(open);
    const body = requests[0]?.request.body ?? '';
    assert.match(body, /^## Pull requests of this order\n/);
    assert.match(body, /(acme\/)?brewery#13 waits for its merge/);
    assert.match(body, /(acme\/)?brewery#13: not opened yet/);
  });

  it("opens a public sub-order's pull request naming no sibling in a private repository (ADR 0300)", async () => {
    const { actions, requests } = actionsWith({
      visibility: (repo) => (repo === 'acme/api' ? 'public' : 'private'),
    });
    const split: Event[] = [
      eventBuilders['batch.ordered']({
        batchId: '1-1',
        order: { issue: 1 },
        routeBy: '2026-12-31T00:00:00.000Z',
      }),
      eventBuilders['order.decomposed']({
        batchId: '1-1',
        subOrders: [
          { issue: 12, repo: 'acme/api' },
          { issue: 13, repo: 'acme/web' },
        ],
        dependencies: [{ subOrder: 13, blockedBy: 12, kind: 'code' }],
      }),
    ];
    keysOf(fold([...split, ordered, ...brewed, ...opening]), actions);
    await actions.target.apply(open);
    const body = requests[0]?.request.body ?? '';
    assert.match(body, /A pull request in a private repository: not opened yet/);
    assert.doesNotMatch(body, /acme\/web/);
  });

  it("names no Brewery issue in a sub-order's pull request body but a waiting sibling's (ADR 0296, #316)", async () => {
    const { actions, requests } = actionsWith();
    const split: Event[] = [
      eventBuilders['batch.ordered']({
        batchId: '1-1',
        order: { issue: 1 },
        routeBy: '2026-12-31T00:00:00.000Z',
      }),
      eventBuilders['order.decomposed']({
        batchId: '1-1',
        subOrders: [
          { issue: 12, repo: 'acme/api' },
          { issue: 13, repo: 'acme/web' },
        ],
        dependencies: [{ subOrder: 13, blockedBy: 12, kind: 'code' }],
      }),
    ];
    keysOf(fold([...split, ordered, ...brewed, ...opening]), actions);
    await actions.target.apply(open);
    const body = requests[0]?.request.body ?? '';
    assert.match(body, /\nBrewed by Foedrum with the recipe ale\.\n/);
    // Only the sibling with no pull request yet, #13, is named by its Brewery issue.
    assert.match(body, /(acme\/)?brewery#13: not opened yet/);
    assert.doesNotMatch(body.replace(/(acme\/)?brewery#13/gi, ''), /brewery/i);
    assert.doesNotMatch(body, /^Closes /m);
  });

  describe('the brewer its line of a body without how it works names (#1531)', () => {
    const writers: Record<string, string> = { nip: 'Cellarman', 'dry-hop': 'Finer' };
    const writerOf = (recipe: string) => writers[recipe];
    /** The body batch 12-1 opens with, brewed with `recipe`. */
    const bodyOf = async (recipe: string) => {
      const { actions, requests } = actionsWith({ writerOf });
      const chosen = brewed.map((event) =>
        event.type === 'batch.recipe_chosen' ? { ...event, recipe } : event,
      );
      keysOf(fold([ordered, ...chosen, ...opening]), actions);
      await actions.target.apply(open);
      return requests[0]?.request.body ?? '';
    };

    it("names the Finer in a dry-hop batch's pull request body", async () => {
      const body = await bodyOf('dry-hop');
      assert.match(body, /\nNo How it works: the Finer wrote none\.\n/);
      assert.doesNotMatch(body, /Cellarman/);
    });

    it("names the Cellarman in a nip batch's pull request body: regression test", async () => {
      const body = await bodyOf('nip');
      assert.match(body, /\nNo How it works: the Cellarman wrote none\.\n/);
    });

    it('names the brewer of the recipe a later choice moved the batch to, not of its first', async () => {
      const { actions, requests } = actionsWith({ writerOf });
      const later = recipeChosenBy.label({
        batchId: '12-1',
        recipe: 'dry-hop',
        reason: 'a person chose it',
      });
      const chosen = brewed.map((event) =>
        event.type === 'batch.recipe_chosen' ? { ...event, recipe: 'nip' } : event,
      );
      keysOf(fold([ordered, ...chosen, later, ...opening]), actions);
      await actions.target.apply(open);
      const body = requests[0]?.request.body ?? '';
      assert.match(body, /\nNo How it works: the Finer wrote none\.\n/);
      assert.doesNotMatch(body, /Cellarman/);
    });

    it('names no brewer when the recipe cannot tell who writes it', async () => {
      const body = await bodyOf('ale');
      assert.match(body, /\nNo How it works\.\n/);
      assert.doesNotMatch(body, /wrote none/);
    });

    it('names no brewer, and asks for none, when the batch has chosen no recipe', async () => {
      const asked: string[] = [];
      const { actions, requests } = actionsWith({
        writerOf: (recipe) => {
          asked.push(recipe);
          return 'Finer';
        },
      });
      const unchosen = brewed.filter((event) => event.type !== 'batch.recipe_chosen');
      keysOf(fold([ordered, ...unchosen, ...opening]), actions);
      await actions.target.apply(open);
      const body = requests[0]?.request.body ?? '';
      assert.match(body, /\nNo How it works\.\n/);
      assert.doesNotMatch(body, /wrote none|Finer/);
      assert.deepEqual(asked, []);
    });
  });

  it("says in a claimed order's sub-order pull request which claimed issue it is part of, and closes nothing there (ADR 0296)", async () => {
    const { actions, requests } = actionsWith();
    // Batch web-3 brews acme/web#3, whose order is the Brewery issue 20, split into #12.
    const split: Event[] = [
      eventBuilders['batch.ordered']({
        batchId: 'web-3',
        order: { issue: 3, repo: 'acme/web' },
        routeBy: '2026-12-31T00:00:00.000Z',
      }),
      eventBuilders['effect.applied']({
        key: effectKey.encode({ batchId: 'web-3', effect: 'order.issue' }),
        result: 20,
      }),
      eventBuilders['order.decomposed']({
        batchId: 'web-3',
        subOrders: [{ issue: 12, repo: 'acme/api' }],
        dependencies: [],
      }),
    ];
    keysOf(fold([...split, ordered, ...brewed, ...opening]), actions);
    await actions.target.apply(open);
    const body = requests[0]?.request.body ?? '';
    assert.match(body, /\nBrewed by Foedrum with the recipe ale\.\n/);
    assert.match(body, /\bpart of acme\/web#3\b/i);
    assert.doesNotMatch(body, /^(close[sd]?|fix(es|ed)?|resolve[sd]?) /im);
    assert.doesNotMatch(body, /brewery/i);
    assert.doesNotMatch(body, /#20\b/);
  });

  /** Batch 1-1 planned the order with the entry `api`, test-first off for `reason`; 12-1 brews it. */
  const subOrderOff = (reason: string): Event[] => {
    const entry = {
      id: 'api',
      title: 'Reword the help',
      repo: 'acme/api',
      size: { lines: 20, mechanism: 'one text' },
      doneWhen: ['the help reads as asked'],
      touches: [{ path: 'src/help.ts' }],
      dependencies: [],
      recipe: 'ale',
      why: 'one repository',
      testFirst: false,
      testFirstOff: reason,
      ready: true,
    };
    return [
      eventBuilders['batch.ordered']({
        batchId: '1-1',
        order: { issue: 1 },
        routeBy: '2026-12-31T00:00:00.000Z',
      }),
      eventBuilders['step.scheduled']({
        batchId: '1-1',
        stepId: 'plan',
        attempt: 1,
        deadlineAt: '2026-10-15T13:00:00.000Z',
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
          output: { status: 'done', summary: 'A plan', assumptions: [], subOrders: [entry] },
        },
      }),
      eventBuilders['batch.ordered']({
        ...order12,
        order: { issue: 12 },
        parentBatchId: '1-1',
        plan: { batchId: '1-1', stepId: 'plan', attempt: 1, entry: 'api' },
      }),
    ];
  };
  /** The body batch 12-1 opens with after `planned`, its recipe skipping `skips`, then `more`. */
  const openedAfter = async (
    planned: Event[],
    skips: string[],
    more: Event[] = [],
  ): Promise<string> => {
    const { actions, requests } = actionsWith();
    const [chosen, ...rest] = brewed;
    assert.ok(chosen);
    const skipped = skips.map((stepId) =>
      eventBuilders['step.skipped']({ batchId: '12-1', stepId, when: 'recipe.testFirst' }),
    );
    keysOf(fold([...planned, chosen, ...skipped, ...more, ...rest, ...opening]), actions);
    await actions.target.apply(open);
    return requests[0]?.request.body ?? '';
  };

  it('the pull request says the test-first steps were skipped and why (ADR 0371)', async () => {
    const body = await openedAfter(subOrderOff('it only rewords the help'), ['gauge', 'red']);
    const line =
      'Test-first was off, as the approved plan says: it only rewords the help. Not run: `gauge`, `red`.';
    assert.ok(body.split('\n').includes(line), body);
  });

  it('lists no docs step, skipped for its own reason, among the steps test-first off skipped', async () => {
    const when = 'no doc describes the change';
    const docs = eventBuilders['step.skipped']({
      batchId: '12-1',
      stepId: 'docs',
      when,
      note: when,
    });
    const reason = 'it only rewords the help';
    const body = await openedAfter(subOrderOff(reason), ['gauge'], [docs]);
    const line = `Test-first was off, as the approved plan says: ${reason}. Not run: \`gauge\`.`;
    assert.ok(body.split('\n').includes(line), body);

    const onlyDocs = await openedAfter(subOrderOff(reason), [], [docs]);
    assert.match(onlyDocs, /\nBrewed by Foedrum with the recipe ale\.\n/);
    assert.doesNotMatch(onlyDocs, /Test-first was off/);
  });

  it('says nothing of test-first for a sub-order that skipped no step, as one that ran them before the plan could turn them off (ADR 0371)', async () => {
    const body = await openedAfter(subOrderOff('it only rewords the help'), []);
    assert.match(body, /\nBrewed by Foedrum with the recipe ale\.\n/);
    assert.doesNotMatch(body, /Test-first was off/);
  });

  it("writes the plan's reason on one line, linking nothing and leaving out what looks like a secret: regression test", async () => {
    // The plan's schema keeps the reason to one line; a tab is blank space that stays on it.
    const linking = await openedAfter(subOrderOff('it fixes #12\tfor @someone'), ['gauge']);
    const [line, ...more] = linking.split('\n').filter((each) => each.startsWith('Test-first'));
    assert.deepStrictEqual(more, []);
    // No closing keyword and no mention, as in the rest of the body.
    assert.equal(
      line,
      'Test-first was off, as the approved plan says: it #12 for someone. Not run: `gauge`.',
    );
    assert.doesNotMatch(linking, /fixes #12|@someone|\t/);
    // Built at run time, so no scanner takes this file for one that holds a token.
    const token = ['ghp', 'A1b2'.repeat(9)].join('_');
    const secret = await openedAfter(subOrderOff(`it keeps ${token}`), ['gauge']);
    assert.ok(!secret.includes(token));
    assert.match(
      secret,
      /Test-first was off, as the approved plan says: \[left out: a text of step plan that looks like a secret\]\./,
    );
  });

  it('says nothing of test-first for a batch that is no sub-order, its own recipe skipping the steps: regression test', async () => {
    const { actions, requests } = actionsWith();
    const [chosen, ...rest] = brewed;
    assert.ok(chosen);
    const skipped = eventBuilders['step.skipped']({
      batchId: '12-1',
      stepId: 'gauge',
      when: 'recipe.testFirst',
    });
    keysOf(fold([ordered, chosen, skipped, ...rest, ...opening]), actions);
    await actions.target.apply(open);
    assert.doesNotMatch(requests[0]?.request.body ?? '', /Test-first was off/);
  });

  it("names no Brewery issue in an unsplit Brewery order's pull request body (ADR 0296)", async () => {
    const { actions, requests } = actionsWith();
    keysOf(brewing(), actions);
    await actions.target.apply(open);
    const body = requests[0]?.request.body ?? '';
    assert.match(body, /\nBrewed by Foedrum with the recipe ale\.\n/);
    assert.doesNotMatch(body, /brewery/i);
    assert.doesNotMatch(body, /^Closes /m);
  });

  it('opens it without what the brewers handed over: the status comment names the command (ADR 0340, #1200)', async () => {
    const { actions, requests } = actionsWith();
    const handed: Event[] = [
      eventBuilders['step.scheduled']({
        batchId: '12-1',
        stepId: 'taste',
        attempt: 1,
        deadlineAt: '2026-10-15T13:00:00.000Z',
      }),
      eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: '12-1',
        stepId: 'taste',
        attempt: 1,
      }),
      eventBuilders['step.finished']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: '12-1',
        stepId: 'taste',
        attempt: 1,
        outcome: { kind: 'failed', retryable: true, reason: 'it failed' },
        handover: ['Only a handover says this'],
      }),
    ];
    keysOf(fold([ordered, ...brewed, ...handed, ...opening]), actions);
    await actions.target.apply(open);
    const body = requests[0]?.request.body ?? '';
    assert.match(body, /\nBrewed by Foedrum with the recipe ale\.\n/);
    assert.doesNotMatch(body, /Only a handover says this|What the brewers handed over/);
  });

  it("opens it from the bottle branch into the base, with the order's title and its one line", async () => {
    const { actions, requests, titles } = actionsWith();
    keysOf(brewing(), actions);
    assert.equal(await actions.target.apply(open), url);
    assert.deepEqual(titles, [{ issue: 12 }]);
    assert.equal(requests.length, 1);
    const [{ repo, request } = { repo: '', request: undefined }] = requests;
    assert.equal(repo, 'acme/api');
    assert.equal(request?.head, branch);
    assert.equal(request?.base, 'main');
    assert.equal(request?.title, 'Add a --json flag');
    assert.doesNotMatch(request?.body ?? '', /implement: Added --json|What each step reported/);
    // Its last line is the marker of the open's key, after its draft line.
    assert.match(
      request?.body ?? '',
      /\nOpens as a draft: [^\n]*\n\n<!-- foedrum:\["12-1","pull_request"\] sha256:[0-9a-f]{16} -->$/,
    );
  });

  it('opens it as a draft with the recipe, and no table of its attempts, when no step tasted it (ADR 0167, #1200)', async () => {
    const { actions, requests } = actionsWith();
    keysOf(brewing(), actions);
    await actions.target.apply(open);
    const request = requests[0]?.request;
    assert.equal(request?.draft, true);
    assert.match(request?.body ?? '', /\nBrewed by Foedrum with the recipe ale\.\n/);
    assert.doesNotMatch(request?.body ?? '', /\| Attempt|`implement #1`/);
  });

  it("says the attempts, the brewers' time and the tokens its receipts record in the line (#1200)", async () => {
    const { actions, requests } = actionsWith();
    const receipted = brewed.map((event) =>
      event.type === 'step.finished'
        ? {
            ...event,
            receipt: {
              complete: true,
              durationMs: 158_000,
              turns: 31,
              edits: 4,
              toolErrors: [],
              denied: [],
            },
            usage: {
              inputTokens: 1_000,
              outputTokens: 39_000,
              cacheReadTokens: 1_200_000,
              cacheWriteTokens: 100_000,
            },
          }
        : event,
    );
    keysOf(fold([ordered, ...receipted, ...opening]), actions);
    await actions.target.apply(open);
    assert.match(
      requests[0]?.request.body ?? '',
      /\nBrewed by Foedrum with the recipe ale: 1 attempt, 2m 38s of brewers' time, 1\.34M tokens\.\n/,
    );
  });

  it('opens it as a draft though every Taster approved and how it works is written (ADR 0350)', async () => {
    const { actions, requests } = actionsWith();
    const written = brewed.map((event) =>
      event.type === 'step.finished'
        ? {
            ...event,
            outcome: {
              kind: 'succeeded' as const,
              output: {
                status: 'done',
                summary: 'Added --json',
                assumptions: [],
                howItWorks: 'This touches the CLI.',
              },
            },
          }
        : event,
    );
    const tasted: Event[] = [
      eventBuilders['step.scheduled']({
        batchId: '12-1',
        stepId: 'taste',
        attempt: 1,
        deadlineAt: '2026-10-15T13:30:00.000Z',
      }),
      eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: '12-1',
        stepId: 'taste',
        attempt: 1,
      }),
      eventBuilders['step.finished']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: '12-1',
        stepId: 'taste',
        attempt: 1,
        outcome: {
          kind: 'succeeded',
          output: {
            status: 'done',
            summary: 'No defects',
            assumptions: [],
            verdict: 'approve',
            findings: [],
          },
        },
      }),
    ];
    keysOf(fold([ordered, ...written, ...tasted, ...opening]), actions);
    await actions.target.apply(open);
    // Its merge brief marks it ready, once its checks passed.
    assert.equal(requests[0]?.request.draft, true);
  });

  it("leaves out leftover text that looks like a secret, but not a commit the batch's state records (#235, #1200)", async () => {
    const { actions, requests } = actionsWith();
    const token = ['ghp', 'A1b2'.repeat(9)].join('_');
    const finding = (why: string) => ({
      severity: 'minor',
      why,
      introduced: true,
      confidence: 0.9,
      file: 'src/a.ts',
    });
    const reported = brewed.map((event) =>
      event.type === 'step.finished'
        ? {
            ...event,
            outcome: {
              kind: 'succeeded' as const,
              output: {
                status: 'done',
                summary: 'Tasted',
                assumptions: [],
                verdict: 'approve',
                findings: [finding(`Started at ${other}`), finding(`Key ${token}`)],
              },
            },
          }
        : event,
    );
    keysOf(fold([ordered, ...reported, ...opening]), actions);
    await actions.target.apply(open);
    const body = requests[0]?.request.body ?? '';
    assert.match(
      body,
      new RegExp(`\\nimplement: open: minor in src/a\\.ts: Started at ${other}\\n`),
    );
    assert.match(
      body,
      /\nimplement: open: minor in src\/a\.ts: \[left out: a text of step implement that looks like a secret\]\n/,
    );
    assert.doesNotMatch(body, /ghp|A1b2/);
  });

  it('closes a claimed issue in its own repository, reading its title there', async () => {
    const { actions, requests, titles } = actionsWith();
    keysOf(brewing({ issue: 7, repo: 'acme/api' } as { issue: number }), actions);
    await actions.target.apply(open);
    assert.deepEqual(titles, [{ issue: 7, repo: 'acme/api' }]);
    assert.match(requests[0]?.request.body ?? '', /\nCloses acme\/api#7\n\n<!-- foedrum:/);
  });

  it('finds the pull request the Brewery opened from the bottle branch', async () => {
    const { actions, requests } = actionsWith({ opened: { [branch]: url } });
    keysOf(brewing(), actions);
    assert.deepEqual(await actions.target.find(open), { result: url });
    assert.equal(requests.length, 0);
  });

  describe("the pull requests an earlier batch's name left on the branch (ADR 0507)", () => {
    const earlier = 'https://github.com/acme/api/pull/7';
    const pushedState = fold([
      ordered,
      ...brewed,
      ...opening,
      eventBuilders['effect.applied']({ key: push, result: { branch, commit: tip, from } }),
    ]);

    it("does not find a closed pull request of an ended batch as the batch's own, and opens a new one", async () => {
      const { actions, requests } = actionsWith({
        held: { [branch]: [{ url: earlier, open: false, commit: other }] },
      });
      keysOf(pushedState, actions);
      assert.equal(await actions.target.find(open), undefined);
      assert.equal(await actions.target.apply(open), url);
      assert.equal(requests.length, 1);
      assert.equal(requests[0]?.request.head, branch);
    });

    it('finds the open pull request when closed ones of ended batches are listed before it', async () => {
      const { actions, requests } = actionsWith({
        opened: { [branch]: url },
        held: { [branch]: [{ url: earlier, open: false, commit: other }] },
      });
      keysOf(pushedState, actions);
      assert.deepEqual(await actions.target.find(open), { result: url });
      assert.equal(requests.length, 0);
    });

    it('finds an open pull request from the branch whatever its head commit is (regression test)', async () => {
      const { actions } = actionsWith({
        held: { [branch]: [{ url: earlier, open: true, commit: other }] },
      });
      keysOf(pushedState, actions);
      assert.deepEqual(await actions.target.find(open), { result: earlier });
    });

    it('finds a closed pull request whose head is the commit the batch pushed (regression test)', async () => {
      const { actions, requests } = actionsWith({
        held: { [branch]: [{ url: earlier, open: false, commit: tip }] },
      });
      keysOf(pushedState, actions);
      assert.deepEqual(await actions.target.find(open), { result: earlier });
      assert.equal(requests.length, 0);
    });
  });

  it('refuses an answer that is not a pull request URL without credentials', async () => {
    for (const answer of [
      'http://github.com/acme/api/pull/9',
      'https://x:y@github.com/acme/api/pull/9',
    ]) {
      const { actions } = actionsWith({ answer });
      keysOf(brewing(), actions);
      await assert.rejects(actions.target.apply(open), /not a pull request URL/);
    }
  });

  it('refuses the URL of a pull request that opened draftless when it is not one', async () => {
    const code = actionsWith();
    code.host.open = async () => ({ url: 'http://github.com/acme/api/pull/9', draftless: true });
    keysOf(brewing(), code.actions);
    await assert.rejects(code.actions.target.apply(open), /not a pull request URL/);
  });

  it('refuses a pull request it found whose URL is not one without credentials', async () => {
    for (const answer of [
      'http://github.com/acme/api/pull/9',
      'https://x:y@github.com/acme/api/pull/9',
    ]) {
      const { actions } = actionsWith({ opened: { [branch]: answer } });
      keysOf(brewing(), actions);
      await assert.rejects(actions.target.find(open), /not a pull request URL/);
    }
  });

  it('refuses a key it did not call for', async () => {
    const { actions } = actionsWith();
    await assert.rejects(
      actions.target.apply(open),
      /No pull request effect \["12-1","pull_request"\] is due/,
    );
  });
});

describe('pullRequestActions: how the attempt ends', () => {
  it('succeeds with the pull request the ledger recorded', () => {
    const { actions } = actionsWith();
    const state = fold([
      ordered,
      ...brewed,
      ...opening,
      eventBuilders['effect.applied']({ key: push, result: { branch, commit: tip, from } }),
      eventBuilders['effect.applied']({ key: open, result: url }),
    ]);
    assert.deepEqual(actions.ending(state, action), {
      kind: 'succeeded',
      output: { pullRequest: url },
    });
  });

  it('fails retryably while the ledger has no pull request yet', () => {
    const { actions } = actionsWith();
    const state = fold([
      ordered,
      ...brewed,
      ...opening,
      eventBuilders['effect.applied']({ key: push, result: { branch, commit: tip, from } }),
    ]);
    assert.deepEqual(actions.ending(state, action), {
      kind: 'failed',
      retryable: true,
      reason: 'the ledger has no pull request of batch 12-1',
    });
  });

  it('fails for good when there was nothing to push', () => {
    const { actions } = actionsWith();
    const state = fold([ordered, brewed[0] as Event, ...opening]);
    assert.deepEqual(actions.ending(state, action), {
      kind: 'failed',
      retryable: false,
      reason:
        'batch 12-1 has no commits to open a pull request with: no attempt that succeeded made a worktree',
    });
  });

  it('fails for good when the batch writes in a repository the Brewery does not list', () => {
    const { actions } = actionsWith();
    const state = brewing({ issue: 7, repo: 'acme/web' } as { issue: number });
    assert.deepEqual(actions.due(state, action), []);
    assert.deepEqual(actions.ending(state, action), {
      kind: 'failed',
      retryable: false,
      reason: 'batch 12-1 writes in acme/web, which the Brewery does not list',
    });
  });

  it('fails for good when a Brewery order names no repository and the Brewery has several', () => {
    const pushed = fakePush();
    const actions = pullRequestActions({
      brewery: 'acme/brewery',
      repositories: [
        { repo: 'acme/api', base: 'main', push: pushed.target },
        { repo: 'acme/web', base: 'main', push: pushed.target },
      ],
      host: fakeHost().host,
      orderTitle: async () => 'Add a --json flag',
      visibility: () => 'public',
    });
    const state = brewing();
    assert.deepEqual(actions.due(state, action), []);
    assert.deepEqual(actions.ending(state, action), {
      kind: 'failed',
      retryable: false,
      reason: 'batch 12-1 names no repository, and the Brewery has 2',
    });
  });
});

describe('pullRequestActions: a push that cannot carry the batch (review of #198)', () => {
  it('records a task tree at the base as nothing to push, pushes nothing, and fails for good', async () => {
    const { actions, pushes } = actionsWith({ main: tip });
    keysOf(brewing(), actions);
    const nothing = { branch, commit: tip, from, empty: true };
    assert.deepEqual(await actions.target.find(push), { result: nothing });
    assert.deepEqual(await actions.target.apply(push), nothing);
    assert.deepEqual(pushes, []);
    const state = fold([
      ordered,
      ...brewed,
      ...opening,
      eventBuilders['effect.applied']({ key: push, result: nothing }),
    ]);
    assert.deepEqual(actions.due(state, action), []);
    assert.deepEqual(actions.ending(state, action), {
      kind: 'failed',
      retryable: false,
      reason: 'batch 12-1 has no commits beyond main to open a pull request with',
    });
  });

  it('fails for good when the task tree moved after the push, as a rewind moves it', () => {
    const { actions } = actionsWith();
    const earlier = 'refs/heads/foedrum/12-1/plan/1';
    const state = fold([
      ordered,
      ...brewed,
      ...opening,
      eventBuilders['effect.applied']({
        key: push,
        result: { branch, commit: other, from: earlier },
      }),
    ]);
    assert.deepEqual(actions.due(state, action), []);
    assert.deepEqual(actions.ending(state, action), {
      kind: 'failed',
      retryable: false,
      reason: `batch 12-1 pushed ${earlier} for its pull request, and its task tree has moved to ${from} since: updating an open bottle is not supported yet`,
    });
  });
});

describe('pullRequestActions: the recorded push is read by its schema (review of #198)', () => {
  it('fails for good on a recorded push that is not one the engine records', () => {
    for (const result of [{ from: 5 }, { branch, commit: 'HEAD', from }, 'pushed']) {
      const { actions } = actionsWith();
      const state = fold([
        ordered,
        ...brewed,
        ...opening,
        eventBuilders['effect.applied']({ key: push, result }),
      ]);
      assert.deepEqual(actions.due(state, action), []);
      assert.deepEqual(actions.ending(state, action), {
        kind: 'failed',
        retryable: false,
        reason: 'the ledger holds a push of batch 12-1 that is not one the engine records',
      });
    }
  });
});

describe('pullRequestActions: a task tree the base has moved past (review of #198)', () => {
  it('records it as nothing to push: the base already holds every commit of it', async () => {
    const { actions, pushes } = actionsWith({ behind: [tip] });
    keysOf(brewing(), actions);
    const nothing = { branch, commit: tip, from, empty: true };
    assert.deepEqual(await actions.target.apply(push), nothing);
    assert.deepEqual(await actions.target.find(push), { result: nothing });
    assert.deepEqual(pushes, []);
  });
});

describe('pullRequestActions: the base as the remote has it now (ADR 0090)', () => {
  const moved = 'e'.repeat(40);

  it("records a task tree the remote's base holds as nothing to push, while the clone's origin/main is behind", async () => {
    const { actions, pushes, scans } = actionsWith({ main: base, fetched: moved, behind: [tip] });
    keysOf(brewing(), actions);
    const nothing = { branch, commit: tip, from, empty: true };
    assert.deepEqual(await actions.target.find(push), { result: nothing });
    assert.deepEqual(await actions.target.apply(push), nothing);
    assert.deepEqual(pushes, []);
    assert.deepEqual(scans, []);
  });

  it("scans from the base the empty check read, not from the clone's origin/main", async () => {
    const { actions, asked, pushes, scans } = actionsWith({ main: base, fetched: moved });
    keysOf(brewing(), actions);
    assert.deepEqual(await actions.target.apply(push), { branch, commit: tip, from });
    assert.deepEqual(scans, [`${moved}..${tip}`]);
    assert.deepEqual(pushes, [`${tip} ${branch}`]);
    assert.equal(asked.includes('fetch main'), true);
    assert.equal(asked.includes('origin/main'), false);
  });
});

describe('pullRequestActions: the secret scan before the push (ADR 0079)', () => {
  const found: ScanFinding[] = [
    { commit: tip, place: 'message', kind: 'GitHub token' },
    { commit: other, place: 'notes/aws.txt', kind: 'AWS access key id' },
  ];
  const summary =
    'the push of batch 12-1 stopped before anything left the machine: its commits hold what looks like a secret, or what the scan cannot read: ' +
    `commit ${tip}, GitHub token in message; commit ${other}, AWS access key id in notes/aws.txt`;

  it('scans every commit from the base to the tip, then pushes a clean task tree as before', async () => {
    const { actions, pushes, scans } = actionsWith();
    keysOf(brewing(), actions);
    assert.deepEqual(await actions.target.apply(push), { branch, commit: tip, from });
    assert.deepEqual(scans, [`${base}..${tip}`]);
    assert.deepEqual(pushes, [`${tip} ${branch}`]);
  });

  it('records what the scan found instead of pushing', async () => {
    const { actions, pushes } = actionsWith({ found });
    keysOf(brewing(), actions);
    assert.deepEqual(await actions.target.apply(push), {
      branch,
      commit: tip,
      from,
      refused: found,
    });
    assert.deepEqual(pushes, []);
  });

  it('still scans from the base, not from the start of the attempt whose own scan passed, and refuses what it finds (ADR 0187)', async () => {
    const { actions, pushes, scans } = actionsWith({ found });
    // implement#1's commits held a secret, and implement#2, its retry, passed its own scan.
    const [chosen, scheduled, started] = brewed as [Event, Event, Event];
    const retry = { batchId: '12-1', stepId: 'implement', attempt: 2 };
    const state = fold([
      ordered,
      chosen,
      scheduled,
      started,
      eventBuilders['step.finished']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: '12-1',
        stepId: 'implement',
        attempt: 1,
        outcome: {
          kind: 'failed',
          retryable: true,
          reason: `the attempt's commits hold what looks like a secret, or what the scan cannot read (ADR 0187): commit ${tip.slice(0, 12)}, GitHub token in message`,
          secrets: true,
        },
      }),
      eventBuilders['step.scheduled']({
        ...retry,
        deadlineAt: '2026-10-15T13:00:00.000Z',
        retry: true,
      }),
      eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        ...retry,
        worktree: {
          repo: 'acme/api',
          path: '/work/acme.api/12-1/implement/2',
          branch: 'foedrum/12-1/implement/2',
          commit: other,
        },
      }),
      eventBuilders['step.finished']({
        at: '2026-10-15T12:00:00.000Z',
        ...retry,
        outcome: {
          kind: 'succeeded',
          output: { status: 'done', summary: 'Added --json', assumptions: [] },
        },
      }),
      ...opening,
    ]);
    keysOf(state, actions);
    const result = await actions.target.apply(push);
    // The task tree is implement#2's, which started at `other`: its own scan read only what came
    // after it; the push reads every commit from the base.
    assert.deepEqual(scans, [`${base}..${tip}`]);
    assert.equal((result as { from?: string }).from, 'refs/heads/foedrum/12-1/implement/2');
    assert.deepEqual((result as { refused?: ScanFinding[] }).refused, found);
    assert.deepEqual(pushes, []);
  });

  it('scans nothing when there is nothing to push', async () => {
    const { actions, scans } = actionsWith({ main: tip, found });
    keysOf(brewing(), actions);
    assert.equal(((await actions.target.apply(push)) as { empty?: true }).empty, true);
    assert.deepEqual(scans, []);
  });

  it('records at most 50 findings', async () => {
    const many = Array.from({ length: 60 }, (_, i) => ({
      commit: tip,
      place: `f${i}.txt`,
      kind: 'GitHub token',
    }));
    const { actions } = actionsWith({ found: many });
    keysOf(brewing(), actions);
    const result = (await actions.target.apply(push)) as { refused: ScanFinding[] };
    assert.deepEqual(result.refused, many.slice(0, 50));
  });

  it('blocks the attempt on its environment for good, naming each commit, place and kind, and opens no pull request', () => {
    const { actions } = actionsWith();
    const state = fold([
      ordered,
      ...brewed,
      ...opening,
      eventBuilders['effect.applied']({
        key: push,
        result: { branch, commit: tip, from, refused: found },
      }),
    ]);
    assert.deepEqual(actions.due(state, action), []);
    assert.deepEqual(actions.ending(state, action), {
      kind: 'blocked',
      blockerKind: 'environment',
      summary,
      refused: { commit: tip, findings: found },
    });
  });

  it('ends with the commit the push would have sent and every finding the ledger kept, for the Stuck reason (ADR 0418)', () => {
    const { actions } = actionsWith();
    const kept: ScanFinding[] = [
      { commit: other, place: 'notes/aws.txt', line: 3, kind: 'AWS access key id' },
      { commit: tip, place: 'logo.png', kind: 'binary file' },
    ];
    const state = fold([
      ordered,
      ...brewed,
      ...opening,
      eventBuilders['effect.applied']({
        key: push,
        result: { branch, commit: tip, from, refused: kept },
      }),
    ]);
    const ending = actions.ending(state, action);
    assert.deepEqual(ending.kind === 'blocked' ? ending.refused : undefined, {
      commit: tip,
      findings: kept,
    });
  });

  it('names the first three findings and counts the rest', () => {
    const { actions } = actionsWith();
    const five = ['a', 'b', 'c', 'd', 'e'].map((name) => ({
      commit: tip,
      place: `${name}.txt`,
      kind: 'GitHub token',
    }));
    const state = fold([
      ordered,
      ...brewed,
      ...opening,
      eventBuilders['effect.applied']({
        key: push,
        result: { branch, commit: tip, from, refused: five },
      }),
    ]);
    const ending = actions.ending(state, action);
    assert.equal(ending.kind, 'blocked');
    assert.match(
      ending.kind === 'blocked' ? ending.summary : '',
      new RegExp(`commit ${tip}, GitHub token in c.txt; and 2 more$`),
    );
  });

  // A place named like a key, followed by a colon and the finding's kind, reads as a key's value.
  it('names each place so that a file named like a credential reads as no secret itself', () => {
    const { actions } = actionsWith();
    const named = ['token', 'header secret', 'password'].map((place) => ({
      commit: tip,
      place,
      kind: 'GitHub token',
    }));
    const state = fold([
      ordered,
      ...brewed,
      ...opening,
      eventBuilders['effect.applied']({
        key: push,
        result: { branch, commit: tip, from, refused: named },
      }),
    ]);
    const ending = actions.ending(state, action);
    const stopped = ending.kind === 'blocked' ? ending.summary : '';
    assert.equal(
      withoutSecrets(stopped, 'open-pull-request', knownCommits(state, '12-1')),
      stopped,
    );
  });
});

describe('pullRequestActions: the push of a commit a person allowed (ADR 0420)', () => {
  const found: ScanFinding[] = [{ commit: tip, place: 'notes/aws.txt', kind: 'GitHub token' }];
  const allowedPush = () => effectKey.encode(allowedPushKey('12-1'));
  const again = { ...action, attempt: 2 };
  /** The push of `tip` refused, then allowed for `commit`, and the step's second attempt started. */
  const allowedFor = (commit: string, ...ledger: Event[]): State =>
    fold([
      ordered,
      ...brewed,
      ...opening,
      eventBuilders['effect.applied']({
        key: push,
        result: { branch, commit: tip, from, refused: found },
      }),
      eventBuilders['step.finished']({
        at: '2026-10-15T12:00:00.000Z',
        ...action,
        outcome: { kind: 'failed', retryable: false, reason: 'the push was refused' },
      }),
      eventBuilders['push.allowed']({
        batchId: '12-1',
        stepId: 'open-pull-request',
        commit,
        why: 'a fake token built in a test fixture',
        by: 'ada',
        via: 'terminal',
      }),
      eventBuilders['step.scheduled']({ ...again, deadlineAt: '2026-10-15T15:00:00.000Z' }),
      eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...again }),
      ...ledger,
    ]);

  it('keys the push after an allowance apart from the push of each round', () => {
    assert.deepEqual(allowedPushKey('12-1'), { batchId: '12-1', effect: 'push.allowed' });
    assert.deepEqual(allowedPushKey('12-1', 2), { batchId: '12-1', effect: 'push.2.allowed' });
  });

  it('pushes the allowed commit under its own key, without scanning it', async () => {
    const { actions, pushes, scans } = actionsWith({ found });
    const state = allowedFor(tip);
    assert.deepEqual(
      actions.due(state, again).map((key) => effectKey.encode(key)),
      [allowedPush(), open],
    );
    assert.deepEqual(await actions.target.apply(allowedPush()), { branch, commit: tip, from });
    assert.deepEqual(scans, []);
    assert.deepEqual(pushes, [`${tip} ${branch}`]);
  });

  it('scans a commit that is not the allowed one, and refuses what it finds', async () => {
    // The task tree now resolves to `other`, which nobody allowed.
    const { actions, pushes, scans } = actionsWith({ found, commits: { [from]: other } });
    actions.due(allowedFor(tip), again);
    assert.deepEqual(await actions.target.apply(allowedPush()), {
      branch,
      commit: other,
      from,
      refused: found,
    });
    assert.deepEqual(scans, [`${base}..${other}`]);
    assert.deepEqual(pushes, []);
  });

  it('calls for no push when the allowance names another commit than the refused one', () => {
    const { actions } = actionsWith({ found });
    const ending = actions.ending(allowedFor(other), again);
    assert.deepEqual(actions.due(allowedFor(other), again), []);
    assert.equal(ending.kind, 'blocked');
  });

  it("reads the allowed key's push before the refused one: the push went", () => {
    const state = allowedFor(
      tip,
      eventBuilders['effect.applied']({
        key: allowedPush(),
        result: { branch, commit: tip, from },
      }),
    );
    assert.deepEqual(latestPush(state, '12-1'), { branch, commit: tip, from });
  });

  it('blocks again with what the allowed key refused', () => {
    const { actions } = actionsWith();
    const refusedAgain = [{ commit: other, place: 'a.txt', kind: 'GitHub token' }];
    const state = allowedFor(
      tip,
      eventBuilders['effect.applied']({
        key: allowedPush(),
        result: { branch, commit: other, from, refused: refusedAgain },
      }),
    );
    const ending = actions.ending(state, again);
    assert.deepEqual(ending.kind === 'blocked' ? ending.refused : undefined, {
      commit: other,
      findings: refusedAgain,
    });
  });
});

describe('pullRequestActions: what to look at before merging (ADR 0384)', () => {
  const at = (commit: string, files: Record<string, string>) =>
    Object.fromEntries(Object.entries(files).map(([path, text]) => [`${commit}:${path}`, text]));
  const npm = (dependencies: Record<string, string>, extra: object = {}) =>
    JSON.stringify({ name: 'api', dependencies, ...extra });

  it('records a dependency the change adds, removes or changes, in a manifest a reader reads', async () => {
    const { actions, reads } = actionsWith({
      touched: ['README.md', 'package.json', 'svc/package.json', 'old/package.json'],
      files: {
        ...at(other, {
          'package.json': npm({ zod: '3.23.0', 'left-pad': '1.0.0' }),
          'old/package.json': npm({ lib: 'file:../lib' }),
        }),
        ...at(tip, {
          'package.json': npm({ zod: '3.24.0', undici: '6.0.0' }),
          'svc/package.json': npm({ lib: 'github:acme/lib#v2' }),
        }),
      },
    });
    keysOf(brewing(), actions);
    assert.deepEqual(await actions.target.apply(push), {
      branch,
      commit: tip,
      from,
      look: {
        dependencies: {
          count: 5,
          changes: [
            {
              manifest: 'package.json',
              kind: 'changed',
              name: 'zod',
              from: '3.23.0',
              to: '3.24.0',
            },
            { manifest: 'package.json', kind: 'added', name: 'undici', to: '6.0.0' },
            { manifest: 'package.json', kind: 'removed', name: 'left-pad', from: '1.0.0' },
            { manifest: 'svc/package.json', kind: 'added', name: 'lib', to: 'github:acme/lib#v2' },
            { manifest: 'old/package.json', kind: 'removed', name: 'lib', from: 'lib' },
          ],
        },
      },
    });
    // Only the manifests a reader matches are read, at both ends of the change.
    assert.deepEqual(reads.sort(), [
      `${tip}:old/package.json`,
      `${tip}:package.json`,
      `${tip}:svc/package.json`,
      `${other}:old/package.json`,
      `${other}:package.json`,
      `${other}:svc/package.json`,
    ]);
  });

  it('records nothing of a manifest whose dependencies stay as they were', async () => {
    const { actions, reads } = actionsWith({
      touched: ['package.json'],
      files: {
        ...at(other, { 'package.json': npm({ zod: '3.23.0' }, { scripts: { test: 'a' } }) }),
        ...at(tip, { 'package.json': npm({ zod: '3.23.0' }, { scripts: { test: 'b' } }) }),
      },
    });
    keysOf(brewing(), actions);
    assert.deepEqual(await actions.target.apply(push), { branch, commit: tip, from });
    assert.equal(reads.length, 2);
  });

  it('records each manifest it cannot read with the commit, and nothing else of it', async () => {
    const { actions } = actionsWith({
      touched: ['package.json', 'App/App.csproj'],
      files: {
        ...at(other, {
          'package.json': npm({ zod: '3.23.0' }),
          'App/App.csproj': '<Project></Project>',
        }),
        ...at(tip, { 'package.json': '[]' }),
        [`${tip}:App/App.csproj`]: { unread: 'it is larger than 1 MiB' },
      },
    });
    keysOf(brewing(), actions);
    assert.deepEqual(await actions.target.apply(push), {
      branch,
      commit: tip,
      from,
      look: {
        dependencies: {
          count: 2,
          changes: [
            { manifest: 'package.json', kind: 'unread', at: tip, why: 'it is not a JSON object' },
            { manifest: 'App/App.csproj', kind: 'unread', at: tip, why: 'it is larger than 1 MiB' },
          ],
        },
      },
    });
  });

  it('records a changed lock file by its name, at any depth, without reading it', async () => {
    const locks = [
      'package-lock.json',
      'web/npm-shrinkwrap.json',
      'yarn.lock',
      'pnpm-lock.yaml',
      'Cargo.lock',
      'go.sum',
      'App/packages.lock.json',
      'bun.lock',
    ];
    const { actions, reads } = actionsWith({
      touched: [...locks, 'package-lock.json.md', 'docs/yarn.lock.txt', 'go.mod.sum'],
    });
    keysOf(brewing(), actions);
    assert.deepEqual(await actions.target.apply(push), {
      branch,
      commit: tip,
      from,
      look: { locks: { count: locks.length, files: locks } },
    });
    assert.deepEqual(reads, []);
  });

  it('records a changed CI file of the fixed list', async () => {
    const ci = [
      '.github/workflows/ci.yml',
      '.github/actions/setup/action.yml',
      'azure-pipelines.yml',
      '.circleci/config.yml',
      'Jenkinsfile',
    ];
    const { actions } = actionsWith({
      touched: [...ci, 'github/workflows/ci.yml', 'web/azure-pipelines.yml', 'docs/Jenkinsfile'],
    });
    keysOf(brewing(), actions);
    assert.deepEqual(await actions.target.apply(push), {
      branch,
      commit: tip,
      from,
      look: { ci: { count: ci.length, files: ci } },
    });
  });

  it('records a changed file in a folder named migrations, in any case', async () => {
    const migrations = ['db/migrations/0003.sql', 'src/Data/Migrations/Init.cs', 'migrations/a.py'];
    const { actions } = actionsWith({
      touched: [...migrations, 'migrations.md', 'db/migrate/x.rb', 'db/migrationsx/a.sql'],
    });
    keysOf(brewing(), actions);
    assert.deepEqual(await actions.target.apply(push), {
      branch,
      commit: tip,
      from,
      look: { migrations: { count: migrations.length, files: migrations } },
    });
  });

  it('keeps the first 50 of each kind and counts them all', async () => {
    const many = Array.from({ length: 60 }, (_, n) => `db/migrations/${n}.sql`);
    const { actions } = actionsWith({ touched: many });
    keysOf(brewing(), actions);
    assert.deepEqual(await actions.target.apply(push), {
      branch,
      commit: tip,
      from,
      look: { migrations: { count: 60, files: many.slice(0, 50) } },
    });
  });

  it('reads the first 64 changed manifests and counts the rest as not read', async () => {
    const manifests = Array.from({ length: 66 }, (_, n) => `m${n}/package.json`);
    const { actions, reads } = actionsWith({
      touched: manifests,
      files: Object.fromEntries(manifests.map((path) => [`${tip}:${path}`, npm({ zod: '4.0.0' })])),
    });
    keysOf(brewing(), actions);
    const added = (manifest: string) => ({ manifest, kind: 'added', name: 'zod', to: '4.0.0' });
    assert.deepEqual(await actions.target.apply(push), {
      branch,
      commit: tip,
      from,
      look: {
        dependencies: { count: 64, changes: manifests.slice(0, 50).map(added), left: 2 },
      },
    });
    assert.equal(reads.length, 128);
  });

  it('counts the manifests not read when the ones it read change no dependency (review of #1015)', async () => {
    const manifests = Array.from({ length: 66 }, (_, n) => `m${n}/package.json`);
    const same = npm({ zod: '4.0.0' });
    const { actions } = actionsWith({
      touched: manifests,
      files: Object.fromEntries(
        manifests.flatMap((path) => [
          [`${other}:${path}`, same],
          [`${tip}:${path}`, same],
        ]),
      ),
    });
    keysOf(brewing(), actions);
    assert.deepEqual(await actions.target.apply(push), {
      branch,
      commit: tip,
      from,
      look: { dependencies: { count: 0, changes: [], left: 2 } },
    });
  });

  it("records a manifest it cannot read at the change's start with that commit: regression test", async () => {
    const { actions } = actionsWith({
      touched: ['package.json'],
      files: {
        ...at(other, { 'package.json': '[]' }),
        ...at(tip, { 'package.json': npm({ zod: '3.24.0' }) }),
      },
    });
    keysOf(brewing(), actions);
    assert.deepEqual(await actions.target.apply(push), {
      branch,
      commit: tip,
      from,
      look: {
        dependencies: {
          count: 1,
          changes: [
            { manifest: 'package.json', kind: 'unread', at: other, why: 'it is not a JSON object' },
          ],
        },
      },
    });
  });

  it('names a dependency once with each side its manifest gives, and one with no version as any version: regression test', async () => {
    const { actions } = actionsWith({
      touched: ['package.json'],
      files: at(tip, {
        'package.json': npm({ zod: '3.24.0' }, { devDependencies: { zod: '3.25.0', lib: '' } }),
      }),
    });
    keysOf(brewing(), actions);
    assert.deepEqual(await actions.target.apply(push), {
      branch,
      commit: tip,
      from,
      look: {
        dependencies: {
          count: 2,
          changes: [
            { manifest: 'package.json', kind: 'added', name: 'zod', to: '3.24.0, 3.25.0' },
            { manifest: 'package.json', kind: 'added', name: 'lib', to: 'any version' },
          ],
        },
      },
    });
  });

  it('names a side its manifest gives twice once, and skips a dependency with no name: regression test', async () => {
    const { actions } = actionsWith({
      touched: ['package.json'],
      files: at(tip, {
        'package.json': npm({ zod: '3.24.0', '': '1.0.0' }, { devDependencies: { zod: '3.24.0' } }),
      }),
    });
    keysOf(brewing(), actions);
    assert.deepEqual(await actions.target.apply(push), {
      branch,
      commit: tip,
      from,
      look: {
        dependencies: {
          count: 1,
          changes: [{ manifest: 'package.json', kind: 'added', name: 'zod', to: '3.24.0' }],
        },
      },
    });
  });

  it("passes the push effect's signal to every file read: regression test", async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const pushed = fakePush(undefined, undefined, undefined, undefined, undefined, [
      'package.json',
    ]);
    const actions = pullRequestActions({
      brewery: 'acme/brewery',
      repositories: [
        {
          repo: 'acme/api',
          base: 'main',
          push: {
            ...pushed.target,
            fileAt: async (_commit, _path, signal) => {
              signals.push(signal);
              return undefined;
            },
          },
        },
      ],
      host: fakeHost().host,
      orderTitle: async () => 'Add a --json flag',
      visibility: () => 'public',
    });
    keysOf(brewing(), actions);
    const { signal } = new AbortController();
    await actions.target.apply(push, signal);
    assert.deepEqual(
      signals.map((each) => each === signal),
      [true, true],
    );
  });

  it('fails the push effect, pushing nothing, when git cannot give a manifest: regression test', async () => {
    const pushed = fakePush(undefined, undefined, undefined, undefined, undefined, [
      'package.json',
    ]);
    const actions = pullRequestActions({
      brewery: 'acme/brewery',
      repositories: [
        {
          repo: 'acme/api',
          base: 'main',
          push: {
            ...pushed.target,
            fileAt: async () => {
              throw new Error('git ls-tree failed: fatal: bad object');
            },
          },
        },
      ],
      host: fakeHost().host,
      orderTitle: async () => 'Add a --json flag',
      visibility: () => 'public',
    });
    keysOf(brewing(), actions);
    await assert.rejects(actions.target.apply(push), {
      message: 'git ls-tree failed: fatal: bad object',
    });
    assert.deepEqual(pushed.pushes, []);
  });
});

describe('pullRequestActions: how large the change is (ADR 0422)', () => {
  const sized = [
    { path: 'package-lock.json', lines: 900 },
    { path: 'src/a.ts', lines: 12 },
    { path: 'logo.png' },
    { path: 'src/b.ts', lines: 30 },
  ];
  const size = {
    lines: 42,
    files: 3,
    largest: [
      { path: 'src/b.ts', lines: 30 },
      { path: 'src/a.ts', lines: 12 },
    ],
  };

  it('records the size of the change from where it starts to the commit pushed, lock files left out', async () => {
    const { actions, sizes } = actionsWith({ sized });
    keysOf(brewing(), actions);
    assert.deepEqual(await actions.target.apply(push), { branch, commit: tip, from, size });
    // The batch started at its first attempt's commit.
    assert.deepEqual(sizes, [`${other}..${tip}`]);
  });

  it('records the size on a push it finds too', async () => {
    const { actions } = actionsWith({ sized, remote: { [branch]: tip } });
    keysOf(brewing(), actions);
    assert.deepEqual(await actions.target.find(push), {
      result: { branch, commit: tip, from, size },
    });
  });
});

describe('pullRequestActions: the sensitive paths the change touches (ADR 0201)', () => {
  const sensitivePaths = ['.github/workflows/**', 'src/auth/**'];
  const touched = ['src/auth/login.ts', 'README.md', '.github/workflows/ci.yml'];
  const sensitive = { count: 2, files: ['src/auth/login.ts', '.github/workflows/ci.yml'] };
  // The CI file is also one to look at before merging.
  const look = { ci: { count: 1, files: ['.github/workflows/ci.yml'] } };

  it('records the files that match, as git named them, from where the change starts to the commit pushed', async () => {
    const { actions, diffs, pushes } = actionsWith({ sensitivePaths, touched });
    keysOf(brewing(), actions);
    assert.deepEqual(await actions.target.apply(push), {
      branch,
      commit: tip,
      from,
      sensitive,
      look,
    });
    // The batch started at its first attempt's commit.
    assert.deepEqual(diffs, [`${other}..${tip}`]);
    assert.deepEqual(pushes, [`${tip} ${branch}`]);
  });

  it('lets a wildcard match a file or folder whose name starts with a dot (review of #523)', async () => {
    const { actions } = actionsWith({
      sensitivePaths: ['src/auth/**', '**/*.yml', 'config/*'],
      touched: [
        'src/auth/.env',
        '.github/workflows/ci.yml',
        'config/.npmrc',
        'src/authx.ts',
        'a.yaml',
      ],
    });
    keysOf(brewing(), actions);
    assert.deepEqual(await actions.target.apply(push), {
      branch,
      commit: tip,
      from,
      sensitive: {
        count: 3,
        files: ['src/auth/.env', '.github/workflows/ci.yml', 'config/.npmrc'],
      },
      look,
    });
  });

  it('matches a dot the glob writes only with a dot, also inside braces or a class, and keeps case (review of #523)', async () => {
    const { actions } = actionsWith({
      sensitivePaths: ['.github/workflows/**', '{.env,.npmrc}', '[.]secrets', 'src/auth/**'],
      touched: [
        'github/workflows/ci.yml',
        '.env',
        'env',
        '.npmrc',
        '.secrets',
        'src/Auth/login.ts',
        '.github/workflows/ci.yml',
      ],
    });
    keysOf(brewing(), actions);
    assert.deepEqual(await actions.target.apply(push), {
      branch,
      commit: tip,
      from,
      sensitive: {
        count: 4,
        files: ['.env', '.npmrc', '.secrets', '.github/workflows/ci.yml'],
      },
      look,
    });
  });

  it('records them on a push it finds too', async () => {
    const { actions } = actionsWith({ sensitivePaths, touched, remote: { [branch]: tip } });
    keysOf(brewing(), actions);
    assert.deepEqual(await actions.target.find(push), {
      result: { branch, commit: tip, from, sensitive, look },
    });
  });

  it('records nothing when the change touches none of them', async () => {
    const { actions, diffs } = actionsWith({ sensitivePaths, touched: ['README.md'] });
    keysOf(brewing(), actions);
    assert.deepEqual(await actions.target.apply(push), { branch, commit: tip, from });
    assert.equal(diffs.length, 1);
  });

  it('reads the diff for what to look at before merging when the repository names no sensitive paths (ADR 0384)', async () => {
    for (const paths of [undefined, []]) {
      const { actions, diffs } = actionsWith({
        touched,
        ...(paths === undefined ? {} : { sensitivePaths: paths }),
      });
      keysOf(brewing(), actions);
      assert.deepEqual(await actions.target.apply(push), { branch, commit: tip, from, look });
      assert.deepEqual(diffs, [`${other}..${tip}`]);
    }
  });

  it('reads no diff for a push the scan refused, nor for nothing to push', async () => {
    const found: ScanFinding[] = [{ commit: tip, place: 'message', kind: 'GitHub token' }];
    const refused = actionsWith({ sensitivePaths, touched, found });
    keysOf(brewing(), refused.actions);
    assert.deepEqual(await refused.actions.target.apply(push), {
      branch,
      commit: tip,
      from,
      refused: found,
    });
    assert.deepEqual(refused.diffs, []);
    const empty = actionsWith({ sensitivePaths, touched, behind: [tip] });
    keysOf(brewing(), empty.actions);
    assert.deepEqual(await empty.actions.target.apply(push), {
      branch,
      commit: tip,
      from,
      empty: true,
    });
    assert.deepEqual(empty.diffs, []);
  });

  it('keeps the first 50 files and counts them all', async () => {
    const many = Array.from({ length: 60 }, (_, n) => `src/auth/f${n}.ts`);
    const { actions } = actionsWith({ sensitivePaths, touched: many });
    keysOf(brewing(), actions);
    assert.deepEqual(await actions.target.apply(push), {
      branch,
      commit: tip,
      from,
      sensitive: { count: 60, files: many.slice(0, 50) },
    });
  });

  it('reads no diff for a batch with no recorded start', async () => {
    const { actions, diffs } = actionsWith({ sensitivePaths, touched });
    const state = brewing();
    const batch = state.batches.get('12-1');
    assert.ok(batch);
    const unstarted: State = { ...state, batches: new Map([['12-1', { ...batch, starts: {} }]]) };
    keysOf(unstarted, actions);
    assert.deepEqual(await actions.target.apply(push), { branch, commit: tip, from });
    assert.deepEqual(diffs, []);
  });
});

describe('pullRequestActions: where the sensitive-path diff starts, and when it fails (review of #523)', () => {
  const sensitivePaths = ['src/auth/**'];
  const touched = ['src/auth/login.ts'];

  it('diffs from the base the batch merged, not from where it started (ADR 0164)', async () => {
    const merged = 'e'.repeat(40);
    const mergeKey = effectKey.encode(
      baseMergeKey({ batchId: '12-1', stepId: 'implement', attempt: 1 }),
    );
    const state = fold([
      ordered,
      ...brewed,
      ...opening,
      // The merge is the commit the push publishes, so it is on the line to it.
      eventBuilders['effect.applied']({ key: mergeKey, result: { base: merged, merged: tip } }),
    ]);
    const { actions, diffs } = actionsWith({ sensitivePaths, touched });
    keysOf(state, actions);
    await actions.target.apply(push);
    assert.deepEqual(diffs, [`${merged}..${tip}`]);
  });

  it('diffs from where the batch started when the merge of a failed attempt is not on the line to the pushed commit (ADR 0452)', async () => {
    const merged = 'e'.repeat(40);
    const mergeKey = effectKey.encode(
      baseMergeKey({ batchId: '12-1', stepId: 'implement', attempt: 1 }),
    );
    const state = fold([
      ordered,
      ...brewed,
      ...opening,
      // The merge commit is one the pushed commit does not hold: its branch never reached the push.
      eventBuilders['effect.applied']({
        key: mergeKey,
        result: { base: merged, merged: 'f'.repeat(40) },
      }),
    ]);
    const { actions, diffs } = actionsWith({ sensitivePaths, touched });
    keysOf(state, actions);
    await actions.target.apply(push);
    assert.deepEqual(diffs, [`${other}..${tip}`]);
  });

  it('finds the start of a repository the Brewery names in another case', async () => {
    const pushed = fakePush({}, base, [], [], base, touched);
    const actions = pullRequestActions({
      brewery: 'acme/brewery',
      repositories: [{ repo: 'Acme/API', base: 'main', push: pushed.target, sensitivePaths }],
      host: fakeHost().host,
      orderTitle: async () => 'Add a --json flag',
      visibility: () => 'public',
    });
    keysOf(brewing(), actions);
    const result = await actions.target.apply(push);
    assert.deepEqual(pushed.diffs, [`${other}..${tip}`]);
    assert.deepEqual((result as { sensitive?: unknown }).sensitive, {
      count: 1,
      files: touched,
    });
  });

  it('fails the push effect, pushing nothing, when the files cannot be read', async () => {
    const pushed = fakePush();
    const actions = pullRequestActions({
      brewery: 'acme/brewery',
      repositories: [
        {
          repo: 'acme/api',
          base: 'main',
          sensitivePaths,
          push: {
            ...pushed.target,
            touchedFiles: async () => {
              throw new Error('git diff failed: fatal: bad object');
            },
          },
        },
      ],
      host: fakeHost().host,
      orderTitle: async () => 'Add a --json flag',
      visibility: () => 'public',
    });
    keysOf(brewing(), actions);
    await assert.rejects(actions.target.apply(push), {
      message: 'git diff failed: fatal: bad object',
    });
    assert.deepEqual(pushed.pushes, []);
  });
});

describe('pullRequestActions: a later round pushes to the same pull request (ADR 0219)', () => {
  const fixed = 'e'.repeat(40);
  const person = 'f'.repeat(40);
  const push2 = effectKey.encode({ batchId: '12-1', effect: 'push.2' });
  const body2 = effectKey.encode({ batchId: '12-1', effect: 'body.2' });
  const from2 = 'refs/heads/foedrum/12-1/implement/2';
  const action2 = { ...action, attempt: 2 };
  const onTap: Event[] = [
    ordered,
    ...brewed,
    ...opening,
    eventBuilders['effect.applied']({ key: push, result: { branch, commit: tip, from } }),
    eventBuilders['effect.applied']({ key: open, result: url }),
    eventBuilders['step.finished']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: '12-1',
      stepId: 'open-pull-request',
      attempt: 1,
      outcome: { kind: 'succeeded', output: { pullRequest: url } },
    }),
    eventBuilders['batch.on_tap']({ batchId: '12-1', pullRequests: [url] }),
  ];
  const round: Event[] = [
    eventBuilders['step.scheduled']({
      batchId: '12-1',
      stepId: 'implement',
      attempt: 2,
      deadlineAt: '2026-10-15T15:00:00.000Z',
      route: { from: 'open-pull-request', why: 'pull_request', pullRequest: url, head: tip },
    }),
    eventBuilders['step.started']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: '12-1',
      stepId: 'implement',
      attempt: 2,
      worktree: {
        repo: 'acme/api',
        path: '/work/acme.api/12-1/implement/2',
        branch: 'foedrum/12-1/implement/2',
        commit: tip,
      },
    }),
    eventBuilders['step.finished']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: '12-1',
      stepId: 'implement',
      attempt: 2,
      outcome: {
        kind: 'succeeded',
        output: { status: 'done', summary: 'Fixed the test', assumptions: [] },
      },
    }),
    eventBuilders['step.scheduled']({
      batchId: '12-1',
      stepId: 'open-pull-request',
      attempt: 2,
      deadlineAt: '2026-10-15T16:00:00.000Z',
    }),
    eventBuilders['step.started']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: '12-1',
      stepId: 'open-pull-request',
      attempt: 2,
    }),
  ];
  const second = fold([...onTap, ...round]);
  const withRemote = (remote: Record<string, string>) =>
    actionsWith({ remote, commits: { [from2]: fixed } });

  it("pushes round 2's allowed commit under push.2.allowed without a scan, which its readers take (ADR 0420)", async () => {
    const { actions, pushes, scans } = actionsWith({
      remote: { [branch]: tip },
      commits: { [from2]: fixed },
      found: [{ commit: fixed, place: 'a.txt', kind: 'GitHub token' }],
    });
    const action3 = { ...action, attempt: 3 };
    const allowedAgain: Event[] = [
      ...onTap,
      ...round,
      eventBuilders['effect.applied']({
        key: push2,
        result: {
          branch,
          commit: fixed,
          from: from2,
          refused: [{ commit: fixed, place: 'a.txt', kind: 'GitHub token' }],
        },
      }),
      eventBuilders['push.allowed']({
        batchId: '12-1',
        stepId: 'open-pull-request',
        commit: fixed,
        why: 'a fake token built in a test fixture',
        by: 'ada',
        via: 'terminal',
      }),
      eventBuilders['step.scheduled']({ ...action3, deadlineAt: '2026-10-15T17:00:00.000Z' }),
      eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...action3 }),
    ];
    const allowed2 = effectKey.encode({ batchId: '12-1', effect: 'push.2.allowed' });
    const state = fold(allowedAgain);
    assert.deepEqual(actions.due(state, action3).map(effectKey.encode), [allowed2, open]);
    const went = await actions.target.apply(allowed2);
    assert.deepEqual(went, { branch, commit: fixed, from: from2 });
    assert.deepEqual(scans, []);
    assert.deepEqual(pushes, [`${fixed} ${branch}`]);
    assert.deepEqual(
      latestPush(
        fold([...allowedAgain, eventBuilders['effect.applied']({ key: allowed2, result: went })]),
        '12-1',
      ),
      went,
    );
  });

  it("scans round 2's new commit under push.2 after round 1's allowance (ADR 0420)", async () => {
    const found = [{ commit: fixed, place: 'a.txt', kind: 'GitHub token' }];
    const { actions, pushes, scans } = actionsWith({
      remote: { [branch]: tip },
      commits: { [from2]: fixed },
      found,
    });
    const [order, ...rest] = onTap;
    const went = rest.findIndex((event) => event.type === 'effect.applied' && event.key === push);
    const allowedFirst: Event[] = [
      order as Event,
      ...rest.slice(0, went),
      eventBuilders['effect.applied']({
        key: push,
        result: {
          branch,
          commit: tip,
          from,
          refused: [{ commit: tip, place: 'b.txt', kind: 'GitHub token' }],
        },
      }),
      eventBuilders['push.allowed']({
        batchId: '12-1',
        stepId: 'open-pull-request',
        commit: tip,
        why: 'a fake token built in a test fixture',
        by: 'ada',
        via: 'terminal',
      }),
      eventBuilders['effect.applied']({
        key: effectKey.encode(allowedPushKey('12-1')),
        result: { branch, commit: tip, from },
      }),
      ...rest.slice(went + 1),
      ...round,
    ];
    const state = fold(allowedFirst);
    assert.deepEqual(keysOf(state, actions), [push2, open]);
    assert.deepEqual(await actions.target.apply(push2), {
      branch,
      commit: fixed,
      from: from2,
      refused: found,
    });
    assert.deepEqual(scans, [`${base}..${fixed}`]);
    assert.deepEqual(pushes, []);
  });

  it("expects round 2's branch where the push after round 1's allowance left it, not at the refused commit (ADR 0420)", async () => {
    // The push after the allowance resolved `other`, which the scan passed, and pushed it.
    const { actions, pushes } = actionsWith({
      remote: { [branch]: other },
      commits: { [from2]: fixed },
    });
    const [order, ...rest] = onTap;
    const went = rest.findIndex((event) => event.type === 'effect.applied' && event.key === push);
    const state = fold([
      order as Event,
      ...rest.slice(0, went),
      eventBuilders['effect.applied']({
        key: push,
        result: {
          branch,
          commit: tip,
          from,
          refused: [{ commit: tip, place: 'b.txt', kind: 'GitHub token' }],
        },
      }),
      eventBuilders['push.allowed']({
        batchId: '12-1',
        stepId: 'open-pull-request',
        commit: tip,
        why: 'a fake token built in a test fixture',
        by: 'ada',
        via: 'terminal',
      }),
      eventBuilders['effect.applied']({
        key: effectKey.encode(allowedPushKey('12-1')),
        result: { branch, commit: other, from },
      }),
      ...rest.slice(went + 1),
      ...round,
    ]);
    assert.deepEqual(keysOf(state, actions), [push2, open]);
    assert.deepEqual(await actions.target.apply(push2), { branch, commit: fixed, from: from2 });
    assert.deepEqual(pushes, [`${fixed} ${branch}`]);
  });

  it("pushes the round's task tree under the round's key, and opens nothing again", async () => {
    const { actions, pushes, requests } = withRemote({ [branch]: tip });
    assert.deepEqual(keysOf(second, actions), [push2, open]);
    assert.deepEqual(await actions.target.apply(push2), { branch, commit: fixed, from: from2 });
    assert.deepEqual(pushes, [`${fixed} ${branch}`]);
    assert.deepEqual(requests, []);
  });

  it('pushes onto its own round before without force, whatever the pull request on the branch is: no lease, no replace (ADR 0507, regression test)', async () => {
    const { actions, pushes, replaces } = actionsWith({
      remote: { [branch]: tip },
      commits: { [from2]: fixed },
      opened: { [branch]: url },
    });
    keysOf(second, actions);
    assert.deepEqual(await actions.target.apply(push2), { branch, commit: fixed, from: from2 });
    assert.deepEqual(pushes, [`${fixed} ${branch}`]);
    assert.deepEqual(replaces, []);
  });

  it("records the remote's reason for a later round's push it refuses (ADR 0507)", async () => {
    const reason = '! [remote rejected] eeee -> foedrum/x (pre-receive hook declined)';
    const { actions } = actionsWith({
      remote: { [branch]: tip },
      commits: { [from2]: fixed },
      refuses: reason,
    });
    keysOf(second, actions);
    assert.deepEqual(await actions.target.apply(push2), {
      branch,
      commit: fixed,
      from: from2,
      rejected: reason,
    });
  });

  it('finds the push a kill left unrecorded, when the branch is at the new commit', async () => {
    const { actions } = withRemote({ [branch]: fixed });
    keysOf(second, actions);
    assert.deepEqual(await actions.target.find(push2), {
      result: { branch, commit: fixed, from: from2 },
    });
  });

  it('pushes nothing when someone else pushed to the branch since, and says so', async () => {
    const { actions, pushes } = withRemote({ [branch]: person });
    keysOf(second, actions);
    assert.equal(await actions.target.find(push2), undefined);
    assert.deepEqual(await actions.target.apply(push2), {
      branch,
      commit: fixed,
      from: from2,
      moved: person,
    });
    assert.deepEqual(pushes, []);
  });

  it('pushes nothing when the branch is gone, and says so', async () => {
    const { actions, pushes } = withRemote({});
    keysOf(second, actions);
    assert.deepEqual(await actions.target.apply(push2), {
      branch,
      commit: fixed,
      from: from2,
      gone: true,
    });
    assert.deepEqual(pushes, []);
  });

  it('ends with the same pull request once the round is pushed, or found moved', () => {
    const { actions } = withRemote({ [branch]: tip });
    for (const result of [
      { branch, commit: fixed, from: from2 },
      { branch, commit: fixed, from: from2, moved: person },
    ]) {
      const state = fold([
        ...onTap,
        ...round,
        eventBuilders['effect.applied']({ key: push2, result }),
      ]);
      // A round that went renders the body again; one that found the branch moved does not.
      const body = 'moved' in result ? [] : [body2];
      assert.deepEqual(actions.due(state, action2).map(effectKey.encode), [push2, open, ...body]);
      assert.deepEqual(actions.ending(state, action2), {
        kind: 'succeeded',
        output: { pullRequest: url },
      });
    }
  });

  it('pushes nothing once the pull request ended during the fix, and ends with it', () => {
    const ended = eventBuilders['pull_request.ended']({
      batchId: '12-1',
      pullRequest: url,
      state: 'merged',
    });
    const { actions } = withRemote({ [branch]: tip });
    const state = fold([...onTap, round[0] as Event, ended, ...round.slice(1)]);
    assert.deepEqual(keysOf(state, actions), [open]);
    assert.deepEqual(actions.ending(state, action2), {
      kind: 'succeeded',
      output: { pullRequest: url },
    });
  });

  it("keeps the round's push it recorded before the pull request ended", () => {
    const ended = eventBuilders['pull_request.ended']({
      batchId: '12-1',
      pullRequest: url,
      state: 'merged',
    });
    const { actions } = withRemote({ [branch]: fixed });
    const recorded = eventBuilders['effect.applied']({
      key: push2,
      result: { branch, commit: fixed, from: from2 },
    });
    const state = fold([...onTap, ...round, recorded, ended]);
    // Nor a body: the pull request ended before it was rendered again.
    assert.deepEqual(keysOf(state, actions), [push2, open]);
  });

  it('fails for good when the round before recorded no push', () => {
    const { actions } = withRemote({ [branch]: tip });
    const withoutFirst = onTap.filter(
      (event) => event.type !== 'effect.applied' || event.key !== push,
    );
    const state = fold([...withoutFirst, ...round]);
    assert.deepEqual(actions.due(state, action2), []);
    assert.deepEqual(actions.ending(state, action2), {
      kind: 'failed',
      retryable: false,
      reason: 'batch 12-1 has no push of round 1 of its pull request to push round 2 on',
    });
  });

  describe('the body is rendered again (ADR 0227)', () => {
    const went = { branch, commit: fixed, from: from2 };
    const pushedRound = fold([
      ...onTap,
      ...round,
      eventBuilders['effect.applied']({ key: push2, result: went }),
    ]);
    const marker2 = /\n\n<!-- foedrum:\["12-1","body\.2"\] sha256:([0-9a-f]{16}) -->$/;
    /** The body the open wrote, as round 1 left it on the code host. */
    const openedBody = async (): Promise<string> => {
      const first = actionsWith();
      keysOf(brewing(), first.actions);
      await first.actions.target.apply(open);
      return first.bodies[url] ?? assert.fail('no body');
    };
    const onHost = (body: string) =>
      actionsWith({
        remote: { [branch]: fixed },
        commits: { [from2]: fixed },
        bodies: { [url]: body },
      });

    it("updates Foedrum's own body once, with its recipe line and the marker of body.2, and no reports or table (#1200)", async () => {
      const { actions, updates, requests } = onHost(await openedBody());
      assert.deepEqual(keysOf(pushedRound, actions), [push2, open, body2]);
      assert.equal(await actions.target.find(body2), undefined);
      const result = await actions.target.apply(body2);
      assert.equal(updates.length, 1);
      const [{ url: at, body } = { url: '', body: '' }] = updates;
      assert.equal(at, url);
      assert.match(body, /\nBrewed by Foedrum with the recipe ale\.\n/);
      assert.doesNotMatch(body, /implement: Added --json|implement: Fixed the test/);
      assert.doesNotMatch(body, /What each step reported|\| `implement #2` \|/);
      assert.doesNotMatch(body, /^Closes /m);
      const [, digest] = marker2.exec(body) ?? assert.fail(body);
      assert.deepEqual(result, { digest });
      // Only the body: the title and the draft state stay as a person may have set them.
      assert.deepEqual(requests, []);
    });

    it('finds an update a kill left unrecorded by its marker, and updates nothing again', async () => {
      const bodies: Record<string, string> = { [url]: await openedBody() };
      const killed = actionsWith({
        remote: { [branch]: fixed },
        commits: { [from2]: fixed },
        bodies,
      });
      keysOf(pushedRound, killed.actions);
      const written = await killed.actions.target.apply(body2);
      const next = actionsWith({
        remote: { [branch]: fixed },
        commits: { [from2]: fixed },
        bodies,
      });
      keysOf(pushedRound, next.actions);
      assert.deepEqual(await next.actions.target.find(body2), { result: written });
      assert.deepEqual(next.updates, []);
    });

    it('reads \r\n line endings as no edit', async () => {
      const { actions, updates } = onHost((await openedBody()).replaceAll('\n', '\r\n'));
      keysOf(pushedRound, actions);
      assert.match(JSON.stringify(await actions.target.apply(body2)), /digest/);
      assert.equal(updates.length, 1);
    });

    it('leaves alone a body someone edited, or whose marker is not on its last line, and records it so', async () => {
      const opened = await openedBody();
      for (const body of [
        opened.replace('Brewed by Foedrum', 'Brewed by Foedrum, as a person put it'),
        `${opened}\n\n- [x] a box a bot ticked`,
      ]) {
        const { actions, updates } = onHost(body);
        keysOf(pushedRound, actions);
        assert.equal(await actions.target.find(body2), undefined);
        assert.deepEqual(await actions.target.apply(body2), { left: 'edited' });
        assert.deepEqual(updates, []);
      }
    });

    it('leaves alone a body with no marker, as every pull request opened before, and records it so', async () => {
      const opened = await openedBody();
      const { actions, updates } = onHost(opened.slice(0, opened.lastIndexOf('\n')).trimEnd());
      keysOf(pushedRound, actions);
      assert.deepEqual(await actions.target.apply(body2), { left: 'unmarked' });
      assert.deepEqual(updates, []);
    });

    it('renders nothing again for a round that pushed nothing', () => {
      const finding = { commit: fixed, place: 'message', kind: 'GitHub token' };
      for (const result of [
        { ...went, moved: person },
        { ...went, gone: true },
        { ...went, empty: true },
        { ...went, refused: [finding] },
      ]) {
        const { actions } = onHost('');
        const state = fold([
          ...onTap,
          ...round,
          eventBuilders['effect.applied']({ key: push2, result }),
        ]);
        assert.ok(!keysOf(state, actions).includes(body2), JSON.stringify(result));
      }
    });
  });
});

describe('pullRequestActions: the test map is a sensitive path (ADR 0274)', () => {
  const touched = ['README.md', TEST_MAP_PATH];

  it("names a change to the test map in the status comment's sensitive-path line", async () => {
    // The repository names no sensitive path of its own.
    const { actions } = actionsWith({ sensitivePaths: sensitivePathsOf({}), touched });
    keysOf(brewing(), actions);
    const result = await actions.target.apply(push);
    const sensitive = { count: 1, files: [TEST_MAP_PATH] };
    assert.deepEqual(result, { branch, commit: tip, from, sensitive });
    assert.equal(sensitiveLine(sensitive), 'Touches sensitive paths: .foedrum/test-map.jsonc');
    // Beside the paths the repository names, and not where the Brewery keeps its map.
    assert.deepEqual(sensitivePathsOf({ sensitivePaths: ['src/auth/**'] }), [
      'src/auth/**',
      TEST_MAP_PATH,
    ]);
    assert.deepEqual(sensitivePathsOf({ sensitivePaths: ['src/auth/**'], testMap: 'brewery' }), [
      'src/auth/**',
    ]);
    assert.deepEqual(sensitivePathsOf({ testMap: 'brewery' }), []);
  });

  it('records the modules the batch adds with coverage none when its change touches the map', async () => {
    const asked: string[] = [];
    const unmeasured = async (since: string, commit: string) => {
      asked.push(`${since}..${commit}`);
      return ['engine', 'tools'];
    };
    const { actions } = actionsWith({ sensitivePaths: sensitivePathsOf({}), touched, unmeasured });
    keysOf(brewing(), actions);
    assert.deepEqual(await actions.target.apply(push), {
      branch,
      commit: tip,
      from,
      sensitive: { count: 1, files: [TEST_MAP_PATH], unmeasured: ['engine', 'tools'] },
    });
    assert.deepEqual(asked, [`${other}..${tip}`]);
    // A change that leaves the map alone reads no map.
    const untouched = actionsWith({
      sensitivePaths: ['src/**', TEST_MAP_PATH],
      touched: ['src/a.ts'],
      unmeasured,
    });
    keysOf(brewing(), untouched.actions);
    const result = await untouched.actions.target.apply(push);
    assert.deepEqual(result, {
      branch,
      commit: tip,
      from,
      sensitive: { count: 1, files: ['src/a.ts'] },
    });
    assert.equal(asked.length, 1);
  });
});

describe('pullRequestActions: a map change that adds nothing unmeasured (review of #715)', () => {
  it('records no unmeasured modules when the map adds none: regression test', async () => {
    const unmeasured = async () => [];
    const { actions } = actionsWith({
      sensitivePaths: sensitivePathsOf({}),
      touched: [TEST_MAP_PATH],
      unmeasured,
    });
    keysOf(brewing(), actions);
    assert.deepEqual(await actions.target.apply(push), {
      branch,
      commit: tip,
      from,
      sensitive: { count: 1, files: [TEST_MAP_PATH] },
    });
  });
});
