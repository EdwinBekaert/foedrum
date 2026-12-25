# 2256a. A stopped brew records its lauter session's end before it closes

Date: 2026-12-25 · Status: Accepted · Amends [0063](0063-foedrum-serve-its-configuration-and-wiring.md) (a stopped `foedrum brew` records the end of its lauter session before it closes)

## Context

A closed terminal hangs up foedrum and the `claude` of an open session alike.
`foedrum brew` left its loop at once, and closing its driver records no end ([ADR 0063](0063-foedrum-serve-its-configuration-and-wiring.md)).
So the plan a person had corrected in a lauter session was lost, though `claude` wrote it before it exited.
A later write to the closed terminal also fails as an `error` event on standard output, which ends node when nothing listens.

## Decision

- **A stopped brew waits for its open lauter session and records its end**, then closes.
  The lauter step is the one the batch's recipe marks `chosenBy: "lauter"`, whichever command opened its session.
- **It waits at most 2 minutes** after the stop.
  `claude` has been reported to take 65 to 71 s to exit on a hang-up with long `SessionEnd` hooks, and the attempt's lease of 5 minutes outlasts the wait.
- **It starts nothing after the stop**, the step the recorded end makes due included, also in a tick under way.
  A lauter run whose session has not opened opens none and is not recorded.
- **A valid out doc counts whatever `claude`'s exit code**, which varies after a hang-up.
  Without one the session ends as it would had brew not stopped.
- **Only a lauter session is waited for.**
  A pilot's panel files orders and sends the batch back with no review after it, so an answer written before the person agreed would act.
- **The lost out doc is named.**
  When brew opens an interactive step again after its attempt was lost with its driver, a line names the out doc left in that attempt's folder, if there is one.
  It is never recorded from there: nothing says it was finished.
- **Brew drops a line it cannot write**, to a closed terminal or a broken pipe.
- **Every surface says to press Ctrl+D twice** to leave `claude`: with slash commands disabled, `/exit` is reported to answer `Unknown command`.

## Consequences

- A lauter's plan may be recorded before the person was done with it: the batch is then Stuck as `plan_review`, and nothing is built until a person approves.
- A kill of foedrum that no signal handler sees (`SIGKILL`, a crash, a lost machine) still loses the session's end, and so does a session open past the 2 minutes.
  Its out doc stays in its folder, which the line above names.
- After a stop that reaches brew alone (`kill`), `claude` goes on in the terminal while brew waits.
- A brew whose output is a pipe that its reader closed goes on without printing.
