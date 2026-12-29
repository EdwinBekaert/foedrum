// A pull request a wait turned into a draft, where no merge brief or verdict would mark it ready
// again once the wait ends: after a push that pushed nothing, or someone else's push. Through
// runCli and runServe on a fake GitHub, and the pure parts directly; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { commands } from '../../src/cli/commands.ts';
import { waitingIn } from '../../src/cli/notify.ts';
import type { CliContext } from '../../src/cli/run.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { readyForReviewEffects, recordDraftHolds } from '../../src/engine/ready-for-review.ts';
import { githubClaimHost } from '../../src/github/claims.ts';
import { createGitHubClient } from '../../src/github/client.ts';
import { githubPullRequestReads } from '../../src/github/pull-requests.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import { githubTargetTracker } from '../../src/github/tracker.ts';
import type { Event } from '../../src/schemas/events.ts';
import { append, eventsOf } from '../helpers/barkeeper.ts';
import {
  awaitedReadEvent,
  eventBuilders,
  mergeAfterClearedEvent,
  mergeAfterSetEvent,
} from '../helpers/events.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import {
  baseChecked,
  baseTip,
  briefed,
  briefMarked,
  checksFinished,
  checksPending,
  failedCheck,
  firstHead,
  fixPullRequest,
  openedOnTap,
  passedCheck,
  pushed,
  readyOnTap,
  secondHead,
  theirHead,
} from '../helpers/open-pull-request.ts';
import { verdictBrewery, webSetup } from '../helpers/review-verdict.ts';
import { t0 } from '../helpers/serve-fixture.ts';

describe('the way back of a draft a wait made', () => {
  const w = verdictBrewery();

  const lines = (): string => w.f.lines.join('\n');
  const github = (): Partial<CliContext> => {
    const client = createGitHubClient({ exec: ghOver(w.f.api.fetch).exec });
    const reads = createGitHubReads(client);
    return {
      claims: () => githubClaimHost(client),
      pullRequests: () => githubPullRequestReads(reads),
      queue: () => ({ tracker: githubTargetTracker(reads), login: async () => 'ann' }),
    };
  };
  const mergeAfter = async (...more: string[]): Promise<void> => {
    const asked = await w.cli(['merge-after', w.target(), 'web#90', ...more], github());
    assert.equal(asked.exitCode, 0, asked.stderr);
    await w.serve();
  };
  /** Another open pull request to wait for, beside the brewed one. */
  const another = (): void => {
    w.f.api.pulls.push({
      repo: 'acme/web',
      number: 90,
      author: 'bob',
      head: 'feature/other',
      base: 'main',
      title: 'Another change',
      body: '',
      sha: 'd'.repeat(40),
    });
  };
  const readyMarks = (): number =>
    eventsOf(w.f.store).filter(
      (event) => event.type === 'effect.applied' && event.key.includes('.ready.'),
    ).length;

  it('a later push that pushed nothing: ready again once the other is merged', async () => {
    await w.serve();
    another();
    await w.verdictMessage();
    assert.equal(w.draft(), false, lines());
    const [first] = eventsOf(w.f.store).flatMap((event) =>
      event.type === 'effect.applied' && event.key === '["12-1","push"]' ? [event.result] : [],
    );
    const result = { ...(first as Record<string, string>), empty: true };
    append(w.f.store, [eventBuilders['effect.applied']({ key: '["12-1","push.2"]', result })]);
    await mergeAfter();
    assert.equal(w.draft(), true, lines());

    w.f.api.merge('acme/web', 90, { sha: 'f'.repeat(40), at: t0.toISOString() });
    await w.serve();

    assert.equal(w.draft(), false, lines());
  });

  /** A ready pull request with someone else's head, a wait set on it, with no verdicts. */
  const theirsAndWaiting = async (): Promise<void> => {
    w.f.setup = webSetup(w.f.dir.path, { barkeeperDecidesReady: false });
    w.fields = { barkeeperDecidesReady: false };
    await w.serve();
    another();
    w.pushByHand();
    await w.serve();
    assert.equal(w.draft(), false, lines());
    await mergeAfter();
    assert.equal(w.draft(), true, lines());
  };

  it('someone else’s head with the setting off: ready again once the wait is cleared', async () => {
    await theirsAndWaiting();

    await mergeAfter('--clear');

    assert.equal(w.draft(), false, lines());
  });

  /** A ready pull request with the batch's own head and a wait set on it, with no verdicts. */
  const waitingWithoutVerdicts = async (): Promise<void> => {
    w.f.setup = webSetup(w.f.dir.path, { barkeeperDecidesReady: false });
    w.fields = { barkeeperDecidesReady: false };
    await w.serve();
    another();
    await mergeAfter();
    assert.equal(w.draft(), true, lines());
  };
  const foundMoved = (): boolean =>
    eventsOf(w.f.store).some(
      (event) => event.type === 'pull_request.base_checked' && event.branchMoved !== undefined,
    );

  it('their checks that ran when a base check found the push are still read: ready once passed', async () => {
    await waitingWithoutVerdicts();
    w.checks = 'pending';
    w.pushByHand();
    await w.serve({}, { base: true });
    assert.ok(foundMoved(), lines());
    w.checks = 'passed';

    await mergeAfter('--clear');

    assert.equal(w.draft(), false, lines());
  });

  it('a later head of theirs that failed: not ready on the older head’s passed checks', async () => {
    await waitingWithoutVerdicts();
    w.pushByHand();
    await w.serve({}, { base: true });
    assert.ok(foundMoved(), lines());
    w.checks = 'failed';
    w.pushByHand('9'.repeat(40));
    await w.serve();

    await mergeAfter('--clear');

    assert.equal(w.draft(), true, lines());
  });

  it('the command says in words of a wait why the plugin does not carry it', () => {
    const why = commands.find(({ name }) => name === 'merge-after')?.terminalOnly ?? '';

    assert.match(why, /holds a pull request back/);
    assert.doesNotMatch(why, /reviews the pull request/);
  });

  it('a draft the wait left that a person marks ready is recorded ready', async () => {
    await theirsAndWaiting();
    w.checks = 'failed';
    await w.serve();
    await mergeAfter('--clear');
    assert.equal(w.draft(), true, lines());
    const before = readyMarks();
    const [pull] = w.f.api.pulls;
    assert.ok(pull);

    pull.draft = false;
    await w.serve();

    assert.equal(readyMarks(), before + 1, lines());
    assert.equal(w.draft(), false, lines());
  });
});

describe('what notify tells again after a wait', () => {
  const where = { brewery: 'acme/brewery', hostname: 'github.com' };
  const other = 'https://github.com/acme/web/pull/2';
  const onIt = { pullRequest: fixPullRequest, other };
  const set = mergeAfterSetEvent(onIt);
  const cleared = mergeAfterClearedEvent(onIt);
  const read = (state: 'open' | 'closed'): Event => awaitedReadEvent({ ...onIt, state });
  const keys = (...more: Event[]): string[] =>
    waitingIn(fold([...readyOnTap(), ...more]), where).map(({ key }) => key);

  it('ready again once a wait ended: a new message', () => {
    const before = keys();
    const once = keys(set, cleared);
    const twice = keys(set, cleared, set, cleared);

    assert.equal(once.length, 1);
    assert.equal(new Set([...before, ...once, ...twice]).size, 3);
  });

  it('the awaited one closed again, after it was reopened or the wait set anew: told again', () => {
    const first = keys(set, read('closed'));
    const reopened = keys(set, read('closed'), read('open'), read('closed'));
    const anew = keys(set, read('closed'), cleared, set, read('closed'));

    assert.equal(first.length, 1);
    assert.equal(new Set([...first, ...reopened, ...anew]).size, 3);
  });
});

const waited = { draft: true, waited: true } as const;
const empty = pushed('b1', firstHead, 2, { empty: true });
const passed = (head: string): Event => checksFinished('b1', head, [passedCheck]);

/** `b1` marked ready, then turned into a draft that `mark` records. */
const drafted = (mark: Record<string, true> = waited, more: { awaitsVerdict?: true } = {}) => [
  ...briefed([...openedOnTap(), passed(firstHead)], more),
  briefMarked('ready', { ready: true }),
  briefMarked('draft', mark),
];

describe('when a wait’s draft is marked ready with no brief and no verdict message', () => {
  const due = (events: readonly Event[]): string[] => {
    const effects = readyForReviewEffects({ host: {} as never });
    return effects.due(fold([...events]), 'b1').map(({ effect }) => effect);
  };

  it('after a push that pushed nothing, its head passed', () => {
    assert.deepEqual(due([...drafted(), empty]), ['brief.1.ready.2']);
  });

  it('after someone else’s push, their head passed', () => {
    assert.deepEqual(due([...drafted(), passed(theirHead)]), ['brief.1.ready.2']);
  });

  const none: [string, Event[]][] = [
    ['another draft mark than the wait’s', [...drafted({ draft: true }), empty]],
    [
      'a cancelled batch',
      [...drafted(), empty, eventBuilders['batch.cancelled']({ batchId: 'b1' })],
    ],
    [
      'an ended pull request',
      [
        ...drafted(),
        empty,
        eventBuilders['pull_request.ended']({
          batchId: 'b1',
          pullRequest: fixPullRequest,
          state: 'merged',
        }),
      ],
    ],
    ['checks that run', [...drafted(), empty, checksPending('b1', firstHead)]],
    ['a failed check', [...drafted(), empty, checksFinished('b1', firstHead, [failedCheck])]],
    ['a merged tree that failed', [...drafted(), empty, baseChecked('b1', firstHead)]],
    ['no verdict where one is waited for', [...drafted(waited, { awaitsVerdict: true }), empty]],
    [
      'the batch’s own new head, which gets a brief',
      [...drafted(), pushed('b1', secondHead, 2), passed(secondHead)],
    ],
    [
      'their push found, their head not read',
      [...drafted(), empty, baseChecked('b1', firstHead, baseTip, { branchMoved: theirHead })],
    ],
    [
      'checks read of an older head than the one pushed',
      [...drafted(), pushed('b1', secondHead, 2), pushed('b1', secondHead, 3, { empty: true })],
    ],
  ];
  for (const [what, events] of none) {
    it(`not with ${what}`, () => {
      assert.deepEqual(due(events), []);
    });
  }

  it('the wait’s draft mark says so, also when it is found again', async () => {
    let draft = false;
    const { due: asked, target } = readyForReviewEffects({
      host: {
        isDraft: async () => draft,
        markReady: async () => assert.fail('nothing is made ready'),
        markDraft: async () => {
          draft = true;
          return 'draft';
        },
      },
    });
    const events = [
      ...briefed([...openedOnTap(), passed(firstHead)]),
      briefMarked('ready', { ready: true }),
      mergeAfterSetEvent({
        pullRequest: fixPullRequest,
        other: 'https://github.com/acme/api/pull/90',
      }),
    ];
    const [key] = asked(fold(events), 'b1');
    assert.ok(key);
    const encoded = effectKey.encode(key);

    assert.deepEqual(await target.apply(encoded), waited);
    assert.deepEqual(await target.find(encoded, new AbortController().signal), { result: waited });
  });

  /** The keys a look at the draft states records, with the pull request found ready. */
  const noted = async (events: readonly Event[]): Promise<string[]> => {
    const keys: string[] = [];
    await recordDraftHolds(
      {
        log: {
          state: () => fold([...events]),
          issue: (command: { event: { key: string } }) => {
            keys.push(command.event.key);
            return { kind: 'accepted' };
          },
        } as never,
        drafts: { isDraft: async () => false },
        clock: () => t0,
        failed: (what) => assert.fail(what),
      },
      new AbortController().signal,
    );
    return keys;
  };

  it('a person’s ready mark is looked for only where no brief comes', async () => {
    const theirs = checksFinished('b1', theirHead, [failedCheck]);
    const own = checksFinished('b1', firstHead, [failedCheck]);

    assert.deepEqual(await noted([...drafted(), theirs]), [
      effectKey.encode({ batchId: 'b1', effect: 'brief.1.ready.2' }),
    ]);
    assert.deepEqual(await noted([...drafted({ draft: true }), theirs]), []);
    assert.deepEqual(await noted([...drafted(), own]), []);
  });
});
