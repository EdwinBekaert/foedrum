# 1599c. A new session takes over the worktree of one that cannot go on, with a record of its run

Date: 2027-01-01 · Status: Accepted · Amends [0029](0029-attempt-worktrees-layout-claims-and-repair.md) (a lease also claims a worktree its attempt's session took over), [0066](0066-the-task-tree-continues-from-the-latest-succeeded-attempt.md) (the success of an attempt that took a worktree over moves the task tree to that worktree's branch), [0126](0126-foedrum-resume-opens-a-finished-attempt-s-session-in-its-worktree.md) (a session that took a worktree over opens in that one, and a resume is refused while another owner's lease claims the worktree, not only the attempt), [0117](0117-a-retry-resumes-the-session-of-the-attempt-before-it-in-that-attempt-s-worktree.md) (a session of another kind of agent is not resumed, and the fresh start is in its worktree), [1599b](1599b-a-step-runs-on-the-first-agent-of-its-backup-chain-that-can-serve.md) (the fresh session after a resume that found none on another agent stays in the worktree), [0175](0175-a-turn-overrun-is-retried-by-resuming-its-session-and-keeps-its-out-doc.md) (an overrun whose worktree is taken over does not fail for its lost session), [0248](0248-a-retry-is-told-why-the-attempt-before-it-failed.md) (the run record comes after a fresh retry's input) and [0505](0505-the-stop-text-cuts-by-code-points-names-the-failed-checks-and-fills-the-next-line-and-a-retry-after-a-resumed-answer-says-so.md) (a fresh attempt that takes over a worktree is not told it starts again)

## Context
A backup may be another kind of agent, which cannot read the first one's session, and a resume on another login may find no session (ADR 1599b).
The fresh attempt that followed got a worktree of its own, so the uncommitted work was lost and the new agent did not know what had been done.

## Decision

### When a worktree is taken over
- An attempt that would continue a session takes over its worktree, in a new session, when the agent that session started on is of another kind than the agent the attempt starts on.
  An agent `models.jsonc` no longer has is of no known kind, and its session is resumed as before.
- The retry of an attempt whose resume found no session, on another agent than one whose login the session may be under, takes that worktree over too, whatever `retryMode` says.
- A resume that finds no session on the same login starts fresh in a worktree of its own, as before.
- A Brewery order's checkouts hold no work, so a fresh attempt there gets new ones.
- A worktree that cannot be given back is not taken over: the attempt starts as any fresh one, with why.
  One that cannot be recreated because GitHub cannot be reached waits, as a resume does.

### What the attempt is
- `step.started` records the new session with `workingCopyOf`, the attempt of the step that made the worktree, no `worktree` of its own, and why in `fallback`.
- The step's commits are counted on that worktree's branch from that worktree's start, so what the earlier agent committed counts.
- The base is merged only as at a resume, for a routed fix.
- The runner removes the out doc left there before the new session starts.
- The prompt is a fresh one with a fixed section that says the worktree was taken over.
- An overrun taken over this way does not fail as not retryable: the work is there.
- A success moves the task tree to the branch of the worktree taken over.
- `foedrum resume` opens the new session in that worktree, recreated as the attempt that made it, with the settings and the lease of the session's own attempt.
- `foedrum resume` is refused while another owner's live lease claims the worktree it would open in, by whichever attempt that ran there, since two sessions would overwrite each other's work.

### The run record
- The reader of an agent's output may keep a record of the run: the files it changed and read, its commands with how each ended, and its last messages.
  claude's reader takes a file from a file tool's call that did not fail, on a path in the worktree, and messages from the main thread alone.
- The record keeps the latest 80 files changed, 80 files read, 40 commands and 5 messages, a path at most 200 bytes, a command 300 and a message 2,000.
  Every text is on one line and read for a secret before it is cut.
- `step.finished` keeps it as `runRecord` on a brewer attempt that did not succeed, and the state branch with it.
- A session that takes over is given the records of the step's earlier attempts in that worktree, joined under the same limits, as the last untrusted input of its prompt.
  Being in the event log, it survives a restart of serve.

## Consequences
- An existing Brewery need do nothing.
- The earlier agent's messages, commands and file names reach the login of the agent that takes over, and the event log, also where no backup is named.
- What a shell command changed is not among the files changed: the worktree itself holds it.
- An attempt lost with its driver has no record, nor has one stopped at its deadline or for a hung process, whose end is not recorded, an interactive one or one stopped while its result was read.
  A session that takes over after one of them has its work in the worktree, but nothing of its run.
- `claude` is the only kind, so today a worktree is taken over only after a session that could not be resumed.
- The out doc's `handover` ([ADR 0340](0340-a-brewer-s-handover-is-kept-as-a-proposal-and-reaches-no-later-prompt.md)) is another thing and still reaches no later prompt.

## Alternatives considered
- **A summary written by a model.** The agent that hit its limit cannot write one, and another model's summary costs a run and can be wrong.
- **The transcript.** Another kind of agent cannot read it, and it is not bounded.
- **A fresh worktree with the changes copied over.** The commits and the branch would move, and an uncommitted change can be missed.
