# 1527. The driver lock's real process tests go, and a worker thread holds the lock in its unit test

Date: 2026-12-06 · Status: Accepted · Amends [0523](0523-chaos-trials-play-on-a-store-in-memory.md) (the real driver lock is no longer tested by `test/integration/driver-lock.test.ts`) and [0075](0075-only-a-lower-bound-reads-the-wall-clock-and-doctor-runs-against-stub-tools.md) (the driver lock test whose wait has only a guard against a hang is a unit test, and its holder a thread)

## Context
`test/integration/driver-lock.test.ts` (3 tests) started real `node` children that took the driver lock ([ADR 0037](0037-attempt-worktrees-in-the-engine-and-driver-locks.md)):
a child refused while the test held the lock, then let in once released;
a lock a child let go of 5 s after it took it, waited for with `waitMs: hangGuardMs` (#212, ADR 0075);
and a lock taken over after its child killed itself without releasing it, the holder file then naming the new process.
ADR 0523 names the file as the test of the real driver lock.
#1419 aims at no test starting an external tool, node as a tool included ([ADR 1486](1486-the-test-preloads-and-wrappers-are-tested-in-process-without-a-node-child.md)).

## Decision
- **A worker thread stands for the other process** in `test/unit/driver-lock.test.ts`, which takes the lock through `lockDriver` as a driver does, so it keeps to the rule that nothing else opens a lock file ([ADR 0429](0429-a-brewing-batch-no-step-of-which-has-started-reads-as-ready-and-recipe-and-order-check-the-brewery-s-files-first.md)).
  SQLite keeps the locks of two connections apart within a process as between processes, as the file's other tests already rely on.
  - The wait: the thread holds the lock, this thread is refused with `waitMs: 0`, then waits with only `hangGuardMs` as a guard while the thread lets go 5 s later, as the deleted test's child did: more than the default wait (2 s, about 3 s on Windows), so the test fails if `waitMs` is not kept to. It takes the lock, and the thread had let go first.
  - The takeover: the thread holds the lock and is terminated without releasing it; the lock is taken, and the holder file names the new holder.
- The refusal while the lock is held and the take after a release were already held by the unit tests `refuses a second process of the same driver while the first holds the lock, naming it` and `can be taken again once released, and a second release does nothing` (the pull request lists each check with where it is held).
- `test/integration/driver-lock.test.ts` is deleted.

## Consequences
- No test of the driver lock starts a process. The two new tests run in `npm test`, on every leg.
- What only a real child showed is no longer run by any test: that the operating system drops a process's SQLite file lock when the process dies, which is SQLite's and the operating system's, not Foedrum's. The takeover test shows that the lock of a thread that ended without releasing it is free, which node's teardown of the thread's database gives, not the operating system.
- The wait test still lets go 5 s after this thread starts waiting, a delay, not a limit: a loaded machine that starts the wait later only makes the wait shorter, and the test passes either way (ADR 0070). It adds those 5 s to `npm test`, as the deleted test did to the integration run.

## Existing Brewery
Nothing by hand: no Brewery file, setting or behaviour changes.

## Alternatives considered
- **A seam in `takeFileLock` to fake the holder:** the takeover would then test the fake, not SQLite's lock, and `src/platform/file-lock.ts` would change for a test.
- **Keep the integration file:** it starts node as a tool, which #1419 removes.
