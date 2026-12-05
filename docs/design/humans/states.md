# What a person reads a batch as

A person reads one of five states for a batch, the same on every surface that shows one ([ADR 0385](../../adr/0385-a-person-reads-a-batch-as-one-of-four-states.md), [ADR 0429](../../adr/0429-a-brewing-batch-no-step-of-which-has-started-reads-as-ready-and-recipe-and-order-check-the-brewery-s-files-first.md)).
One function works it out from the batch's lane and attempts, `batchState` in `src/engine/batch-state.ts`; the lanes stay the engine's, and the labels stay the lanes' ([on GitHub](github.md)): a Ready batch keeps `foedrum:brewing`.

| State | When | The few words after it |
|---|---|---|
| **Ready** | it is Brewing, and none of its unfinished attempts has started: nothing runs it yet, for example after `foedrum recipe` or `foedrum retry` with no `foedrum serve` or `foedrum brew <n>` running | `no step has started yet`, or, in `foedrum status` and the watch board under the Brewery's cap on check steps, `green #3 waits for a check slot (2 of 2 running)` ([the cap on check steps](../intake/limits.md#the-cap-on-check-steps)) |
| **Running** | a brewer or a check works on it, it is Brewing between steps, or it is on tap with an approved plan whose sub-orders brew or are not opened yet | the steps under way, or `the sub-orders brew (#2, #3)` |
| **Waiting for you** | it waits for a person | what for: `approve the plan`, `give your go` (a human gate, [ADR 0383](../../adr/0383-rack-archives-finished-batches-and-deletes-old-archive-folders-and-temporary-files.md)), `answer a question`, `open its session`, `stopped by <who> (retry or cancel)`, `look at a failure`, `merge a pull request` (and, under the Brewery's cap on check steps, `merged-tree check waits for a check slot (2 of 2 running)` after it, [ADR 0539](../../adr/0539-the-check-of-an-open-pull-request-s-merged-tree-takes-a-check-slot.md)), or `see to what keeps the order open` |
| **Queued** | ordered and not routed yet, or conditioning on a merge, a release or another batch | what it waits for |
| **Done** | its pull requests all ended, every sub-order of its order merged, it was cancelled, or it ended on tap with no pull request, no approved plan and no sub-orders (a human gate's go approves no plan) | how: `merged`, `closed without merging`, `every sub-order merged`, `cancelled by <who>`, `no pull request` |

A Stuck batch waits for you: a plan's review for its approval, a human gate for your go (`foedrum approve` or `foedrum cancel`), a question, a changed order or a refused push for an answer ([ADR 0418](../../adr/0418-a-refused-push-waits-as-push-refused-with-each-finding-s-line-and-takes-stop.md)), an interactive step for its session, a stop for a retry or a cancel, and every other reason for a look at the failure, whose reason follows.
An on-tap batch with pull requests of its own waits for you while any of them has no recorded end, and is done once all have one.
A pause changes no state: the surface shows the state underneath and who paused it ([pause](pause.md)).

## Where it shows

- **The status comment**: its first line, the state in bold after its mark (🍺 Ready or Running, 🔔 Waiting for you, 📥 or ⏳ Queued, 🍻 Done, 🚫 Done when cancelled), then its few words; a done split order's one line is `🍻 **Done**: every sub-order merged`.
  A sub-order with no pull request yet shows its own batch's state in its row.
- **The plan comment**: its Gate, `Waiting for you: approve the plan with foedrum approve <n>.`, while the plan waits for its review; an approved plan's Gate names who approved it.
- **`foedrum status`**: the batch's id and order, then the state column and the few words, for example `1-1  #1  waiting for you  approve the plan` and `3-1  #3  done  merged: <url>`.
  Its `--watch` board leads with the Brewery issue's number, then the state, the few words, what its attempts took and its age, `#1  waiting for you  approve the plan  1m 23s`, and puts the rest, such as a Stuck batch's one line (below), on a line under the row ([ADR 0475](../../adr/0475-the-watch-board-leads-with-the-brewery-issue-s-number-and-puts-a-batch-s-message-on-a-line-under-its-row.md)), after a line that names the issue the batch builds, `  foedrum #1315`, or for a sub-order its parent order and the issue that order claims, `  sub-order of #105 | foedrum #1385`, and a line of its pull requests in the order they opened, `  PR foedrum #1438`, or `  PR #1340` in the batch's own repository ([ADR 0520](../../adr/0520-the-watch-board-names-a-batch-s-issue-and-pull-requests-on-a-line-under-its-row.md), [ADR 0553](../../adr/0553-the-watch-board-names-a-sub-order-s-parent-and-puts-pull-requests-on-a-line-of-their-own.md)).
  A repository of the Brewery's owner goes by its alias, a space, then the number; one of another owner in full, `  acme/app #7`.
- **`foedrum stuck`**: each Stuck batch's line starts with `waiting for you:` and what for; its count line keeps the command's word. Under it, in this order: what happened, what you decide, each option with its command and what it does, and what Foedrum recommends, or that it cannot tell which option is right, with what to read ([ADR 0494](../../adr/0494-a-stuck-batch-recommends-from-a-fixed-list-of-rules-over-the-facts-foedrum-recorded.md), [ADR 0467](../../adr/0467-a-stuck-batch-says-what-happened-what-you-decide-and-each-option-in-foedrum-stuck-and-the-status-comment.md)); the status comment says the same after its first block.
- **A Stuck batch on `foedrum status`, the watch board and serve's lasting line**: one line, what happened cut at 120 characters, then `(foedrum stuck)`, with no reminder: `#57  waiting for you  look at a failure: blocked at gauge (divergence): the Gauger says the behaviour is already built (foedrum stuck)`.

`foedrum brew`, `replay` and `resume` still name the lane, and every `Next:` line is as it was, but for a split order's, which says each pull request comes to you to merge.

`foedrum recipe`, `retry`, `skip` and `answer` end with `nothing runs it until foedrum serve or foedrum brew <n>` when no driver holds the Brewery's work root (`driverRuns`, `src/engine/driver-lock.ts`).
`foedrum recipe` and `foedrum order` refuse, before they record anything, with each problem of the Brewery's own files that serve's setup finds, but for gh's login (`setupFileProblems`, `src/cli/serve-config.ts`), so an order can still be placed offline.

**Code, batch state:** `batchState` and `waitingWords` in `src/engine/batch-state.ts`, shown by the status comment (`laneText`, `src/engine/status-comment.ts`), the plan comment's Gate, `foedrum status` (`describeState`, `src/cli/status.ts`) and `foedrum stuck` ([ADR 0385](../../adr/0385-a-person-reads-a-batch-as-one-of-four-states.md))
