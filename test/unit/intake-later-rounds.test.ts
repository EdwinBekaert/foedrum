// The edges of the intake's own start of a later round of a guest tasting: the quiet period without
// a guest-tasting recipe, a listing that does not say whether a pull request is a draft, a head that
// moved between the listing and the read, a head with no check, no reader of checks, and a read of
// the checks that fails; and that the checks are read first, then the pull request without its
// commits and files. The intake alone over fake reads, a fake claim host and an in-memory store; no
// process and no network. Serve's whole loop is test/unit/serve-later-rounds.test.ts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import type { BumpOrderReads, ListedBump, ReadBump } from '../../src/engine/bump-orders.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import {
  createIntake,
  type IntakeNotice,
  type IntakeOptions,
  type TargetTracker,
} from '../../src/engine/intake.ts';
import type { Claimant } from '../../src/engine/issue-claims.ts';
import type { PullRequestCheckReader, ReadCheck } from '../../src/engine/pr-checks.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { pullRequestOf } from '../../src/schemas/events.ts';
import { CommitSha } from '../../src/schemas/store.ts';
import { blockersNotRead } from '../helpers/blockers.ts';
import { bumpFacts, DEPENDABOT } from '../helpers/bump-facts.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeGitHub } from '../helpers/fake-github.ts';
import { NEW_HEAD, posted, REVIEWED_HEAD, THIRD_HEAD } from '../helpers/guest-rounds.ts';
import { addedByAuthor } from '../helpers/labels-added.ts';
import { claimOrigin, pullRequestFacts } from '../helpers/pull-request-claim.ts';

const web = 'acme/web';
const MINUTE = 60_000;
const start = new Date('2026-12-20T12:00:00.000Z');
const alice: Claimant = { brewery: 'alice/brewery', login: 'alice' };
const repositories: IntakeOptions['repositories'] = [
  { repo: web, alias: 'web', filter: { labels: ['foedrum'] } },
];
const tracker: TargetTracker = {
  issues: async () => [],
  pullRequest: async () => 'open',
  labelsAdded: addedByAuthor(() => []),
  blockers: blockersNotRead,
};
const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
if (!loaded.valid) throw new Error(loaded.problems.join('\n'));
const { recipes } = loaded;

/** A check run of GitHub that finished and passed. */
const passed: ReadCheck = { name: 'ci', kind: 'check_run', conclusion: 'success' };

describe('createIntake: the later round of a pull request a guest tasting reviewed', () => {
  let store: EventStore;
  let log: CommandLog;
  let github: ReturnType<typeof fakeGitHub>;
  let notices: IntakeNotice[];
  let asked: string[];
  let now: Date;
  /** What the listing says of the pull request 7. */
  let listed: ListedBump;
  /** The head the read of the pull request 7 finds, apart from the listing's. */
  let readHead: string;
  /** The checks the reader finds on the head. */
  let found: () => readonly ReadCheck[];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    github = fakeGitHub();
    notices = [];
    asked = [];
    now = start;
    listed = { number: 7, author: 'Carol', head: NEW_HEAD, draft: false };
    readHead = NEW_HEAD;
    found = () => [passed];
    // The earlier round, whose brief a person had posted, and whose claim serve released.
    store.withTransaction((tx) => {
      for (const event of [
        ...posted({ batchId: 'web-7', head: REVIEWED_HEAD, issue: 7 }),
        ...['release.label', 'release.ref'].map((effect) =>
          eventBuilders['effect.applied']({
            key: effectKey.encode({ batchId: 'web-7', effect }),
            result: null,
          }),
        ),
      ]) {
        tx.append(event);
      }
    });
  });
  afterEach(() => store.close());

  const reads: BumpOrderReads = {
    list: async () => [listed],
    pull: async (_repo, number) => {
      asked.push(`pull ${number}`);
      return pullRequestFacts(readHead);
    },
    // The full facts, commits and files with them, which no later round asks for.
    read: async (_repo, number): Promise<ReadBump> => {
      asked.push(`read ${number}`);
      return { ...pullRequestFacts(readHead), facts: bumpFacts() };
    },
  };
  // Refuses what GitHub's reader refuses: a url that names no pull request, a head that is no sha.
  const reader: PullRequestCheckReader = {
    // Only the check pass reads a head: it reads web-7's claimed pull request, on tap (#2113).
    head: async (url) => {
      const { repo, number } = pullRequestOf(url);
      asked.push(`head ${repo}#${number}`);
      return NEW_HEAD;
    },
    checks: async (url, head) => {
      const { repo, number } = pullRequestOf(url);
      assert.equal(CommitSha.safeParse(head).success, true, `${head} is no sha`);
      asked.push(`checks ${repo}#${number} ${head}`);
      return found();
    },
    log: async () => assert.fail('the pass reads no log'),
  };
  const intake = (readsChecks = true, archived: string[] = []) =>
    createIntake({
      log,
      archived: () => new Set(archived),
      tracker,
      claims: github.host,
      claimant: alice,
      authors: ['alice', 'carol'],
      repositories,
      capacity: 5,
      clock: () => now,
      report: (notice) => notices.push(notice),
      bumps: { reads, repositories },
      ...(readsChecks ? { checks: reader } : {}),
    });
  /** What the check pass of one poll asks of web-7's claimed pull request, before any round. */
  const passRead = [`head ${web}#7`, `checks ${web}#7 ${NEW_HEAD}`];
  /** How a failed read of the check pass names that pull request. */
  const passFailed = `reading the checks of https://github.com/${web}/pull/7`;
  const ids = () => [...log.state().batches.keys()];
  const later = (minutes: number) => {
    now = new Date(now.getTime() + minutes * MINUTE);
  };

  it('starts the round 15 minutes after it first read the head, never a minute before, and reads no check for the round until then', async () => {
    const polling = intake();
    await polling.poll();
    later(14);
    await polling.poll();
    assert.deepStrictEqual(ids(), ['web-7']);
    assert.deepStrictEqual(asked, [...passRead, ...passRead]);
    later(1);
    await polling.poll();
    assert.deepStrictEqual(ids(), ['web-7', 'web-7-2']);
    // The check pass of each poll asked first; what is left is the round's.
    assert.deepStrictEqual(asked.splice(0, 6), [...passRead, ...passRead, ...passRead]);
    assert.deepStrictEqual(asked, [`checks ${web}#7 ${NEW_HEAD}`, 'pull 7']);
    assert.equal(log.state().batches.get('web-7-2')?.claimedPullRequest?.head, NEW_HEAD);
  });

  it('starts the round though the state worktree holds a folder of the earlier one, unless the store forgot a round', async () => {
    // The worktree has a folder for each batch the store knows, and keeps those it archived.
    for (const [folders, expected] of [
      [['web-7', 'web-7-9'], ['web-7']],
      [['web-7'], ['web-7', 'web-7-2']],
    ] as const) {
      const polling = intake(true, [...folders]);
      await polling.poll();
      later(15);
      await polling.poll();
      assert.deepStrictEqual(ids(), expected, folders.join(' '));
    }
  });

  it('starts the round of a pull request Dependabot opened', async () => {
    listed = { ...listed, author: DEPENDABOT };
    const polling = intake();
    await polling.poll();
    later(15);
    await polling.poll();
    assert.deepStrictEqual(ids(), ['web-7', 'web-7-2']);
  });

  it('starts no round of a pull request nobody in users opened, or whose account is gone, and reads nothing for one', async () => {
    for (const author of ['bob', undefined]) {
      listed = { ...listed, author };
      asked = [];
      const polling = intake();
      await polling.poll();
      later(20);
      await polling.poll();
      assert.deepStrictEqual(ids(), ['web-7'], String(author));
      // The check pass alone asked.
      assert.deepStrictEqual(asked, [...passRead, ...passRead], String(author));
    }
  });

  it('leaves a round it ordered that stopped at a moved head to a person when nobody in users opened the pull request, and ends it otherwise', async () => {
    const batchId = 'web-7-2';
    store.withTransaction((tx) => {
      tx.append(
        eventBuilders['batch.ordered']({
          batchId,
          order: { issue: 7, repo: web },
          routeBy: '2026-12-31T00:00:00.000Z',
          claimedPullRequest: claimOrigin(NEW_HEAD),
        }),
      );
      tx.append(
        eventBuilders['batch.stuck']({
          batchId,
          reason: { kind: 'head_moved', stepId: 'checks', approved: NEW_HEAD, now: THIRD_HEAD },
          options: ['cancel'],
          remindAt: '2026-12-31T00:00:00.000Z',
          at: start.toISOString(),
        }),
      );
    });
    const lane = () => log.state().batches.get(batchId)?.lane.kind;
    listed = { ...listed, head: THIRD_HEAD, author: 'bob' };
    await intake().poll();
    assert.equal(lane(), 'stuck');
    listed = { ...listed, author: 'carol' };
    await intake().poll();
    assert.equal(lane(), 'cancelled');
  });

  it('counts a listing that does not say whether the pull request is a draft as a draft', async () => {
    listed = { number: 7, author: 'carol', head: NEW_HEAD };
    const polling = intake();
    await polling.poll();
    later(20);
    await polling.poll();
    assert.deepStrictEqual(ids(), ['web-7']);
    assert.deepStrictEqual(asked, [...passRead, ...passRead]);
  });

  it('starts nothing when the pull request moved to another head between the listing and its read', async () => {
    readHead = THIRD_HEAD;
    const polling = intake();
    await polling.poll();
    later(20);
    await polling.poll();
    assert.deepStrictEqual(asked.splice(0, 4), [...passRead, ...passRead]);
    assert.deepStrictEqual(asked, [`checks ${web}#7 ${NEW_HEAD}`, 'pull 7']);
    assert.deepStrictEqual(ids(), ['web-7']);
  });

  it('starts nothing for a head with no check run and no commit status at all', async () => {
    found = () => [];
    const polling = intake();
    await polling.poll();
    later(20);
    await polling.poll();
    assert.deepStrictEqual(asked.splice(0, 4), [...passRead, ...passRead]);
    assert.deepStrictEqual(asked, [`checks ${web}#7 ${NEW_HEAD}`]);
    assert.deepStrictEqual(ids(), ['web-7']);
  });

  it('starts nothing when no checks can be read', async () => {
    const polling = intake(false);
    await polling.poll();
    later(20);
    await polling.poll();
    assert.deepStrictEqual(asked, []);
    assert.deepStrictEqual(ids(), ['web-7']);
  });

  it('reports a read of the checks that fails once, starts nothing, and starts the round once a pass reads them', async () => {
    let failing = true;
    found = () => {
      if (failing) throw new Error('502 checks');
      return [passed];
    };
    const polling = intake();
    await polling.poll();
    later(20);
    await polling.poll();
    later(1);
    await polling.poll();
    assert.deepStrictEqual(ids(), ['web-7']);
    // The check pass reports its read at each poll; the round's read is said once.
    assert.deepStrictEqual(
      notices.filter((notice) => notice.kind === 'failed').map((notice) => notice.what),
      [passFailed, passFailed, 'reading the checks of acme/web#7', passFailed],
    );
    failing = false;
    later(1);
    await polling.poll();
    assert.deepStrictEqual(ids(), ['web-7', 'web-7-2']);
  });

  it('reports a read of the checks that fails again once a read of them succeeded in between', async () => {
    let failing = true;
    found = () => {
      if (failing) throw new Error('502 checks');
      return [{ ...passed, conclusion: 'failure' }];
    };
    const polling = intake();
    await polling.poll();
    later(20);
    await polling.poll();
    failing = false;
    later(1);
    await polling.poll();
    failing = true;
    later(1);
    await polling.poll();
    assert.deepStrictEqual(ids(), ['web-7']);
    assert.deepStrictEqual(
      notices.filter((notice) => notice.kind === 'failed').map((notice) => notice.what),
      [
        passFailed,
        passFailed,
        'reading the checks of acme/web#7',
        passFailed,
        'reading the checks of acme/web#7',
      ],
    );
  });
});
