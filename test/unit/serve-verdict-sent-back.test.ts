// A new request for changes ends the verdicts given on its pull request and holds it until its
// round, or, once no round can follow, until a later verdict; and one intake pass reads each
// base's tip once. Through runServe and runCli on a fake GitHub, the fold, and the intake on
// fakes; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ServeShell } from '../../src/cli/serve.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { fold } from '../../src/engine/fold.ts';
import { createIntake } from '../../src/engine/intake.ts';
import { checkedHead, verdictOn } from '../../src/engine/review-verdict.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { blockersNotRead } from '../helpers/blockers.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeGitHub } from '../helpers/fake-github.ts';
import { fakeRecipes } from '../helpers/fake-recipes.ts';
import {
  baseChecked,
  baseTip,
  checksFinished,
  firstHead,
  fixPullRequest,
  openedOnTap,
  passedCheck,
  secondHead,
  theirHead,
} from '../helpers/open-pull-request.ts';
import { handHead, verdictBrewery, wayBackSetup } from '../helpers/review-verdict.ts';

const ok = (result: { exitCode: number; stderr: string }): void =>
  assert.equal(result.exitCode, 0, result.stderr);

describe('a pull request sent back after its verdict', () => {
  const w = verdictBrewery();
  const lines = (): string => w.f.lines.join('\n');

  it('stays a draft after a round that left its head as it was, until a new verdict', async () => {
    w.f.setup = wayBackSetup(w.f.dir.path);
    await w.serve({}, { base: true });
    w.pushByHand();
    await w.serve({}, { base: true });
    ok(await w.ready({ head: handHead }));
    await w.serve({}, { base: true });
    assert.equal(w.draft(), false, lines());

    ok(await w.cli(['send-back', w.target(), 'Name the flag.']));
    // The fake gives a comment no node id, so hiding the outdated brief would fail every pass and
    // end no action: the comment reads as deleted instead.
    const fetch: typeof globalThis.fetch = async (input, init) =>
      (init?.method ?? 'GET') === 'GET' &&
      /\/repos\/acme\/web\/issues\/comments\/\d/.test(`${input}`)
        ? new Response('{"message":"Not Found"}', { status: 404 })
        : w.f.api.fetch(input, init);
    await w.serve({ fetch } as Partial<ServeShell>, { base: true });

    const log = createCommandLog({ store: w.f.store, recipes: w.f.setup.recipes });
    const batch = log.state().batches.get('12-1');
    assert.equal(batch?.lane.kind, 'on_tap', lines());
    assert.equal(batch?.steps.get('brew')?.attempts.size, 2, lines());
    assert.equal(w.head(), handHead);
    assert.equal(w.draft(), true, lines());
    assert.ok(!w.labels().includes('foedrum:awaiting-merge'), `${w.labels()}`);

    ok(await w.ready({ head: handHead }));
    await w.serve({}, { base: true });
    assert.equal(w.draft(), false, lines());
  });
});

describe('a review recorded on a pull request with a verdict', () => {
  const reviews = (...ids: number[]) =>
    eventBuilders['pull_request.reviews_read']({
      batchId: 'b1',
      pullRequest: fixPullRequest,
      reviews: ids.map((id) => ({ id, by: 'ann', body: 'Name the flag.', comments: [] })),
    });
  const given = () =>
    eventBuilders['pull_request.verdict_given']({
      batchId: 'b1',
      pullRequest: fixPullRequest,
      head: theirHead,
    });
  /** A head someone else pushed, whose checks passed. */
  const pushed = [...openedOnTap(), checksFinished('b1', theirHead, [passedCheck])];
  /** The same once a base check noted the move, so no round follows. */
  const moved = [...pushed, baseChecked('b1', firstHead, baseTip, { branchMoved: theirHead })];
  const readOn = (log: Event[], ...more: Event[]) => {
    const folded = fold([...log, ...more]);
    const batch = folded.batches.get('b1') ?? assert.fail('no batch b1');
    return {
      head: checkedHead(folded, batch, fixPullRequest),
      verdict: verdictOn(batch, fixPullRequest, theirHead)?.name,
    };
  };
  const read = (...more: Event[]) => readOn(moved, ...more);

  it('holds a head someone else pushed while a round can still follow, verdict or not', () => {
    assert.equal(readOn(pushed, given()).head, theirHead);
    assert.equal(readOn(pushed, reviews(81), given()).head, undefined);
  });

  it('holds it once the move is recorded only until a verdict given after the review', () => {
    assert.equal(read(reviews(81)).head, undefined);
    assert.equal(read(given(), reviews(81)).head, undefined);
    assert.equal(read(reviews(81), given()).head, theirHead);
  });

  it('ends the verdicts given before it, and one recorded again ends none', () => {
    assert.equal(read(given(), reviews(81)).verdict, undefined);
    assert.equal(read(reviews(81), given(), reviews(81)).verdict, 'Barkeeper');
    assert.equal(read(reviews(81), given(), reviews(81, 82)).verdict, undefined);
  });
});

describe('a pass over a head pushed by hand and one the batch pushed', () => {
  it('reads the tip of their base once, and again in the next pass', async () => {
    const store = openSqliteEventStore(':memory:');
    const other = 'https://github.com/acme/api/pull/13';
    store.replay([...openedOnTap(), ...openedOnTap('b2', 'ale', secondHead, other)]);
    let tip = 'e'.repeat(40);
    const calls: string[] = [];
    const intake = createIntake({
      log: createCommandLog({ store, recipes: fakeRecipes({}) }),
      tracker: {
        issues: async () => [],
        pullRequest: async () => 'open',
        labelsAdded: async () => [],
        blockers: blockersNotRead,
      },
      claims: fakeGitHub().host,
      claimant: { brewery: 'alice/brewery', login: 'alice' },
      authors: ['alice'],
      repositories: [{ repo: 'acme/api', alias: 'api', filter: { labels: ['foedrum'] } }],
      capacity: 5,
      clock: () => new Date('2026-10-16T09:00:00.000Z'),
      report: (notice) => assert.notEqual(notice.kind, 'failed', JSON.stringify(notice)),
      followsHandPushes: true,
      checks: {
        head: async (url) => (url === other ? secondHead : theirHead),
        checks: async () => [],
        log: async () => assert.fail('no log is read'),
      },
      bases: [
        {
          repo: 'acme/api',
          base: 'main',
          tip: async () => {
            calls.push(`tip ${tip.slice(0, 1)}`);
            return tip;
          },
          mergeTree: async (head, at) => {
            calls.push(`merge ${head.slice(0, 1)} ${at.slice(0, 1)}`);
            return { kind: 'clean' };
          },
          branchTip: async (branch) => (branch.includes('/b2/') ? secondHead : theirHead),
        },
      ],
    });

    await intake.poll();
    // The merge of the two open pull requests with each other comes after the bases.
    assert.deepEqual(calls.slice(0, 3), ['tip e', 'merge a e', 'merge d e']);
    calls.length = 0;
    tip = 'f'.repeat(40);
    await intake.poll();
    assert.deepEqual(
      calls.filter((call) => call.startsWith('tip')),
      ['tip f'],
    );
    store.close();
  });
});
