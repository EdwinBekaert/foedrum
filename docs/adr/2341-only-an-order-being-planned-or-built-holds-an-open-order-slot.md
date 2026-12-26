# 2341. Only an order being planned or built holds an open-order slot

Date: 2026-12-26 · Status: Accepted · Amends [0217](0217-a-recipe-s-concurrency-and-the-open-order-limit-hold-what-the-intake-starts.md) (what an open order is), [0230](0230-open-pull-requests-of-one-repository-are-merge-tree-checked-against-each-other.md) (the open-order limit does not bound how many pull requests are open), [0275](0275-a-finished-plan-waits-stuck-for-its-review-and-every-comment-links-the-doc-it-sums-up.md) (a `mash` batch that waits holds no place under the limit), [0464](0464-a-paused-order-holds-no-open-order-slot-and-a-continued-one-waits-for-the-next-free-one.md) (an order that waits for a person no longer keeps its slot), [1570](1570-foedrum-drop-records-that-a-sub-order-is-not-built-and-no-longer-keeps-its-order-open.md) (a sub-order that waits for a dropped one holds no slot) and [1758](1758-limits-hold-answers-and-continued-stuck-orders-held-pushes-retry-ci-step-named-counts-live.md) (a continued Stuck order takes a slot only once it has work to start)

## Context
The open-order limit counted every order with work left: a batch Ordered, Brewing, Conditioning or Stuck, or a sub-order without a batch. Orders that only waited, for a person or for an earlier order or part, filled it, so the Brewery stood idle while it could plan or build something else. With the default of 3, three plans that wait for approval stopped every new order.

## Decision
- **An order is open while it is planned or built:** a batch of it, its own or a sub-order's, is Ordered or Brewing. A Brewing batch whose started attempts all wait for an evaluation issue does not make it open. A batch Stuck, whatever the reason, Conditioning, On tap or cancelled does not, and neither does a sub-order without a batch. A paused batch with nothing running does not either, as [0464](0464-a-paused-order-holds-no-open-order-slot-and-a-continued-one-waits-for-the-next-free-one.md) says.
- **A waiting order that resumes goes on at once,** also at a full limit: an approval, an answer, a retry, or a part whose blocker merged. It counts again from then on, so the open orders may be above the limit, and no new order is taken until they are below it.
- **A part counts its order once.** When the walk starts a part of an order that did not count, that order counts for the rest of the pass.
- **A continued order still waits,** as [0464](0464-a-paused-order-holds-no-open-order-slot-and-a-continued-one-waits-for-the-next-free-one.md) and [1758](1758-limits-hold-answers-and-continued-stuck-orders-held-pushes-retry-ci-step-named-counts-live.md) say: it takes a slot only while the others leave one, before any new order, its ready parts and the retry of a Stuck one included. It asks for a slot while it has a batch to build or a part that could start by the plan's dependencies and the merges and releases recorded; while it only waits for a person or an earlier part it takes none and holds up no other continued order.
- **A wait for a slot is noted before the supervisor's tick,** since a holder that goes Stuck in that tick frees its slot, and the waiting attempt must get a new deadline before it starts.
- `concurrency`, a recipe's `concurrency` and the touches limit do not change.

## Consequences
- The count stays a function of the folded state: no new event, and a restart gives the same answer.
- More orders can be under way than before. There is no second limit on how many may wait; the board shows them.
- `foedrum status` can show more open orders than the limit.
- The open-order limit and each recipe's `concurrency` pace only what is planned or built, so they put no cap on how many pull requests are open at once, nor on the merge-trees that check them against each other.
- By hand in an existing Brewery: nothing. A Brewery that raised `openOrders` because of waiting orders may lower it again.

## Alternatives considered
- **A resumed order waits for a free slot:** a person's approval would do nothing visible.
- **A list of the Stuck reasons that wait for a person:** every Stuck batch waits for a person, a failure and a stop too, and a list would need care with each new reason.
