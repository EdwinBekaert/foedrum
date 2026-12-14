# 0429. A Brewing batch no step of which has started reads as Ready, and recipe and order check the Brewery's files first

Date: 2026-11-19 · Status: Accepted · Amends [0385](0385-a-person-reads-a-batch-as-one-of-four-states.md) (four states become five: a Brewing batch whose attempts have not started reads Ready) and [0037](0037-attempt-worktrees-in-the-engine-and-driver-locks.md) (`lockDriver` is no longer the only opener of `drivers/*.lock`: `driverRuns` looks at each lock through `takeFileLock` too) · Amended by [0526](0526-a-brewery-caps-how-many-check-steps-run-at-once.md) and [1210](1210-a-batch-s-time-is-the-time-it-brewed-and-the-lines-name-the-batch-the-issues-and-the-attempt.md)

## Context
With no `foedrum serve` or `foedrum brew` running, three commands told a person less than they did (#1174, frictions 3, 4 and 10 of 2026-11-19):
- `foedrum recipe` put a batch in Brewing with its first step scheduled, and every surface showed it as Running ([ADR 0355](0355-a-recipe-choice-and-a-brew-s-start-show-on-the-brewery-issue-at-once.md), ADR 0385 maps every Brewing batch to Running). Running means a brewer or a check works on it; none did.
- `foedrum retry` scheduled a fresh attempt and said nothing of needing serve or brew.
- `foedrum recipe` recorded its choice while the Brewery's setup was refused (an old `models.jsonc`), and said only that the label and the comment would go up later: the order existed in the store and nowhere on GitHub.

## Decision
- **A fifth state, Ready.** `batchState` returns `ready` for a Brewing batch with at least one unfinished attempt (not abandoned by Stuck) of which none has started. It reads from the batch's own record: the latest attempt of each step. A batch between steps, with no attempt under way, and a batch with one attempt started and another only scheduled, stay Running.
  - The words are `Ready: no step has started yet`, in `foedrum status`, its `--watch` board, the status comment (🍺 **Ready**: no step has started yet) and a sub-order's row of its order (`#3 in acme/web: ready, no pull request yet`).
  - The lane stays the engine's: a Ready batch keeps the lane `brewing` and its label `foedrum:brewing` ([ADR 0385](0385-a-person-reads-a-batch-as-one-of-four-states.md) keeps the lane's words in the labels and in `foedrum brew`, `replay` and `resume`).
- **Retry, skip, answer and recipe say when nothing runs the batch.** When no driver holds the Brewery's work root, their last line is `nothing runs it until foedrum serve or foedrum brew <n>`. `driverRuns` (`src/engine/driver-lock.ts`) answers it: it looks at each lock file of `drivers/` through `takeFileLock` without waiting, and lets a lock it took go at once, so the Cellar and an interactive session count alike and none is taken from its holder. This amends [ADR 0037](0037-attempt-worktrees-in-the-engine-and-driver-locks.md), which let only `lockDriver` open `drivers/*.lock`: a second opener is allowed when it goes through `takeFileLock`. The hint's check only decides a line of text, so a failure of it leaves the line out and does not fail the command.
- **Recipe and order check the Brewery's own files before they record anything.** `setupFileProblems` (`src/cli/serve-config.ts`) gives the problems of the files that serve's setup finds, all at once and one line each, without what doctor finds of the machine. A missing gh login is one of the latter, so an order can still be placed offline. Both commands refuse with `foedrum <command>: <problem>` lines; `retry`, `cancel` and the other commands read no Brewery file.

## Consequences
- A person reads Ready for a batch that waits for a driver, and Running only once an attempt started.
- `batchState` reads the attempts besides the lane; the engine's own decisions still read no state, only what renders the surfaces does.
- A refused setup no longer leaves an order that exists only in the store.
- **Brewery migration:** none; Foedrum has no release, and the change reads only what the fold and the work root have.
