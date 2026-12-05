# 1210. A batch's time is the time it brewed, and the lines name the batch, the issues and the attempt

Date: 2026-12-05 · Status: Accepted · Supersedes [0326](0326-the-live-line-says-what-its-first-time-measures.md) (the batch's time is the time its attempts brewed, not the time since it was ordered) · Amends [0068](0068-the-intake-in-foedrum-serve-brewery-orders-and-routing-by-label.md) (a pass says the issues a reason holds on one line, not one line for each issue) and [0429](0429-a-brewing-batch-no-step-of-which-has-started-reads-as-ready-and-recipe-and-order-check-the-brewery-s-files-first.md) (a Ready batch names the attempt that waits)

## Context
On 2026-11-27 the board of `foedrum status --watch` showed `749m 6s` for a batch that had worked about 25 minutes. ADR 0326's time counts from the order, so it counts every night and every Stuck hour, never stops, and is written in minutes only. The line of `foedrum serve` did not say which batch was which (`ordered 690m 47s ago / mutants #1 / 0s ; ordered 663m 25s ago / ...`), and with three batches the third was cut off. At each start serve printed one `<repo>#<n> waits: ...` line for each held issue: ten lines that say one thing. A Ready batch said `no step has started yet` also when six steps had run and its next attempt waited for a free brewing place or for serve to start (Brewery #55 and #57, 2026-11-29 and 2026-11-30).

## Decision
- **The batch's time is the time it brewed**, in the live line of `foedrum serve` and of `foedrum brew` and in the board of `foedrum status --watch`: the time its attempts cover, each from its start to its end, and the running one to now. It ticks while an attempt runs and stands still between steps and while the batch is Stuck or cancelled. An attempt that never finished ends where it was abandoned: the fold records the time of the Stuck that abandoned it on the attempt (`abandonedAt`), so a reminder of that Stuck, which records it again, and a cancel after it move nothing; an attempt of a batch cancelled while it brewed ends at the cancel. Time that two attempts of a group share is counted once. It is written as `elapsed` writes it: `24m 54s`, and from an hour `1h 12m`. `brewedMs` in `src/engine/brewed-time.ts` computes it from the folded batch.
- **The live line leads each batch with its Brewery number**: `#34 brewed 24m 54s / mutants #2 / 7m 9s ; #35 brewed ...`, a claimed batch's by `saidAs`. `foedrum brew` says the number it was asked to brew until the batch is known. A batch with no attempt started says `brewed 0s`; a batch with no recorded order time is led the same way, since the line no longer counts from the order. The cut to the terminal's width still cuts from the end, so the numbers and times stay on the line (ADR 0346, ADR 0427).
- **The board ends a row with the brewed time**, `-` while no attempt of the batch has started. Its wall time in the total cell still counts from the order (ADR 0436).
- **One waits line for each reason** names the issues it holds: `10 issues wait: 3 orders are open, the Brewery's openOrders (foedrum#1173, foedrum#1174, ...)`, `1 issue waits: ...` for one. The intake still reports each held issue once (ADR 0217); serve collects them and says the lines of the reasons whose set or words changed at the end of each pass, and takes an issue out of its set once it is ordered or held for another reason. `formatIntakeNotice` still writes one issue's notice.
- **A Ready batch names the attempt that waits**: `ready  gauge #2 is scheduled, not started yet`, in `foedrum status`, the board and the status comment's head line (🍺 **Ready**: gauge #2 is scheduled, not started yet), several as `implement #1, review #1 are scheduled, not started yet`. It holds whether the attempt waits for a brewing place, for serve or for its start. A check that waits for a slot keeps its words (ADR 0526), and a sub-order's row of its order keeps `ready, no pull request yet`.

## Consequences
- A row and a line read the same time. A Stuck batch's time no longer grows, and a night's wait leaves it as it was.
- A batch brewed over several Stuck stops counts each abandoned attempt up to the Stuck that abandoned it.
- The lines are longer by the number: eight to ten columns for each batch. `ordered ... ago` and `brew started ... ago` are gone.
- The held issues of a closed issue stay in their set until serve restarts, since the intake says no more of an issue it has said once.
- **Migration:** none. The words are drawn, not recorded.

## Alternatives considered
- **The sum of every attempt's time:** rejected. Two attempts of a group side by side would count twice, and the line would read longer than the batch has brewed.
- **Counting from the order, less the Stuck time:** rejected. The night between two steps would still count.
- **Ending an abandoned attempt at the batch's `stoppedAt`:** rejected. A reminder sets it again and a cancel sets it later, so a Stuck batch's time would grow with each.
- **The intake saying one grouped notice itself:** rejected. Its tests and its once-per-issue memory stay as they are, and a line is serve's words.
