import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import { applyEffect, type Ledger } from '../../src/engine/effects.ts';
import type { Lane } from '../../src/engine/fold.ts';
import {
  type CandidateOptions,
  type Claimant,
  type ClaimedBatch,
  type ClaimHost,
  claimEffectsDue,
  claimIssue,
  claimLabel,
  claimRef,
  claimStanding,
  isCandidate,
  type PullRequestState,
  releaseClaim,
  type TargetIssue,
} from '../../src/engine/issue-claims.ts';
import type { EffectKey } from '../../src/schemas/store.ts';
import { fakeGitHub } from '../helpers/fake-github.ts';
import { createdOf } from '../helpers/fake-github-api.ts';

const repo = 'acme/app';
const intakeLabel = 'foedrum:brew';
const now = '2026-10-16T09:00:00.000Z';
const alice: Claimant = { brewery: 'alice/brewery', login: 'alice' };
const bob: Claimant = { brewery: 'bob/brewery', login: 'bob' };

const issue = (number: number, fields: Partial<TargetIssue> = {}): TargetIssue => ({
  number,
  state: 'open',
  pullRequest: false,
  labels: ['foedrum'],
  milestone: undefined,
  assignees: [],
  author: 'alice',
  // A minute apart by number, so the lower number arrived first.
  created: createdOf(number),
  blockedBy: 0,
  labelsAdded: [{ label: 'foedrum', by: 'alice' }],
  ...fields,
});
const options = (claimant: Claimant, fields: Partial<CandidateOptions> = {}): CandidateOptions => ({
  filter: { labels: ['foedrum'] },
  claimant,
  brewed: new Set(),
  authors: ['alice', 'bob'],
  ...fields,
});
const record = (brewery: string, number = 7): string =>
  JSON.stringify({ brewery, issue: number, claimedAt: now });

describe('claimLabel', () => {
  it('is foedrum:claimed, apart from the lane labels such as foedrum:brewing', () => {
    assert.equal(claimLabel, 'foedrum:claimed');
  });
});

describe('claimRef', () => {
  it('is refs/foedrum/claims/issues/<number>', () => {
    assert.equal(claimRef(7), 'refs/foedrum/claims/issues/7');
  });

  it('refuses a number that is not a positive integer', () => {
    for (const number of [0, -1, 1.5, Number.NaN]) {
      assert.throws(() => claimRef(number), /issue/i, String(number));
    }
  });
});

describe('isCandidate', () => {
  it('takes an open, unassigned issue with the filter labels that has no batch here', () => {
    assert.equal(isCandidate(issue(7), options(alice)), true);
  });

  const skipped: [string, TargetIssue, CandidateOptions][] = [
    ['a closed issue', issue(7, { state: 'closed' }), options(alice)],
    ['a pull request', issue(7, { pullRequest: true }), options(alice)],
    ['an issue without a filter label', issue(7, { labels: ['bug'] }), options(alice)],
    [
      'an issue with only some of the filter labels',
      issue(7, { labels: ['foedrum'] }),
      options(alice, { filter: { labels: ['foedrum', 'backend'] } }),
    ],
    [
      'an issue of another milestone',
      issue(7, { milestone: 'M2' }),
      options(alice, { filter: { labels: ['foedrum'], milestone: 'M1' } }),
    ],
    [
      'an issue without the milestone',
      issue(7),
      options(alice, { filter: { labels: ['foedrum'], milestone: 'M1' } }),
    ],
    ['an issue assigned to someone else', issue(7, { assignees: ['bob'] }), options(alice)],
    [
      'an issue assigned to this Brewery and someone else',
      issue(7, { assignees: ['alice', 'bob'] }),
      options(alice),
    ],
    ['an issue this Brewery has a batch of', issue(7), options(alice, { brewed: new Set([7]) })],
    // A target repository is open to more than the Brewery's users, and so is its labelling.
    [
      'an issue whose label someone not in users added',
      issue(7, { labelsAdded: [{ label: 'foedrum', by: 'mallory' }] }),
      options(alice),
    ],
    [
      'an issue whose label events were not read',
      (({ labelsAdded: _, ...unread }: TargetIssue): TargetIssue => unread)(issue(7)),
      options(alice),
    ],
    ['an issue of a Brewery with no allow-listed users', issue(7), options(alice, { authors: [] })],
  ];
  for (const [what, target, given] of skipped) {
    it(`skips ${what}`, () => assert.equal(isCandidate(target, given), false));
  }

  it("takes an issue assigned to this Brewery's own user, whatever the case of the login", () => {
    assert.equal(isCandidate(issue(7, { assignees: ['Alice'] }), options(alice)), true);
  });

  it('takes an issue a user labelled, whoever opened it, whatever the case of the login', () => {
    const given = options(alice, { authors: ['alice'] });
    const labelled = issue(7, {
      author: 'mallory',
      labelsAdded: [{ label: 'foedrum', by: 'ALICE' }],
    });
    assert.equal(isCandidate(labelled, given), true);
  });

  it('compares labels ignoring case, as GitHub does, and takes an issue of the milestone', () => {
    const given = options(alice, { filter: { labels: ['Foedrum'], milestone: 'M1' } });
    assert.equal(
      isCandidate(issue(7, { labels: ['bug', 'FOEDRUM'], milestone: 'M1' }), given),
      true,
    );
  });
});

describe('claimIssue', () => {
  const claim = (brewery: string) => ({ repo, issue: 7, brewery, now });

  it('wins when it creates the ref, whose record names the Brewery and nothing else', async () => {
    const github = fakeGitHub();
    assert.deepEqual(await claimIssue(github.host, claim(alice.brewery)), { kind: 'won' });
    const message = github.refs.get(`${repo}#7`);
    assert.deepEqual(JSON.parse(message ?? ''), {
      brewery: 'alice/brewery',
      issue: 7,
      claimedAt: now,
    });
  });

  it('finds its own claim, which a run that was killed before ordering left', async () => {
    const github = fakeGitHub();
    github.setRef(repo, 7, record(alice.brewery));
    assert.deepEqual(await claimIssue(github.host, claim(alice.brewery)), { kind: 'ours' });
  });

  it('finds its own claim in a record that spells the Brewery in another case', async () => {
    const github = fakeGitHub();
    github.setRef(repo, 7, record('Alice/Brewery'));
    assert.deepEqual(await claimIssue(github.host, claim(alice.brewery)), { kind: 'ours' });
  });

  it('is taken by the Brewery the record names', async () => {
    const github = fakeGitHub();
    github.setRef(repo, 7, record(bob.brewery));
    assert.deepEqual(await claimIssue(github.host, claim(alice.brewery)), {
      kind: 'taken',
      by: 'bob/brewery',
    });
    assert.equal(github.refs.get(`${repo}#7`), record(bob.brewery));
  });

  const unreadable: [string, string][] = [
    ['text that is not JSON', 'claimed by alice'],
    ['a record of another issue', record(alice.brewery, 8)],
    ['a record with another field', JSON.stringify({ ...JSON.parse(record('x/y')), host: 'pc' })],
    ['a record without a time', JSON.stringify({ brewery: 'alice/brewery', issue: 7 })],
  ];
  for (const [what, message] of unreadable) {
    it(`is taken by someone unknown, never this Brewery, for ${what}`, async () => {
      const github = fakeGitHub();
      github.setRef(repo, 7, message);
      assert.deepEqual(await claimIssue(github.host, claim(alice.brewery)), {
        kind: 'taken',
        by: undefined,
      });
    });
  }

  it('is taken for now when the ref is gone between creating and reading it', async () => {
    const github = fakeGitHub({ vanishOnRead: true });
    github.setRef(repo, 7, record(bob.brewery));
    assert.deepEqual(await claimIssue(github.host, claim(alice.brewery)), {
      kind: 'taken',
      by: undefined,
    });
  });

  it('lets exactly one of two Breweries that claim at the same time win', async () => {
    for (const first of [alice, bob]) {
      const github = fakeGitHub();
      const second = first === alice ? bob : alice;
      const [one, other] = await Promise.all([
        claimIssue(github.host, claim(first.brewery)),
        claimIssue(github.host, claim(second.brewery)),
      ]);
      assert.deepEqual(one, { kind: 'won' });
      assert.deepEqual(other, { kind: 'taken', by: first.brewery });
      assert.equal(github.calls.get('create'), 2);
    }
  });
});

describe('releaseClaim', () => {
  const claim = { repo, issue: 7, brewery: alice.brewery };

  it("deletes the Brewery's own claim ref", async () => {
    const github = fakeGitHub();
    github.setRef(repo, 7, record(alice.brewery));
    assert.equal(await releaseClaim(github.host, claim), 'released');
    assert.equal(github.refs.has(`${repo}#7`), false);
  });

  it('deletes its own claim ref whose record spells the Brewery in another case', async () => {
    const github = fakeGitHub();
    github.setRef(repo, 7, record('Alice/Brewery'));
    assert.equal(await releaseClaim(github.host, claim), 'released');
    assert.equal(github.refs.has(`${repo}#7`), false);
  });

  it('does nothing when the ref is gone', async () => {
    const github = fakeGitHub();
    assert.equal(await releaseClaim(github.host, claim), 'gone');
    assert.equal(github.calls.get('delete'), undefined);
  });

  it('leaves a claim that another Brewery made between reading and deleting the ref', async () => {
    const github = fakeGitHub({
      // A human released the claim by hand, and Bob's Brewery claimed the issue at once.
      afterRead: (fake) => fake.setRef(repo, 7, record(bob.brewery)),
    });
    github.setRef(repo, 7, record(alice.brewery));
    assert.equal(await releaseClaim(github.host, claim), 'not_ours');
    assert.equal(github.refs.get(`${repo}#7`), record(bob.brewery));
  });

  it("never deletes another Brewery's claim, or one it cannot read", async () => {
    for (const message of [record(bob.brewery), 'not a record']) {
      const github = fakeGitHub();
      github.setRef(repo, 7, message);
      assert.equal(await releaseClaim(github.host, claim), 'not_ours');
      assert.equal(github.refs.get(`${repo}#7`), message);
    }
  });
});

describe('claimEffectsDue', () => {
  const pullRequest = 'https://github.com/acme/app/pull/12';
  const other = 'https://github.com/acme/app/pull/13';
  const batch = (lane: Lane): ClaimedBatch => ({
    batchId: 'app-7-1',
    repo,
    issue: 7,
    lane,
    intakeLabel,
  });
  const states =
    (byUrl: Record<string, PullRequestState>) =>
    (url: string): PullRequestState =>
      byUrl[url] ?? 'open';
  const names = (due: { key: EffectKey }[]): string[] => due.map(({ key }) => key.effect);
  const onTap: Lane = { kind: 'on_tap', pullRequests: [pullRequest, other] };

  const live: Lane[] = [
    { kind: 'ordered', routeBy: now },
    { kind: 'brewing' },
    { kind: 'conditioning', on: { kind: 'sibling', batchId: 'app-8-1' }, remindAt: now },
    {
      kind: 'stuck',
      reason: { kind: 'routing', deadlineAt: now },
      options: ['retry'],
      remindAt: now,
    },
  ];
  for (const lane of live) {
    it(`marks the issue while the batch is ${lane.kind}`, () => {
      const due = claimEffectsDue(batch(lane), alice, states({}));
      assert.deepEqual(names(due), [
        'claim.assignee',
        'claim.label',
        'claim.comment',
        'order.issue',
      ]);
      assert.deepEqual(
        due.map(({ key }) => key.batchId),
        ['app-7-1', 'app-7-1', 'app-7-1', 'app-7-1'],
      );
      assert.deepEqual(due[0]?.effect, { kind: 'assign', repo, issue: 7, login: 'alice' });
      assert.deepEqual(due[1]?.effect, { kind: 'add_label', repo, issue: 7, label: claimLabel });
      const comment = due[2]?.effect;
      assert.equal(comment?.kind, 'comment');
      assert.match(comment.kind === 'comment' ? comment.body : '', /alice\/brewery.*app-7-1/s);
    });
  }

  it('keys every effect by the batch and its name', () => {
    const due = claimEffectsDue(batch({ kind: 'brewing' }), alice, states({}));
    assert.deepEqual(
      due.map(({ key }) => effectKey.encode(key)),
      [
        '["app-7-1","claim.assignee"]',
        '["app-7-1","claim.label"]',
        '["app-7-1","claim.comment"]',
        '["app-7-1","order.issue"]',
      ],
    );
  });

  it("the claim comment says where the batch's status is, for those who can see it, with no number", () => {
    const order = { issue: 200 };
    const due = claimEffectsDue({ ...batch({ kind: 'brewing' }), order }, alice, states({}));
    const comment = due.find(({ key }) => key.effect === 'claim.comment')?.effect;
    const body = comment?.kind === 'comment' ? comment.body : '';
    assert.match(
      body,
      /Its status is on its order's issue in that Brewery, for those who can see it\./,
    );
    assert.doesNotMatch(body, /200/);
  });

  it('keeps the marks while a pull request of the batch is open', () => {
    const due = claimEffectsDue(batch(onTap), alice, states({ [pullRequest]: 'merged' }));
    assert.deepEqual(names(due), ['claim.assignee', 'claim.label', 'claim.comment', 'order.issue']);
  });

  it('opens the Brewery issue that is its order last, linking the target issue (ADR 0144)', () => {
    const due = claimEffectsDue(batch({ kind: 'brewing' }), alice, states({}));
    const open = due.at(-1)?.effect;
    assert.equal(open?.kind, 'open_order');
    if (open?.kind !== 'open_order') return;
    assert.deepEqual(
      { repo: open.repo, issue: open.issue, brewery: open.brewery },
      { repo, issue: 7, brewery: 'alice/brewery' },
    );
    assert.match(open.body, /acme\/app#7/);
  });

  it('opens no second Brewery issue when an earlier batch opened one: it reopens that one, however it was closed', () => {
    const order = { earlier: { issue: 200 }, issue: 200 };
    const due = claimEffectsDue({ ...batch({ kind: 'brewing' }), order }, alice, states({}));
    assert.deepEqual(names(due), [
      'claim.assignee',
      'claim.label',
      'claim.comment',
      'order.reopen',
    ]);
    assert.deepEqual(due.at(-1)?.effect, {
      kind: 'issue_state',
      repo: 'alice/brewery',
      issue: 200,
      state: 'open',
    });
  });

  it('opens a Brewery issue of its own when its reopen found the earlier one gone', () => {
    const order = { earlier: { issue: 200, gone: true as const } };
    const due = claimEffectsDue({ ...batch({ kind: 'brewing' }), order }, alice, states({}));
    assert.deepEqual(names(due), [
      'claim.assignee',
      'claim.label',
      'claim.comment',
      'order.reopen',
      'order.issue',
    ]);
  });

  it('closes its Brewery issue with the release only once every pull request merged, before the ref goes', () => {
    // Closed without a merge, the target issue stays open, and so does its Brewery issue.
    const left = claimEffectsDue(
      { ...batch(onTap), order: { issue: 200 } },
      alice,
      states({ [pullRequest]: 'merged', [other]: 'closed' }),
    );
    assert.deepEqual(names(left), ['release.label', 'release.comment', 'release.ref']);
    // Nothing to close when nothing opened one.
    const merged = states({ [pullRequest]: 'merged', [other]: 'merged' });
    const unopened = claimEffectsDue(batch(onTap), alice, merged);
    assert.deepEqual(names(unopened), ['release.label', 'release.comment', 'release.ref']);
    const due = claimEffectsDue(
      { ...batch(onTap), order: { issue: 200 } },
      alice,
      states({ [pullRequest]: 'merged', [other]: 'merged' }),
    );
    assert.deepEqual(names(due), [
      'release.label',
      'release.comment',
      'release.order',
      'release.ref',
    ]);
    assert.deepEqual(due[2]?.effect, {
      kind: 'issue_state',
      repo: 'alice/brewery',
      issue: 200,
      state: 'closed',
    });
  });

  const released: [string, Lane, Record<string, PullRequestState>, RegExp][] = [
    [
      'merged',
      onTap,
      { [pullRequest]: 'merged', [other]: 'merged' },
      /its pull requests were merged\.$/,
    ],
    [
      'closed',
      onTap,
      { [pullRequest]: 'merged', [other]: 'closed' },
      /a pull request was closed without being merged\. Unassign the issue to make it available again\.$/,
    ],
    [
      'On Tap without pull requests',
      { kind: 'on_tap', pullRequests: [] },
      {},
      /ended without a pull request\. Unassign the issue to make it available again\.$/,
    ],
  ];
  for (const [why, lane, byUrl, says] of released) {
    it(`releases the claim, leaving the assignee, once the batch is ${why}`, () => {
      const due = claimEffectsDue(batch(lane), alice, states(byUrl));
      assert.deepEqual(names(due), ['release.label', 'release.comment', 'release.ref']);
      assert.deepEqual(due[0]?.effect, {
        kind: 'remove_label',
        repo,
        issue: 7,
        label: claimLabel,
      });
      const comment = due[1]?.effect;
      assert.match(comment?.kind === 'comment' ? comment.body : '', says);
      assert.deepEqual(due[2]?.effect, {
        kind: 'release_ref',
        repo,
        issue: 7,
        brewery: 'alice/brewery',
      });
    });
  }

  describe('the release of a cancelled batch (ADR 0466)', () => {
    const cancelled: Lane = { kind: 'cancelled', by: 'ada', via: 'terminal' };
    const withoutOrder = () => claimEffectsDue(batch(cancelled), alice, states({}));
    const withOrder = () =>
      claimEffectsDue({ ...batch(cancelled), order: { issue: 200 } }, alice, states({}));
    const indexOf = (due: { effect: { kind: string } }[], kind: string): number =>
      due.findIndex(({ effect }) => effect.kind === kind);

    it('removes the intake label from the target issue, under its own key', () => {
      const due = withoutOrder();
      const removal = due.find(
        ({ effect }) => effect.kind === 'remove_label' && effect.label === intakeLabel,
      );
      assert.deepEqual(removal, {
        key: { batchId: 'app-7-1', effect: 'release.intake' },
        effect: { kind: 'remove_label', repo, issue: 7, label: intakeLabel },
      });
    });

    it('removes the intake label before the ref goes, which stays last', () => {
      const due = withoutOrder();
      const removal = due.findIndex(
        ({ effect }) => effect.kind === 'remove_label' && effect.label === intakeLabel,
      );
      assert.notEqual(removal, -1);
      assert.equal(due.at(-1)?.effect.kind, 'release_ref');
      assert.ok(removal < due.length - 1, 'the ref goes after the label');
    });

    it('says on the target issue that the batch was cancelled, and to unassign the issue to make it available again', () => {
      const comment = withoutOrder().find(({ key }) => key.effect === 'release.comment')?.effect;
      assert.equal(comment?.kind, 'comment');
      const body = comment?.kind === 'comment' ? comment.body : '';
      assert.match(
        body,
        /batch `app-7-1` was cancelled\. Unassign the issue to make it available again\.$/,
      );
    });

    it('still removes the claim label and leaves the assignee', () => {
      const due = withoutOrder();
      assert.deepEqual(due[0]?.effect, { kind: 'remove_label', repo, issue: 7, label: claimLabel });
      assert.equal(
        due.some(({ effect }) => effect.kind === 'assign'),
        false,
      );
    });

    it('closes the Brewery issue of its order, under the key a merge closes it by', () => {
      const close = withOrder().find(({ key }) => key.effect === 'release.order');
      assert.deepEqual(close, {
        key: { batchId: 'app-7-1', effect: 'release.order' },
        effect: { kind: 'issue_state', repo: 'alice/brewery', issue: 200, state: 'closed' },
      });
    });

    it('comments on the Brewery issue that the batch was cancelled and by whom', () => {
      const due = withOrder();
      const found = due.find(({ key }) => key.effect === 'release.order_comment');
      const comment = found?.effect;
      assert.equal(comment?.kind, 'comment');
      if (comment?.kind !== 'comment') return;
      assert.deepEqual([comment.repo, comment.issue], ['alice/brewery', 200]);
      assert.match(comment.body, /cancelled/);
      assert.match(comment.body, /alice/);
      assert.ok(
        indexOf(due, 'release_ref') > due.findIndex(({ key }) => key.effect === 'release.order'),
        'the ref goes after the close',
      );
    });

    it("names the claimant's GitHub login on the Brewery issue, not the user name the cancel recorded (ADR 0509)", () => {
      const recorded: Lane = { kind: 'cancelled', by: 'jdoe-mbp', via: 'terminal' };
      const due = claimEffectsDue({ ...batch(recorded), order: { issue: 200 } }, alice, states({}));
      const comment = due.find(({ key }) => key.effect === 'release.order_comment')?.effect;
      assert.equal(comment?.kind, 'comment');
      const body = comment?.kind === 'comment' ? comment.body : '';
      assert.equal(
        body,
        'Batch `app-7-1` was cancelled by alice via terminal, so this issue is closed.',
      );
    });

    it('says on the Brewery issue that the Barkeeper cancelled it, not the login, for a cancel of the Barkeeper', () => {
      const recorded: Lane = { kind: 'cancelled', by: 'jdoe-mbp', via: 'barkeeper' };
      const due = claimEffectsDue({ ...batch(recorded), order: { issue: 200 } }, alice, states({}));
      const comment = due.find(({ key }) => key.effect === 'release.order_comment')?.effect;
      assert.equal(
        comment?.kind === 'comment' ? comment.body : '',
        'Batch `app-7-1` was cancelled by the Barkeeper, so this issue is closed.',
      );
    });

    it('opens no Brewery issue effect when no Brewery issue was opened', () => {
      const due = withoutOrder();
      assert.equal(
        due.some(({ effect }) => effect.kind === 'issue_state'),
        false,
      );
      assert.equal(
        due.some(({ effect }) => effect.kind === 'comment' && effect.repo !== repo),
        false,
      );
    });
  });

  it('applies each mark and release once across a kill between applying and recording', async () => {
    const github = fakeGitHub();
    github.setRef(repo, 7, record(alice.brewery));
    github.issue(repo, 7).labels.push(intakeLabel);
    const entries = new Map<string, unknown>();
    let kills = 0;
    const ledger: Ledger = {
      find: (key) => {
        const text = effectKey.encode(key);
        return entries.has(text) ? { result: entries.get(text) } : undefined;
      },
      record: (key, result) => {
        // The first record of every key dies with the engine; the effect is on GitHub already.
        const text = effectKey.encode(key);
        if (!entries.has(`killed ${text}`)) {
          entries.set(`killed ${text}`, true);
          kills++;
          throw new Error('killed');
        }
        entries.set(text, result);
      },
    };
    const run = async (lane: Lane) => {
      for (const { key, effect } of claimEffectsDue(batch(lane), alice, states({}))) {
        await applyEffect(ledger, key, github.target(effect, alice.login)).catch(() => undefined);
        await applyEffect(ledger, key, github.target(effect, alice.login));
      }
    };
    await run({ kind: 'brewing' });
    assert.deepEqual(github.issue(repo, 7).assignees, ['alice']);
    assert.deepEqual(github.issue(repo, 7).labels, [intakeLabel, claimLabel]);
    assert.equal(github.issue(repo, 7).comments.length, 1);
    assert.equal(github.opened('alice/brewery').length, 1, 'one Brewery issue');
    await run({ kind: 'cancelled', by: 'alice', via: 'terminal' });
    assert.deepEqual(github.issue(repo, 7).assignees, ['alice']);
    assert.deepEqual(github.issue(repo, 7).labels, []);
    assert.equal(github.issue(repo, 7).comments.length, 2);
    assert.equal(github.refs.has(`${repo}#7`), false);
    assert.equal(kills, 8);
  });
});

describe('claimStanding: whether an issue may be claimed again (ADR 0105)', () => {
  const pr = 'https://github.com/acme/app/pull/3';
  const batch = (lane: Lane): ClaimedBatch => ({
    batchId: 'app-7',
    repo,
    issue: 7,
    lane,
    intakeLabel,
  });
  const open = (): PullRequestState => 'open';
  const releases = ['release.label', 'release.comment', 'release.ref'];
  const applied =
    (...effects: string[]) =>
    (key: EffectKey): boolean =>
      key.batchId === 'app-7' && effects.includes(key.effect);
  const remindAt = '2026-10-18T09:00:00.000Z';
  const live: Lane[] = [
    { kind: 'ordered', routeBy: now },
    { kind: 'brewing' },
    { kind: 'conditioning', on: { kind: 'merge', pullRequest: pr }, remindAt },
    {
      kind: 'stuck',
      reason: { kind: 'routing', deadlineAt: now },
      options: ['retry', 'recipe', 'cancel'],
      remindAt,
    },
  ];

  for (const lane of live) {
    it(`is held while the batch is ${lane.kind}, whatever the ledger has`, () => {
      assert.equal(claimStanding(batch(lane), open, applied(...releases)), 'held');
    });
  }

  it('is held while a pull request of a batch on tap has no recorded end', () => {
    const lane: Lane = { kind: 'on_tap', pullRequests: [pr] };
    assert.equal(claimStanding(batch(lane), open, applied(...releases)), 'held');
  });

  for (const [why, lane, ended] of [
    ['on tap with its pull request merged', { kind: 'on_tap', pullRequests: [pr] }, () => 'merged'],
    ['on tap with its pull request closed', { kind: 'on_tap', pullRequests: [pr] }, () => 'closed'],
    ['on tap without a pull request', { kind: 'on_tap', pullRequests: [] }, open],
  ] as const) {
    it(`is releasing once the batch is ${why}, until every release effect is applied`, () => {
      const ends = ended as (url: string) => PullRequestState;
      assert.equal(claimStanding(batch(lane), ends, applied()), 'releasing');
      assert.equal(claimStanding(batch(lane), ends, applied('release.label')), 'releasing');
      assert.equal(
        claimStanding(batch(lane), ends, applied('release.label', 'release.comment')),
        'releasing',
      );
      assert.equal(
        claimStanding(batch(lane), ends, applied('release.label', 'release.ref')),
        'releasing',
      );
      assert.equal(claimStanding(batch(lane), ends, applied(...releases)), 'released');
    });
  }

  describe('after a cancel (ADR 0466)', () => {
    const cancelled: Lane = { kind: 'cancelled', by: 'ada', via: 'terminal' };
    const standing = (ordered: ClaimedBatch, skipped: string | undefined) =>
      claimStanding(ordered, open, (key) => key.batchId === 'app-7' && key.effect !== skipped);

    it('is releasing until the intake label is removed too', () => {
      assert.equal(claimStanding(batch(cancelled), open, applied(...releases)), 'releasing');
      assert.equal(
        claimStanding(batch(cancelled), open, applied(...releases, 'release.intake')),
        'released',
      );
    });

    it('is releasing until every effect of the release is applied, the Brewery issue ones too', () => {
      const ordered = { ...batch(cancelled), order: { issue: 200 } };
      assert.equal(standing(ordered, undefined), 'released');
      for (const skipped of [
        ...releases,
        'release.intake',
        'release.order_comment',
        'release.order',
      ]) {
        assert.equal(standing(ordered, skipped), 'releasing', `without ${skipped}`);
      }
    });
  });

  it('is releasing after a merge until its Brewery issue is closed too (ADR 0144)', () => {
    const lane: Lane = { kind: 'on_tap', pullRequests: [pr] };
    const ordered = { ...batch(lane), order: { issue: 200 } };
    const merged = (): PullRequestState => 'merged';
    assert.equal(claimStanding(ordered, merged, applied(...releases)), 'releasing');
    assert.equal(claimStanding(ordered, merged, applied(...releases, 'release.order')), 'released');
  });

  it("counts only this batch's release effects", () => {
    const other = (key: EffectKey): boolean =>
      key.batchId === 'app-8' && releases.includes(key.effect);
    assert.equal(
      claimStanding(batch({ kind: 'cancelled', by: 'ada', via: 'terminal' }), open, other),
      'releasing',
    );
  });
});
