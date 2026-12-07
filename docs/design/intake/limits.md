# Limits

Besides the Brewery's `concurrency`, three limits hold what the intake starts: a recipe's `concurrency`, the Brewery's open-order limit ([ADR 0217](../../adr/0217-a-recipe-s-concurrency-and-the-open-order-limit-hold-what-the-intake-starts.md)) and the touches limit; an issue blocked on GitHub is held the same way.

```mermaid
flowchart LR
  Q["the queue,<br/>in rank order"] --> W{"free capacity left?"}
  W -->|"no"| E["the pass stops ordering"]
  W -->|"yes"| H{"a limit holds the entry?"}
  H -->|"yes: held, reported once"| N["the next entry"]
  H -->|"no"| O["order, or claim then order"]
  O --> N
  N --> W
```

- **Where they act:** in the pass's walk of its queue ([ranking](ranking.md)): an entry a limit holds is skipped, keeps its place, and the walk goes on, so a held order never leaves a slot empty that a later one could take (`startTally`, `src/engine/limits.ts`).
  A rank orders what the limits let start, and never overrides them.
- **A recipe's `concurrency`** (1 to 20, none by default) counts its batches Brewing, the Ordered ones the pass will route to it by their Brewery issue's one label as listed, and those the walk ordered before; the Brewery's `concurrency` caps it, since the walk never orders past the free capacity.
  A Brewery issue's or a sub-order's recipe is its one `recipe:<name>` label in the listing; a claimed issue's is known only once its Brewery issue is open ([routing](routing.md)), so the pass's routing also leaves a batch Ordered while its recipe brews its `concurrency`, and reports that once (`routeHold`); its routing deadline stands.
- **The open-order limit** (`openOrders`, 1 to 20, default 3) holds a new order, Brewery issue or target issue, while that many orders are open; a target issue it holds is not claimed, and a ready sub-order of an open order is never held by it.
- **An open order** is a Brewery issue's or a claimed target issue's (`orderOfBatch`) with work left: a batch of it, its own or a sub-order's, Ordered, Brewing, Conditioning or Stuck, or a sub-order of its latest breakdown without a batch while its latest batch is not cancelled (`openOrders`).
  So a stopped or a Stuck order counts, as does an order that waits for a person at a gate or a question; one with only batches On tap or cancelled does not, even with its pull request still open.
  A paused order does not count while nothing of it runs ([ADR 0464](../../adr/0464-a-paused-order-holds-no-open-order-slot-and-a-continued-one-waits-for-the-next-free-one.md)): its batches stay in their lanes and `foedrum status` lists them as paused, but the slot is free for a new issue; while an attempt of it, its own or a sub-order's, still runs, it keeps the slot until that attempt ends.
  An order that continued waits for a slot when the open orders are at the limit, and takes it before any new issue, in the order the orders continued (`continue --all`: the order their batches were ordered); the log says who waits, so a restart changes nothing.
  A sub-order left without a batch keeps its order open also when it waits for a closed pull request or its own issue was closed, until a person orders the blocker again, a new breakdown leaves it out, or the order is cancelled.
  A person's entry, a sub-order that touches only `.claude/`, is none that is left: no batch ever starts it, so it holds no slot (`hasSubOrdersLeft`, [ADR 1266](../../adr/1266-a-change-under-claude-is-a-person-s-never-a-brewer-s.md)).
- **Not held:** a batch that goes back to Brewing (a retry, an answer), a person's `recipe` for a Stuck batch, and `foedrum brew`; the limits pace what the intake starts by itself. A `continue` is held only while the open orders are at the limit: the driver starts no attempt of the order until it has a slot (`waitsForOpenSlot`), and `foedrum brew` refuses such an order with the line `foedrum status` gives, as it refuses a paused one.
- **No event:** what a limit holds is a function of the folded state, the listing and the config, as the ready set is.
- **Where it shows:** `serve` prints one line for each reason after a pass, `<n> issues wait: <why> (<repo>#<n>, ...)` (`1 issue waits:` for one), again only when the set or the reason changes ([ADR 1210](../../adr/1210-a-batch-s-time-is-the-time-it-brewed-and-the-lines-name-the-batch-the-issues-and-the-attempt.md)); `foedrum status` prints, above the board, one line per limit that holds, a recipe's from its batches Brewing (`recipe nip: 1 of 1 at once (12-1); its next orders wait`) and the open orders once the limit is reached, then one line for each continued order that waits for a slot, `#12 waits for a slot: 3 orders are open, the Brewery's openOrders; pausing another order frees one` (`limitLines`).
  It reads foedrum.jsonc and the recipes only while some order is open (`mayHold`), and says in one line when they do not load; `status --watch` does not show them yet.
- **The touches limit** ([ADR 0257](../../adr/0257-sub-orders-whose-touches-overlap-never-brew-side-by-side.md)): a sub-order whose plan `touches` overlap those of a sub-order with a batch Ordered or Brewing, or that the walk started, is held until that one's batch leaves Ordered and Brewing.
  An Ordered batch holds because its route can be held over passes, as a recipe's concurrency counts it.
  An overlap is a shared path or a path under a folder the other touches, in one repository, compared without case as a checkout on Windows or macOS reads them; a sub-order without `touches` is never held.
  `foedrum status` prints `sub-order #11 waits for sub-order #10 (10-1): their touches overlap` after the other limits' lines.
- **An issue blocked on GitHub** ([ADR 0433](../../adr/0433-the-intake-holds-an-issue-while-an-issue-it-is-blocked-by-on-github-is-open.md)): a target issue is not claimed, and a Brewery issue with a recipe label not ordered, while an issue it is "blocked by" on GitHub is open, in any repository; the pass takes it at the first pass after the last blocker closed, and a blocker closed as not planned counts as closed.
  It is a hold like the others: the issue keeps its place, holds no other issue, and `serve` says it with the issues held for the same reason, `1 issue waits: blocked by #3 (open) (<repo>#<n>)`, a blocker of another repository as `owner/name#3`.
  The listing's `issue_dependencies_summary.blocked_by` says whether an issue has open blockers (`TargetIssue.blockedBy`); only then the walk reads its links (`blockers`, `src/github/tracker.ts`), once it reaches the issue with a free slot and no limit holding it, and a read that fails holds the issue for that pass and is reported.
  The issue is not claimed, nothing is written on it and nothing is recorded in the store, so `foedrum status` shows no line for it.
  A sub-order (`foedrum:sub-order`) is left to the ledger, which holds it until its blockers merged ([ADR 0211](../../adr/0211-the-intake-starts-ready-sub-orders-at-their-order-s-rank-once-their-blockers-merged.md)): a sub-order waits for a merge, an issue for a close, since an issue's pull request closes it when it merges.

## The cap on check steps

The intake's limits pace what starts; `checkConcurrency` paces what runs ([ADR 0526](../../adr/0526-a-brewery-caps-how-many-check-steps-run-at-once.md)).
- **What it counts:** the check-step attempts started and not ended, across every batch, from the folded state (`runningChecks`, `src/engine/check-slots.ts`), so `serve`, each `foedrum brew` and `foedrum status` read one count; and a Brett step's attempt, whose mutants run the repository's tests (its brewer's output says so, `mutatesIn`, `src/cli/attempt-brewers.ts`, which the driver, `foedrum status` and the watch board all read, [ADR 1399](../../adr/1399-foedrum-status-counts-the-check-slots-as-the-driver-does-and-names-the-cap-serve-runs-with.md)).
  The check of a pull request's merged tree, which the intake runs outside any step, takes a slot too and waits for one in the same queue, by its deadline, the longest a run may take from when it began to wait (`pull_request.base_check_slot`, `mergedTreeRef`; [ADR 0539](../../adr/0539-the-check-of-an-open-pull-request-s-merged-tree-takes-a-check-slot.md)).
  Other brewer steps and actions are not counted and never wait for it.
- **Who waits:** a due check while the cap is full, or while the checks that wait before it take the free slots; they wait in the order of their deadlines, the ones they were scheduled with unless a take or a continue gave them a later one (`waitsForSlot`).
  A check waits only behind the checks of batches a driver holds with a live lease (`foedrum status` reads the leases, ADR 1399); so a batch no driver drives holds no slot back; a paused batch's check takes no place among them, and its row says nothing of a slot; nor does the check of an order that waits for an open-order slot (a continued order at the limit, ADR 0464), until it has its slot.
  The check of a merged tree waits behind the same checks, and holds the others back from when its record is written until its run ends and records its check or releases the slot, its pull request ends, its batch is cancelled, or the record's deadline passes, which is what ends the hold of a serve that stopped.
  The intake's own record of a conflict or a moved branch does not free it: the run stops at the next poll, since its pull request is no longer due, and releases the slot once it stopped, also when the conflict sent its batch to the fix step ([ADR 1448](../../adr/1448-only-the-merged-tree-run-frees-its-check-slot-and-a-run-whose-pull-request-is-no-longer-due-stops.md), [ADR 1468](../../adr/1468-a-slot-no-running-process-holds-is-freed-and-a-batch-sent-to-its-fix-step-keeps-its-slot-until-its-run-stopped.md)).
  A serve that restarts frees the slot a killed serve left on a pull request the intake found in conflict or moved, since no run holds it.
- **Its deadline:** while a check waits in that queue, the supervisor does not expire it; when its slot comes, its driver records a deadline from now (`check_slot`, `step.rescheduled`), once per attempt, from the recipe the attempt was scheduled under, and from then on its deadline holds as any other, so a start that keeps failing still runs out.
- **Two drivers:** each counts before it starts a check, so two that start one in the same instant can run one over the cap.
- **Where it shows:** `foedrum status` and the watch board say `green #3 waits for a check slot (2 of 2 running)`, and on the line of a batch On tap whose merged-tree check waits, `merged-tree check waits for a check slot (2 of 2 running)`; `foedrum doctor` names the setting and its value.
  `foedrum status` and the watch board count Brett's attempts and place a check behind the checks of leased batches only (ADR 1399).
  `serve` reads the cap at its start, as it reads the rest of foedrum.jsonc, and records it in the holder file of its lock (`drivers/cellar.holder.json`); while it runs, `foedrum status` counts under that cap, and when foedrum.jsonc names another, says `(2 of 2 running; checkConcurrency 4 takes effect at the next serve start)`, or `no checkConcurrency takes effect…` when foedrum.jsonc names none now.
