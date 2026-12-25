# What a person reads a batch as

A person reads one of five states for a batch, the same on every surface that shows one ([ADR 0385](../../adr/0385-a-person-reads-a-batch-as-one-of-four-states.md), [ADR 0429](../../adr/0429-a-brewing-batch-no-step-of-which-has-started-reads-as-ready-and-recipe-and-order-check-the-brewery-s-files-first.md)).
One function works it out from the batch's lane and attempts, `batchState` in `src/engine/batch-state.ts`; the lanes stay the engine's, and the labels stay the lanes' ([on GitHub](github.md)): a Ready batch keeps `foedrum:brewing`, and only a batch on tap with [no pull request ready to merge](#a-pull-request-that-is-not-ready-to-merge) has none for its lane.

| State | When | The few words after it |
|---|---|---|
| **Ready** | it is Brewing, and none of its unfinished attempts has started: nothing runs it yet, for example after `foedrum recipe` or `foedrum retry` with no `foedrum serve` or `foedrum brew <n>` running | the attempt that waits, `gauge #2 is scheduled, not started yet` ([ADR 1210](../../adr/1210-a-batch-s-time-is-the-time-it-brewed-and-the-lines-name-the-batch-the-issues-and-the-attempt.md)), or, in `foedrum status` and the watch board under the Brewery's cap on check steps, `green #3 waits for a check slot (2 of 2 running)` ([the cap on check steps](../intake/limits.md#the-cap-on-check-steps)) |
| **Running** | a brewer or a check works on it, it is Brewing between steps, or it is on tap with an approved plan whose sub-orders brew or are not opened yet | the steps under way, or `the sub-orders brew (#2, #3)` |
| **Waiting for you** | it waits for a person | what for: `approve the plan`, `give your go` (a human gate, [ADR 0383](../../adr/0383-rack-archives-finished-batches-and-deletes-old-archive-folders-and-temporary-files.md)), `answer a question`, `open its session`, `stopped by <who> (retry or cancel)`, `look at a failure`, `merge a pull request`, or what [a pull request that is not ready](#a-pull-request-that-is-not-ready-to-merge) waits for (and, under the Brewery's cap on check steps, `merged-tree check waits for a check slot (2 of 2 running)` after it, [ADR 0539](../../adr/0539-the-check-of-an-open-pull-request-s-merged-tree-takes-a-check-slot.md)), or `see to what keeps the order open` |
| **Queued** | ordered and not routed yet, or conditioning on a merge, a release or another batch | what it waits for |
| **Done** | its pull requests all ended, every sub-order of its order merged or was dropped by a person, it was cancelled, or it ended on tap with no pull request, no approved plan and no sub-orders (a human gate's go approves no plan) | how: `merged`, `closed without merging`, `every sub-order merged`, `every sub-order merged or dropped (#<n>, …)`, `cancelled[ by <name>]`, `closed the report with the verdict <verdict>[ by <name>]` (` by <name>` only for a command typed with `--as <name>`), `no pull request` |

A Stuck batch waits for you: a plan's review for its approval, a human gate for your go (`foedrum approve` or `foedrum cancel`), a question, a changed order, a proof whose source issue changed ([ADR 1192f](../../adr/1192f-a-proof-whose-source-issue-changed-asks-the-engineer-to-continue-or-skip.md)), a refused push ([ADR 0418](../../adr/0418-a-refused-push-waits-as-push-refused-with-each-finding-s-line-and-takes-stop.md)), a claimed issue's text that the secret scan or the sanitizer stopped at ([ADR 1727](../../adr/1727-a-claimed-issue-s-text-is-scanned-for-secrets-before-any-brewer-reads-it.md), [ADR 1729](../../adr/1729-the-sanitizer-cleans-a-claimed-issue-s-text-of-what-is-aimed-at-an-ai-agent-and-foedrum-edits-it.md)) or a guest brief ([ADR 1208c](../../adr/1208c-a-guest-tasting-ends-at-its-brief-and-a-person-says-whether-it-is-posted-on-the-pull-request.md)) for an answer, an interactive step for its session, a stop for a retry or a cancel, and every other reason for a look at the failure, whose reason follows.
An on-tap batch with pull requests of its own waits for you while any of them has no recorded end, and is done once all have one.
A pause changes no state: the surface shows the state underneath and who paused it ([pause](pause.md)).

## A pull request that is not ready to merge

No surface says to merge a pull request that is not ready: `foedrum status`, the status comment, the lane label and the notify message share one rule for what each open pull request on tap waits for, read from the log alone ([ADR 2263](../../adr/2263-no-surface-says-to-merge-a-pull-request-that-is-not-ready.md)).
A person is to merge the pull request the batch's ledger opened once its merge brief is current ([GitHub](github.md)), unless they hold it as a draft.
They are to merge it with no brief when no base check or round found someone else's push, the checks read last, if any, passed, the log leaves it no draft, and either someone else pushed its head and Foedrum still follows it, or no one else did and its latest push pushed nothing, so Foedrum follows it no more.
A pull request the ledger did not open is one to merge whatever its draft state and checks.
Any other waits for the first of these that holds, and these words take the place of `merge a pull request`:

| It waits while | The words |
|---|---|
| someone else pushed to it, as a base check or a round found, or someone else pushed its head and its latest push pushed nothing | `look at a pull request someone else pushed to` |
| no brief can come for it (someone else pushed its head, or its latest push pushed nothing) and the checks read last have not passed | `no merge yet, a pull request waits for green checks` |
| no brief can come for it and the log leaves it a draft | `mark a draft pull request ready` |
| a recorded review of it has to start a fix round | `no merge yet, a pull request waits for the fix round of its review` |
| the checks on the head the batch pushed run, failed or are not read, or its merged tree has a conflict or a failed check | `no merge yet, a pull request waits for green checks` |
| no current merge brief is posted yet | `no merge yet, a pull request waits for its merge brief` |
| its merge brief is current and a person's hold of it is recorded | `mark a draft pull request ready` |

The batch stays Waiting for you, and its words change only while none of its open pull requests is ready, to what the first one waits for.
It then has no lane label, and the notify message tells of no pull request of it.
A draft state is read from the log: the pull request opens as a draft, unless the open recorded that its repository cannot have drafts, and its draft marks change that ([GitHub](github.md), [ADR 2277d](../../adr/2277d-the-ledger-records-a-pull-request-that-opened-draftless.md)).
A pull request Foedrum marked ready that a person makes a draft while its brief stays current is seen as one once an intake pass of `foedrum serve` records their hold, which ends once a pass finds it ready again while Foedrum still follows it ([ADR 2277c](../../adr/2277c-the-intake-records-a-person-s-draft-of-a-pull-request-whose-brief-is-current.md)).

**Code, merge wait:** `mergeWaits`, `unreadyOnTap` and `unreadyWords` in `src/engine/merge-wait.ts`

## Where it shows

- **The status comment**: its first line, the state in bold after its mark (🍺 Ready or Running, 🔔 Waiting for you, 📥 or ⏳ Queued, 🍻 Done, 🚫 Done when cancelled), then its few words; a done split order's one line is `🍻 **Done**: every sub-order merged`.
  A sub-order with no pull request yet shows its own batch's state in its row.
- **The plan comment**: its Gate, `Waiting for you: approve the plan with foedrum approve <n>.`, while the plan waits for its review; an approved plan's Gate names who approved it.
- **`foedrum status`**: the batch's id and order, then the state column and the few words, for example `1-1  #1  waiting for you  approve the plan` and, with `--all`, which also lists the finished batches, `3-1  #3  done  merged: <url>`.
  Its `--watch` board leads with the Brewery issue's number, then the state, the few words, what its attempts took and its brewed time, the time its attempts covered, `-` before one has started ([ADR 1210](../../adr/1210-a-batch-s-time-is-the-time-it-brewed-and-the-lines-name-the-batch-the-issues-and-the-attempt.md)), `#1  waiting for you  approve the plan  1m 23s`, and puts the rest, such as a Stuck batch's one line (below), on a line under the row ([ADR 0475](../../adr/0475-the-watch-board-leads-with-the-brewery-issue-s-number-and-puts-a-batch-s-message-on-a-line-under-its-row.md)), after a line that names the issue the batch builds, `  foedrum #1315`, or for a sub-order its parent order and the issue that order claims, `  sub-order of #105 | foedrum #1385`, and a line of its pull requests in the order they opened, `  PR foedrum #1438`, or `  PR #1340` in the batch's own repository ([ADR 0520](../../adr/0520-the-watch-board-names-a-batch-s-issue-and-pull-requests-on-a-line-under-its-row.md), [ADR 0553](../../adr/0553-the-watch-board-names-a-sub-order-s-parent-and-puts-pull-requests-on-a-line-of-their-own.md)).
  A running batch's row leaves its few words empty, `#118  running      30 attempts / 22h 7m wall  22h 7m`, since the line of each attempt that runs says them with how long it has run, `  mutants #6 / 13m 18s`; when the board is too tall for those lines, the row keeps its few words ([ADR 0558](../../adr/0558-the-watch-board-leaves-a-running-batch-s-few-words-to-its-attempt-lines.md)).
  A repository of the Brewery's owner goes by its alias, a space, then the number; one of another owner in full, `  acme/app #7`.
  Both start with a line when no serve runs, `serve is not running (last seen 2026-12-03 15:28 UTC)`, one when a serve with no cap runs and foedrum.jsonc names one now, `serve runs with no checkConcurrency; checkConcurrency 2 takes effect at serve's next tick`, and one when the checkout is behind origin/main, `this checkout is 41 commits behind origin/main: pull and restart serve to run them`; on the board they count in the terminal's height ([ADR 1376](../../adr/1376-serve-and-status-say-that-no-serve-runs-and-that-the-checkout-is-behind-origin-main-and-refuse-neither.md)).
  `foedrum status` alone, not the board, also says the count a serve follows, `serve runs with concurrency 3` ([ADR 1758](../../adr/1758-limits-hold-answers-and-continued-stuck-orders-held-pushes-retry-ci-step-named-counts-live.md)).
- **`foedrum stuck`**: each Stuck batch's line starts with `waiting for you:` and what for; its count line keeps the command's word. Under it, in this order: what happened, what you decide, each option with its command and what it does, and what Foedrum recommends, or that it cannot tell which option is right, with what to read ([ADR 0494](../../adr/0494-a-stuck-batch-recommends-from-a-fixed-list-of-rules-over-the-facts-foedrum-recorded.md), [ADR 0467](../../adr/0467-a-stuck-batch-says-what-happened-what-you-decide-and-each-option-in-foedrum-stuck-and-the-status-comment.md)); the status comment says the same after its first block.
- **A Stuck batch on `foedrum status`, the watch board and serve's lasting line**: one line, what happened cut at 120 characters, then `(foedrum stuck)`, with no reminder: `#57  waiting for you  look at a failure: stopped at gauge: nothing to change: the behaviour is already built (foedrum stuck)`.
  Serve's line and the board's line under the row start the sentence with `new kind: ` when no earlier stop in the store, of any batch or of the same batch with a lower order, has this stop's fingerprint ([ADR 1308e](../../adr/1308e-a-stop-of-a-kind-never-seen-is-marked-new-kind-on-serve-s-line-and-the-watch-board.md)); the `foedrum status` row does not carry it.

`foedrum brew`, `replay` and `resume` still name the lane, and a split order's `Next:` line says each pull request comes to you to merge.

`foedrum recipe`, `retry`, `skip` and `answer` end with `nothing runs it until foedrum serve or foedrum brew <n>` when no driver runs the batch: serve's lock is not held, and no driver whose lock is held has the batch's lease (`driverRuns`, `src/engine/driver-lock.ts`).
A `foedrum brew` of another batch runs nothing of it.
`foedrum recipe` and `foedrum order` refuse, before they record anything, with each problem of the Brewery's own files that serve's setup finds, but for gh's login (`setupFileProblems`, `src/cli/serve-config.ts`), so an order can still be placed offline.

**Code, batch state:** `batchState` and `waitingWords` in `src/engine/batch-state.ts`, shown by the status comment (`laneText`, `src/engine/status-comment.ts`), the plan comment's Gate, `foedrum status` (`describeState`, `src/cli/status.ts`) and `foedrum stuck` ([ADR 0385](../../adr/0385-a-person-reads-a-batch-as-one-of-four-states.md))
