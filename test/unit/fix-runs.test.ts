// serve's small fixes over a log held in memory: why each fix ends unpushed, and what a pushed one
// leaves of the batch. A fake fix session and a fake push; no process starts.

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import { createFixRuns, type FixRepository } from '../../src/engine/fix-runs.ts';
import type { FixResult, FixSession } from '../../src/engine/fix-session.ts';
import { fixesOf, fixKey } from '../../src/engine/fixes.ts';
import { fold } from '../../src/engine/fold.ts';
import { branchPushes } from '../../src/engine/pull-request.ts';
import { presentHead } from '../../src/engine/review-verdict.ts';
import { taskTreeStart } from '../../src/engine/task-tree.ts';
import { worktreeClaims } from '../../src/engine/worktree-claims.ts';
import type { Event } from '../../src/schemas/events.ts';
import { PushResult } from '../../src/schemas/store.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import {
  firstHead,
  fixPullRequest,
  fixRound,
  openedOnTap,
  orderedWith,
  secondHead,
} from '../helpers/open-pull-request.ts';

const COMMIT = '1f'.repeat(20);
const PATCH = 'diff --git a/README.md b/README.md\n@@ -1 +1 @@\n-Teh.\n+The.\n';
const TEST_MAP = JSON.stringify({
  modules: [
    {
      name: 'app',
      code: ['src/**'],
      tests: { paths: ['test/**'] },
      testReport: { format: 'tap', path: 'report.tap' },
      coverage: 'none',
    },
  ],
});
const DONE: FixResult = { kind: 'done', commit: COMMIT, patch: PATCH };

const recorded = (what: string | undefined, result: unknown): Event =>
  eventBuilders['effect.applied']({
    key: effectKey.encode(fixKey('b1', 1, what)),
    result,
  });

const ordered = (brewer = 'nipper'): Event =>
  recorded(undefined, {
    pullRequest: fixPullRequest,
    head: firstHead,
    brewer,
    order: 'one sentence',
  });

/** The change a try left, and its approval. */
const approved: Event[] = [
  recorded('try.1', {}),
  recorded('change.1', { commit: COMMIT, patch: PATCH }),
  recorded('answer.1', { commit: COMMIT }),
];

describe('the fix runs of serve', () => {
  let events: Event[];
  let stop: AbortController;

  beforeEach(() => {
    events = [...openedOnTap(), ordered()];
    stop = new AbortController();
  });

  const repository = (push: Parameters<typeof fakeBranchPush>[0] = {}): FixRepository => ({
    push: fakeBranchPush({
      remoteTip: async () => firstHead,
      changedLines: async () => [{ path: 'README.md', lines: 2 }],
      ...push,
    }),
  });

  /** One poll, and the end of what it started. */
  const polled = async ({
    at = repository(),
    session = async () => DONE,
  }: {
    /** Null for a repository foedrum.jsonc no longer names. */
    at?: FixRepository | null;
    session?: FixSession;
  } = {}): Promise<void> => {
    const runs = createFixRuns({
      state: () => fold(events),
      record: async (key, result) => {
        events.push(eventBuilders['effect.applied']({ key: effectKey.encode(key), result }));
      },
      session,
      repository: () => at ?? undefined,
      lines: () => 50,
      limit: () => 1,
      signal: stop.signal,
    });
    runs.poll();
    await runs.settled();
  };

  const fix = () => fixesOf(fold(events), 'b1')[0] ?? assert.fail('no fix');
  const why = (): string => {
    const { end } = fix();
    return end?.kind === 'unpushed' ? end.why : assert.fail(JSON.stringify(end));
  };

  it('starts no fix while the Brewery winds down, and leaves it open', async () => {
    events.push(eventBuilders['wind_down.started']());
    let asked = 0;
    await polled({
      session: async () => {
        asked += 1;
        return DONE;
      },
    });

    assert.equal(asked, 0);
    assert.equal(fix().started, false);
    assert.equal(fix().end, undefined);
  });

  it('has the head of a pushed fix as the present head before its checks are read', async () => {
    events.push(...approved);
    await polled();
    const state = fold(events);
    const batch = state.batches.get('b1') ?? assert.fail('no batch');

    assert.equal(presentHead(state, batch, fixPullRequest), COMMIT);
  });

  it('ends a fix whose repository foedrum.jsonc no longer names', async () => {
    await polled({ at: null, session: async () => assert.fail('a session ran') });

    assert.match(why(), /no longer names its repository/);
  });

  it('ends a fix serve had started and records no end of', async () => {
    events.push(recorded('try.1', {}));
    await polled({ session: async () => assert.fail('a session ran again') });

    assert.match(why(), /serve stopped/);
  });

  it('ends a fix whose session throws, with what it said', async () => {
    await polled({
      session: async () => {
        throw new Error('the clone is gone');
      },
    });

    assert.match(why(), /it failed: the clone is gone/);
  });

  it('says serve stopped when the session ends after the stop', async () => {
    await polled({
      session: async () => {
        stop.abort();
        return DONE;
      },
    });

    assert.match(why(), /serve stopped/);
  });

  it('keeps no change longer than the log takes', async () => {
    const patch = `${PATCH}${'+line\n'.repeat(11_000)}`;
    await polled({ session: async () => ({ kind: 'done', commit: COMMIT, patch }) });

    assert.equal(fix().change, undefined);
    assert.match(why(), /longer than 60000 characters/);
  });

  it("reads the Brewery's test map of the repository, where it keeps one", async () => {
    events = [...openedOnTap(), ordered('gauger')];
    const at = repository({
      changedLines: async () => [{ path: 'test/a.test.js', lines: 2 }],
      fileAt: async () => assert.fail('the map of the repository was read'),
    });
    await polled({ at: { ...at, testMap: { text: TEST_MAP } } });

    assert.equal(fix().change?.commit, COMMIT);
  });

  it('keeps no change of the gauger where the repository holds no test map', async () => {
    events = [...openedOnTap(), ordered('gauger')];
    await polled({ at: repository({ fileAt: async () => undefined }) });

    assert.equal(fix().change, undefined);
    assert.match(why(), /no test map/);
  });

  it('pushes nothing on a branch that is gone', async () => {
    events.push(...approved);
    await polled({
      at: repository({
        remoteTip: async () => undefined,
        push: async () => assert.fail('pushed'),
      }),
    });

    assert.match(why(), /branch of the pull request is gone/);
  });

  it('pushes nothing once the batch is no longer on tap', async () => {
    events.push(...approved, eventBuilders['batch.cancelled']({}));
    await polled({ at: repository({ push: async () => assert.fail('pushed') }) });

    assert.match(why(), /batch b1 is cancelled now/);
  });

  it('records a commit an earlier serve pushed, and pushes it once', async () => {
    events.push(...approved);
    await polled({
      at: repository({ remoteTip: async () => COMMIT, push: async () => assert.fail('pushed') }),
    });

    assert.deepEqual(fix().end, { kind: 'pushed', repo: 'acme/api', round: 1, commit: COMMIT });
  });

  it('ends a fix whose push throws, with what it said', async () => {
    events.push(...approved);
    await polled({
      at: repository({
        push: async () => {
          throw new Error('the network is down');
        },
      }),
    });

    assert.match(why(), /it could not be pushed: the network is down/);
  });

  it('leaves the approval standing when serve stops during the push', async () => {
    events.push(...approved);
    await polled({
      at: repository({
        push: async () => {
          stop.abort();
          throw new Error('aborted');
        },
      }),
    });

    assert.equal(fix().end, undefined);
    assert.equal(fix().approved, true);
  });

  it('starts the next attempt of the batch at the commit a fix pushed', async () => {
    events.push(...approved);
    await polled();
    const state = fold(events);
    const batch = state.batches.get('b1') ?? assert.fail('no batch');

    assert.equal(taskTreeStart(batch, { repo: 'ACME/api', base: 'main' }), COMMIT);
    assert.throws(() => taskTreeStart(batch, { repo: 'acme/web', base: 'main' }), /not acme\/web/);
    // The remote holds the commit: the cleanup keeps no branch of the clone for it.
    const ended = fold([...events, eventBuilders['batch.cancelled']({})]);
    assert.deepEqual([...(worktreeClaims(ended, []).unpushed?.keys() ?? [])], []);
  });

  it('claims the worktrees of both tries of a fix until it ends', () => {
    events.push(...approved);
    const leased = () => worktreeClaims(fold(events), []).leased;

    assert.deepEqual(leased(), [
      { batchId: 'b1', stepId: 'small-fix', attempt: 1 },
      { batchId: 'b1', stepId: 'small-fix', attempt: 2 },
    ]);
    events.push(recorded('end', { kind: 'unpushed', why: 'the brewer changed nothing' }));
    assert.deepEqual(leased(), []);
  });

  it('leaves the push of a later round at its own commit after a fix of the first', async () => {
    events.push(...approved);
    await polled();
    events.push(...fixRound('b1', COMMIT, secondHead));

    assert.deepEqual(
      branchPushes(fold(events), 'b1').map((push) => PushResult.parse(push).commit),
      [COMMIT, secondHead],
    );
  });

  it('moves the task tree of a batch with no path too', () => {
    const state = fold([
      ...orderedWith('b1', 'ale'),
      recorded('end', { kind: 'pushed', repo: 'acme/web', round: 1, commit: COMMIT }),
    ]);

    assert.deepEqual(state.batches.get('b1')?.taskTree, {
      kind: 'fixed',
      repo: 'acme/web',
      commit: COMMIT,
      after: 0,
    });
  });
});
