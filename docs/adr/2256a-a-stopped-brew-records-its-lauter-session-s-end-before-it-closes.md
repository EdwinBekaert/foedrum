# 2256a. A stopped brew records its lauter session's end before it closes

Date: 2026-12-25 · Status: Accepted · Amends [0063](0063-foedrum-serve-its-configuration-and-wiring.md) (a stopped `foedrum brew` records the end of its lauter session before it closes), [0222](0222-a-recipe-s-brewer-step-may-be-interactive.md) (after a stop its signal handler sees, `foedrum brew` reads the out doc of an open lauter session, a valid one counting whatever `claude`'s exit code, and a lost session's out doc is named) and [0251](0251-foedrum-resume-s-runner-keeps-an-overrun-s-out-doc-and-opens-no-session-after-a-stop.md) (what an open lauter session writes after a stopped brew's signal is read, and the cancelled end of a lauter run whose session had not opened is not recorded)

## Context

A closed terminal hangs up foedrum and the `claude` of an open session alike.
`foedrum brew` left its loop at once, and closing its driver records no end ([ADR 0063](0063-foedrum-serve-its-configuration-and-wiring.md)).
So the plan a person had corrected in a lauter session was lost, though `claude` wrote it before it exited.
A later write to the closed terminal also fails as an `error` event on standard output, which ends node when nothing listens.

## Decision

- **A stopped brew waits for its open lauter session and records its end**, then closes.
  The lauter step is the one the batch's recipe marks `chosenBy: "lauter"`, whichever command opened its session.
- **It waits at most 2 minutes**, counted once what brew was doing at the stop has ended.
  `claude` has been reported to take 65 to 71 s to exit on a hang-up with long `SessionEnd` hooks, and the attempt's lease of 5 minutes outlasts the wait.
- **It starts nothing after the stop**, the step the recorded end makes due included, also in a tick under way.
  A lauter run whose session has not opened opens none, and its cancelled end is not recorded.
  With a lauter session or without one, the tick under way at the stop begins no further start or effect.
- **It reports no ended batch as let go.**
  A batch on tap or cancelled may then have effects still due, so brew says `stopped; …` and exits 1.
- **A valid out doc counts whatever `claude`'s exit code**, which varies after a hang-up.
  Without one the session ends as it would had brew not stopped.
- **Only a lauter session is waited for.**
  A pilot's panel files orders and sends the batch back with no review after it, so an answer written before the person agreed would act.
- **The lost out doc is named.**
  When brew opens an interactive step again after its attempt was lost with its driver, a line names the out doc left in that attempt's folder, if there is one.
  Naming it records nothing: nothing says it was finished.
  A session that continues the lost one in its worktree keeps that out doc, as a retry after a stopped driver does ([ADR 0529](0529-an-attempt-lost-because-its-driver-stopped-counts-against-no-attempt-and-the-next-serve-starts-it-again.md)), so it is recorded as that session's unless the session writes it again.
- **Brew drops a line it cannot write**, to a closed terminal or a broken pipe.
- **The lines that open a session or a new window, the lauter prompts and the plugin's skills say to press Ctrl+D twice** to leave `claude`: with slash commands disabled, `/exit` is reported to answer `Unknown command`.
  The panel prompts of `pilot-batch`, `stocktake` and `security-stocktake` still say Ctrl+C twice.

## Consequences

- A lauter's plan may be recorded before the person was done with it: the batch is then Stuck as `plan_review`, and nothing is built until a person approves.
- The recorded end reaches GitHub later: brew closes without another tick, so the state branch, the status comment and the plan comment follow with the next brew or serve that drives the batch.
- A kill of foedrum that no signal handler sees (`SIGKILL`, a crash, a lost machine) still loses the session's end, and so does a session open past the 2 minutes.
  Its out doc stays in its folder, which the line above names.
- On Windows the 2 minutes do not hold when the console window is closed: Node raises `SIGHUP`, and Windows ends it about 10 seconds later, listener or not.
  A lauter session whose end brew has not recorded by then is lost in the same way.
- After a stop that reaches brew alone (`kill`), `claude` goes on in the terminal while brew waits.
- A brew whose output is a pipe that its reader closed goes on without printing.
- The runner does not tell one stop from another: a session still open when a pause's `stopAt` comes also counts a valid out doc whatever `claude`'s exit code.
- An existing Brewery needs to change nothing by hand, since no configuration, recipe field or event changes.
  A lauter prompt in a recipe of its own stays as it is, and the line brew prints as the session opens still says the keys.
