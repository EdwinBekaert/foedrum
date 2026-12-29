// What holds a head someone else pushed back though it has a verdict: a conflict with main, a note
// that sends it back, a review to fix; and that a verdict on it counts whatever the last brief said.
// Through runServe and runCli on a fake GitHub, and the merge-tree on a fake git; no process starts.

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { describe, it } from 'node:test';
import type { ServeShell } from '../../src/cli/serve.ts';
import { type BaseCheckRepository, checkHandHead } from '../../src/engine/base-check.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { fold } from '../../src/engine/fold.ts';
import { createIntake } from '../../src/engine/intake.ts';
import { recordChecks } from '../../src/engine/pr-checks.ts';
import { checkedHead, verdictOn } from '../../src/engine/review-verdict.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Git } from '../../src/workspace/git.ts';
import { openMergeTree } from '../../src/workspace/merge-tree-git.ts';
import { suiteFolders } from '../helpers/attempt-worktrees.ts';
import { append } from '../helpers/barkeeper.ts';
import { blockersNotRead } from '../helpers/blockers.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeGitHub } from '../helpers/fake-github.ts';
import { fakeRecipes } from '../helpers/fake-recipes.ts';
import { FAKE_COMMIT } from '../helpers/fake-worktrees.ts';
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
import { handHead, verdictBrewery, wayBackSetup, webSetup } from '../helpers/review-verdict.ts';

const AWAITING_MERGE = 'foedrum:awaiting-merge';

/** A merge-tree where only `head` conflicts with the base. */
const conflicting = (head = handHead): Partial<ServeShell> => ({
  mergeTree: () => async (merged) =>
    merged === head ? { kind: 'conflicts', files: ['src/config.js'] } : { kind: 'clean' },
});

const ok = (result: { exitCode: number; stderr: string }): void =>
  assert.equal(result.exitCode, 0, result.stderr);

describe('a head pushed by hand that something holds back', () => {
  const w = verdictBrewery();
  const lines = (): string => w.f.lines.join('\n');
  const url = (): string => `https://github.com/acme/web/pull/${w.number()}`;
  const state = () => createCommandLog({ store: w.f.store, recipes: w.f.setup.recipes }).state();

  it('a conflict with main keeps it a draft, verdict or not', async () => {
    await w.serve({}, { base: true });
    w.pushByHand();
    await w.serve(conflicting(), { base: true });
    ok(await w.ready({ head: handHead }));
    await w.serve(conflicting(), { base: true });

    assert.equal(w.draft(), true, lines());
    assert.deepEqual(w.verdicts(), []);
    assert.ok(!w.labels().includes(AWAITING_MERGE), `${w.labels()}`);
    assert.match(w.status(), /conflicts with `main` at `b{8}` in src\/config\.js/, lines());
    assert.doesNotMatch(w.status(), /is ready to merge/);
    const status = await w.cli(['status']);
    ok(status);
    assert.match(status.stdout, /look at a pull request someone else pushed to/);
    // The comment a conflict posts speaks of a head Foedrum pushed.
    assert.doesNotMatch(w.comments().join('\n'), /no longer merges with it cleanly/);
  });

  it('is merged again once main moved, and is a draft again when it then conflicts', async () => {
    await w.serve({}, { base: true });
    w.pushByHand();
    await w.serve({}, { base: true });
    ok(await w.ready({ head: handHead }));
    await w.serve({}, { base: true });
    assert.equal(w.draft(), false, lines());

    w.moveBase();
    await w.serve(conflicting(), { base: true });
    assert.equal(w.draft(), true, lines());
    assert.match(w.status(), /conflicts with `main` at `f{8}` in src\/config\.js/);

    w.checks = 'passed';
    await w.serve({}, { base: true });
    assert.equal(w.draft(), true, 'main did not move again, so the conflict stands');
  });

  it('reports a merge with main that fails, and records the checks of the head all the same', async () => {
    await w.serve({}, { base: true });
    w.pushByHand();
    await w.serve(
      {
        mergeTree: () => async () => {
          throw new Error('bad object');
        },
      },
      { base: true },
    );

    assert.match(lines(), /merging .*\/pull\/1 with main: bad object/);
    assert.equal(state().batches.get('12-1')?.pullRequestChecks?.[url()]?.head, handHead);
  });

  /** One pass over the checks of a head read as `handHead`, against a fake repository. */
  const readHandHead = async (
    repository: Pick<BaseCheckRepository, 'mergeTree' | 'branchTip'>,
    controller = new AbortController(),
  ): Promise<void> => {
    const log = createCommandLog({ store: w.f.store, recipes: w.f.setup.recipes });
    const clock = () => new Date();
    const failed = (what: string): void => assert.fail(what);
    const repositories = [
      { repo: 'acme/web', base: 'main', tip: async () => 'f'.repeat(40), ...repository },
    ];
    await recordChecks(
      {
        log,
        reader: {
          head: async () => handHead,
          checks: async () => [
            { name: 'ci', kind: 'check_run' as const, conclusion: 'success' as const },
          ],
          log: async () => assert.fail('no log is read'),
        },
        clock,
        failed,
        followsHandPushes: true,
        mergeHandHead: (of) =>
          checkHandHead({ log, repositories, clock, failed }, of, controller.signal),
      },
      controller.signal,
    );
  };

  it('records neither a merge nor checks of the head once the pass is given up', async () => {
    await w.serve();
    const controller = new AbortController();
    const count = w.events();

    await readHandHead(
      {
        mergeTree: async () => {
          controller.abort();
          return { kind: 'clean' };
        },
        branchTip: async () => handHead,
      },
      controller,
    );

    assert.equal(controller.signal.aborted, true);
    assert.equal(w.events(), count);
  });

  it('is not merged while the bottle branch holds another commit', async () => {
    await w.serve();

    await readHandHead({
      mergeTree: async () => assert.fail('a head the branch does not hold was merged'),
      branchTip: async () => FAKE_COMMIT,
    });

    assert.deepEqual(state().batches.get('12-1')?.baseChecks ?? [], []);
    assert.equal(state().batches.get('12-1')?.pullRequestChecks?.[url()]?.head, handHead);
  });

  it('is a draft again when a note sends its batch back before the move is recorded', async () => {
    w.f.setup = wayBackSetup(w.f.dir.path);
    await w.serve({}, { base: true });
    w.pushByHand();
    await w.serve({}, { base: true });
    ok(await w.ready({ head: handHead }));
    await w.serve({}, { base: true });
    assert.equal(w.draft(), false, lines());

    ok(await w.cli(['send-back', w.target(), 'Name the flag.']));
    const seen: boolean[] = [];
    await w.serve(
      {},
      {
        base: true,
        each: async () => {
          if (state().batches.get('12-1')?.lane.kind === 'brewing') seen.push(w.draft());
        },
      },
    );

    assert.ok(seen.includes(true), `${seen}\n${lines()}`);
  });

  it('stays a draft after the round of a note left its head as it was, until a new verdict', async () => {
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

    const batch = state().batches.get('12-1');
    assert.equal(batch?.lane.kind, 'on_tap', lines());
    assert.equal(batch?.steps.get('brew')?.attempts.size, 2, lines());
    assert.equal(w.head(), handHead);
    assert.equal(w.draft(), true, lines());
    assert.ok(!w.labels().includes(AWAITING_MERGE), `${w.labels()}`);

    ok(await w.ready({ head: handHead }));
    await w.serve({}, { base: true });
    assert.equal(w.draft(), false, lines());
  });

  it('is held by a recorded review that has to start a fix round', async () => {
    w.f.setup = wayBackSetup(w.f.dir.path);
    await w.serve({}, { base: true });
    w.pushByHand();
    await w.serve({}, { base: true });
    const head = (): string | undefined => {
      const now = state();
      const batch = now.batches.get('12-1') ?? assert.fail('no batch');
      return checkedHead(now, batch, url(), w.f.setup.recipes);
    };
    assert.equal(head(), handHead);

    append(w.f.store, [
      eventBuilders['pull_request.reviews_read']({
        batchId: '12-1',
        pullRequest: url(),
        reviews: [{ id: 81, by: 'ann', body: 'Name the flag.', comments: [] }],
      }),
    ]);

    assert.equal(head(), undefined);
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
  /** A head someone else pushed, whose move is recorded and whose checks passed. */
  const moved = [
    ...openedOnTap(),
    baseChecked('b1', firstHead, baseTip, { branchMoved: theirHead }),
    checksFinished('b1', theirHead, [passedCheck]),
  ];
  const read = (...more: Event[]) => {
    const folded = fold([...moved, ...more]);
    const batch = folded.batches.get('b1') ?? assert.fail('no batch b1');
    return {
      head: checkedHead(folded, batch, fixPullRequest),
      verdict: verdictOn(batch, fixPullRequest, theirHead)?.name,
    };
  };

  it('holds a head someone else pushed, also once the move is recorded', () => {
    assert.equal(read(given()).head, theirHead);
    assert.equal(read(reviews(81), given()).head, undefined);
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
    const recipes = fakeRecipes({});
    const other = 'https://github.com/acme/api/pull/13';
    store.replay([...openedOnTap(), ...openedOnTap('b2', 'ale', secondHead, other)]);
    const log = createCommandLog({ store, recipes });
    let tip = 'e'.repeat(40);
    const calls: string[] = [];
    const intake = createIntake({
      log,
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

describe('a verdict on a head pushed by hand after a brief from while the setting was off', () => {
  const w = verdictBrewery();
  const lines = (): string => w.f.lines.join('\n');

  it('makes the pull request ready, and a head pushed after it a draft again', async () => {
    w.f.setup = webSetup(w.f.dir.path, { barkeeperDecidesReady: false });
    await w.serve();
    assert.equal(w.draft(), false, lines());
    w.checks = 'failed';
    await w.serve();
    assert.equal(w.draft(), true, lines());

    w.f.setup = webSetup(w.f.dir.path);
    w.pushByHand();
    w.checks = 'passed';
    await w.serve();
    ok(await w.ready({ head: handHead }));
    await w.serve();
    assert.equal(w.draft(), false, lines());
    assert.equal(w.verdicts().length, 1, w.comments().join('\n'));

    w.pushByHand(handHead.split('').reverse().join(''));
    await w.serve();
    assert.equal(w.draft(), true, lines());
  });
});

describe('the merge-tree of a head the clone may not have', () => {
  const nextFolder = suiteFolders('serve-verdict-hand');
  const TIP = 'c'.repeat(40);

  it('fetches the head of the pull request from the tip before it merges', async () => {
    const calls: string[][] = [];
    const git: Git = async (_cwd, args) => {
      calls.push([...args]);
      if (args[1] === 'init')
        mkdirSync((args[0] ?? '').replace('--git-dir=', ''), { recursive: true });
      if (args.includes('--show-object-format')) {
        return { code: 0, stdout: '/work/clone\nsha1\n', stderr: '' };
      }
      return { code: args[0] === 'config' ? 1 : 0, stdout: `${'f'.repeat(40)}\0`, stderr: '' };
    };
    const merge = openMergeTree({
      git,
      clone: '/work/clone',
      own: { url: 'https://github.com/acme/web.git', root: nextFolder(), id: () => 'one' },
    });

    assert.deepEqual(await merge(handHead, TIP, undefined, 7), { kind: 'clean' });
    const commands = calls.map((args) => args.slice(1));
    const at = (command: string): number => commands.findIndex(([name]) => name === command);
    assert.deepEqual(commands[at('update-ref')], ['update-ref', 'refs/heads/base', TIP]);
    assert.ok(commands[at('fetch')]?.includes('+refs/pull/7/head:refs/heads/pull'), `${calls}`);
    assert.ok(at('update-ref') < at('fetch') && at('fetch') < at('merge-tree'), `${calls}`);
  });
});
