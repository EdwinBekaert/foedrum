# 1376. Serve and status say that no serve runs and that the checkout is behind origin/main, and refuse neither

Date: 2026-12-05 · Status: Accepted · Amends [0346](0346-the-live-line-runs-from-a-brew-s-first-second-to-its-last-with-gh-s-moving-mark.md) (serve's start says one more thing) and [0188](0188-foedrum-status-watch-redraws-a-board-of-the-live-batches.md) (the board starts with lines of its own) · Amended by [1566](1566-serve-says-and-records-a-loop-that-took-longer-than-60-seconds.md) and [1753](1753-a-merged-tree-check-holds-a-place-only-while-serve-runs-and-serve-renews-its-heartbeat-beside-its-loop.md)

## Context
Two states of serve went unsaid, three times in a week.
`foedrum status` and its watch board showed the batches as they were, with no word that nothing drove them.
And serve runs the checkout's working tree, which nothing pulls: a restart without a pull ran code 41 commits behind origin/main, and nothing said so.
The Cellar's lock ([ADR 0037](0037-attempt-worktrees-in-the-engine-and-driver-locks.md)) tells a command whether a driver holds the work root, but it is a file, and an idle serve leaves no record in the store: the batch leases ([ADR 0044](0044-batch-leases-held-by-the-driver-and-one-command-log.md)) exist only while a batch is held.

## Decision
- **Both are said; neither refuses.** The maintainer decided so on 2026-12-03.
- **A serve records a heartbeat in the store**: at each tick it writes the time into a table of one row, `serve_seen`, with no event, lease or effect. It writes also when it holds no batch, since an idle serve is the case to tell.
- **"Not running" is read from that row, never from the process list.** `foedrum status` and the watch board start with `serve is not running (last seen 2026-12-03 15:28 UTC)`, to the minute in UTC, when the time is more than two minutes old, and `serve is not running` when no serve ever wrote one. Two minutes are 24 ticks ([ADR 0250](0250-the-supervisor-is-one-tick-the-commands-own-the-interval.md)): a tick that takes long, as a slow git does, still reads as a serve that runs. The board reads the row afresh at each board, as it reads the batches.
- **"The checkout" is the one Foedrum's code runs from**: the folder two up from the running module (`src/` as run, `dist/` as built), when it holds a `.git`, a folder or a worktree's file. It is not the Brewery's folder, which serve runs in and whose origin is the Brewery's repository: the code is the working tree of another checkout, which nothing pulls. An installed package has none, and then serve and status say nothing of it, and run no git.
- **Serve fetches at its start.** After it holds the Cellar's lock, before its first tick, it runs `git fetch origin main` in that checkout, then counts `HEAD..origin/main` there, and says `this checkout is 41 commits behind origin/main: pull and restart serve to run them`, `1 commit … run it` for one, nothing for none. A fetch that fails, or a git that cannot start, is one line, `could not fetch origin's main: <git's first line>`, and serve goes on. Serve's stop signal reaches that git: a Ctrl+C while the network hangs stops the fetch at once, says nothing of it, and serve stops. Git runs as the engine's git runs in a clone ([ADR 0137](0137-the-push-its-lookup-and-the-worktree-fetch-run-in-the-clone-again.md)).
- **`foedrum status` and the board read, and fetch nothing.** They count `HEAD..origin/main` in the same checkout as serve's last fetch left the ref, and say the same line; where the ref cannot be read, or git cannot start, they say nothing. The board counts once, before its first board, and its lines come before its header and count against the terminal's height. Each line sits above the batches, the line about serve first.
- **The base is `origin/main`**, as the order says, whatever base a target repository names.

## Consequences
- The event store's schema is at one version more; a read-only reader at the older version is refused, as for any migration ([ADR 0030](0030-only-commands-that-change-state-are-recorded.md)).
- A Brewery with no store has no heartbeat: the board says `serve is not running` over `No live batches.`, while `foedrum status` still says `No batches yet.`, as it did and as [ADR 0154](0154-lane-labels-on-the-order-s-issue-and-the-status-comment-s-path-line.md) says: a folder with no store may not be a Brewery at all, and its answer there is one line.
- A serve killed less than two minutes ago reads as one that runs.
- A fetch into the checkout writes its remote ref outside the writer lock, as the clone's other gits do ([ADR 0351](0351-the-clone-s-packed-refs-lock-is-stale-under-the-writer-lock-unless-a-local-target-shares-the-clone.md)); it runs once, before serve's first tick.
- Nothing from before the first publish is kept: no store written by an older Foedrum is read for a heartbeat.

## Alternatives considered
- **Read the lock file's holder** (`driverRuns`). It says a driver holds the work root, not when it was last alive, and a stale file left by a kill would say it runs.
- **Refuse to start serve while behind.** The maintainer chose to say it; a person may run old code on purpose.
- **A fetch of its own on each `foedrum status`.** It would make a read-only command slow and dependent on the network.
- **Count the Brewery's folder.** Its origin is the Brewery's repository, so it would say nothing of the code that goes stale, the case this record was made for.
