# 1600f. An agent that picks its own session id gets it recorded after the start

Date: 2026-12-27 · Status: Accepted · Amends [0116](0116-the-driver-records-each-attempt-s-session-and-claude-s-report-goes-on-step-finished.md) (the driver chooses no id for such an agent, and an event after the start records it), [0117](0117-a-retry-resumes-the-session-of-the-attempt-before-it-in-that-attempt-s-worktree.md) (a session with no recorded id is one more reason to start fresh), [0126](0126-foedrum-resume-opens-a-finished-attempt-s-session-in-its-worktree.md) and [0127](0127-foedrum-resume-takes-a-running-batch-over-and-continues-its-step-s-session.md) (`foedrum resume` opens and takes over no session whose id is not recorded), [0381](0381-a-brewer-that-writes-code-runs-the-quick-checks-before-its-end-and-is-sent-back-once.md) (a brewer whose session id never came is not sent back), [0841d](0841d-a-hop-scout-s-session-runs-in-a-folder-of-its-own-outside-every-repository.md) (such a scout's folder is named from its batch and worktree) and [1600e](1600e-a-session-with-the-engineer-opens-through-the-agent-object.md) (the object may find the id of a session it opened)

## Context
[ADR 0116](0116-the-driver-records-each-attempt-s-session-and-claude-s-report-goes-on-step-finished.md) has the driver choose a session's id and record it on `step.started`, before claude can write anything under it. A program that picks its own id cannot take one: it says it in its output, or keeps it in records of its own. A retry, the fold and `foedrum resume` would then find no session to continue.

## Decision
An agent object with `sessionId` picks its own ids (`AgentProgram`, `src/brewers/agent.ts`). The `step.started` of its new session has the agent and the worktree and no `id`. The event `attempt.session` records the id once it is known, and the fold puts it on the attempt's session.

- A headless run's id is the one its reader gives as the session's. The runner records it as soon as it reads it.
- For a session opened with the engineer, the runner asks the object's `sessionId`, with the folder and the time it took before the program started, every 5 seconds while the session is open and once more after it closes, until it has an id that `takesSessionId` accepts.
- An id is checked by `takesSessionId` before it is recorded or passed to a command. A headless run that gives one it refuses is stopped and ends `blocked` on its environment. A session with the engineer goes on, and its out doc counts.
- The attempt keeps the first id. A second one changes nothing.
- An attempt that ended before its id came has no session to continue: a retry that would have resumed it starts fresh and records why.
- Such an attempt is not sent back after a failed check before its end: its first end stands.
- `foedrum resume` says it has no session id and opens nothing, also when no step is named and it is the latest finished attempt: no earlier attempt stands in for it.
  On a running batch it passes over a running step whose id has not come yet.

claude's sessions are as before: the driver chooses their id, and `step.started` records it before claude starts.

## Consequences
- `id` is optional in the session of `step.started`, and `schemas/event.json` says so.
- A driver that dies between an agent's choice of an id and its record loses that session: the retry starts fresh.
- A headless run that runs out of turns before it gave an id is not retried, as a claude run that does so before its init is not.
- A Hop scout's folder of such a session has a name that can be worked out from the batch and the worktree's path, where claude's is named from a random id.
- An existing Brewery changes nothing by hand: claude is the only agent a setup names.

## Alternatives considered
- **Record `step.started` once the id is known**: a run that died first would leave an attempt that never started, with a worktree nothing names.
- **Choose an id and keep a table from it to the agent's own**: a second record beside the event log, which every reader of a session would have to join.
