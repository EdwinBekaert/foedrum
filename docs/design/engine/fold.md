# The fold and the guard

Current state is a pure fold over events (`src/engine/fold.ts`): orders and sub-orders (one repository each) with their dependencies, batches with their lane, steps, attempts, rewinds, bottles, observed releases, the rights [the Barkeeper](../humans/commands.md#the-barkeeper) holds with the refusals recorded since one last changed, its latest [pick](../humans/commands.md#what-the-barkeeper-would-have-done) on each batch, what people decided that [stands against it](../humans/commands.md#what-stands), with the commit each repository's work had reached, and the idempotency ledger.
Each merge and each release gets a position, counted together in the order of the log (`State.merges`, `Release.seq`), so the ready set can tell a release after a merge from one before it ([ADR 0216](../../adr/0216-a-release-blocker-is-done-once-its-repository-is-released-after-its-merge.md)).
A ledger entry of a [discussion](../humans/barkeeper.md#a-discussion-about-one-ticket)'s rewrite, and one of `foedrum ticket rewrite` or `ticket size` ([tickets and milestones](../humans/commands.md#tickets-and-milestones)), also puts the changes of the title and body it made in `State.rewrites`, by ticket, an issue of the Brewery both by its number and with the Brewery's name, since an alias may name the Brewery too, and on each batch of that ticket as `Batch.approvedEdits`, a later batch included, which the order check reads ([target-repository issues](../intake/target-issues.md), [ADR 1211f](../../adr/1211f-foedrum-discuss-opens-a-conversation-about-one-ticket.md)).
An issue is in at most one of `orders` and `subOrders`, and every batch is listed on exactly one of them.
Breakdowns have one level ([work breakdown](../intake/work-breakdown.md)): only an order is decomposed.
Several sub-orders of one order may target the same repository; the fold orders nothing among them beyond the recorded dependencies.
A new breakdown replaces the order's sub-order list and dependencies; the sub-orders it leaves out are marked `cancelled`, never deleted, and keep their batches, and a later breakdown that lists one again un-cancels it.
One listed again with no plan entry keeps the plan it was filed from, as the earlier sub-orders a pilot panel's breakdown lists do ([ADR 1982](../../adr/1982-a-pilot-s-panel-decides-with-a-person-what-follows-each-finding.md)).

A `fold()` call copies each map of the state once, on its first write, and records into the copy in place, so its cost does not grow with the square of the store; it never changes the state it was given, and a state it returned is never changed by a later call.

The fold records what the events say and leaves the batch lifecycle to the state machine; it only requires attempts to go from scheduled to started to finished.
It throws an `InvalidLogError`, naming the index and type of the event and the reason, when an event:

- refers to a batch, step or attempt the log never created (an applied effect refers to the batch or attempt its key names), repeats one, or takes an attempt out of that order;
- opens a bottle or applies an effect twice (invariant I4);
- decomposes a sub-order, lists an order as a sub-order, or moves a sub-order to another order.

Such a log is corrupt.
The command layer refuses these events before they are appended; the fold's check is the last line of defence.
Crash recovery is replay.

The fold also keeps each batch's stops, `Batch.stops`: its reason, its fingerprint, which the fold works out from the stored reason as it reads each `batch.stuck` and no event stores, and its order, counted from 1 as the fold meets them, a reminder of a stop being no stop of its own ([ADR 1308a](../../adr/1308a-a-stop-s-fingerprint-is-its-structure-worked-out-on-read-and-the-fold-keeps-each-batch-s-stops.md)).
A stop also keeps its `resolution`, the command that moved the batch on from it with who chose it and from where, and for a retry and a rewind whether it worked, which is absent until an attempt of the step it went back to succeeds or the batch stops at that step again for the step's own result, not as a person's stop, an edited order or a wait for a session ([ADR 1308b](../../adr/1308b-the-fold-attaches-to-each-stop-the-command-that-resolved-it-and-stop-history-counts-stops-by-fingerprint.md)).
`stopHistory(state)` reads every batch's stops and counts them by fingerprint; `foedrum stuck` reads it for the number of kinds of past stops, and `foedrum stuck --history` for its counts block ([ADR 1308d](../../adr/1308d-foedrum-stuck-ends-with-the-counts-of-stops-by-fingerprint.md), [ADR 2197](../../adr/2197-foedrum-stuck-counts-the-kinds-of-past-stops-and-history-lists-them.md)).
`State.resolved` lists the stops that were resolved, each by its batch and order and the recipe the batch brewed then, in the order the log holds their resolutions, and is absent before the first.
`remediesFor(state, batch)` reads them for the fingerprint of the batch's latest stop, of the batches that brewed the batch's recipe, and counts per command and rewind step how many resolutions worked or failed and how many worked, in that order: what a Stuck batch recommends from ([ADR 1308c](../../adr/1308c-a-stuck-batch-recommends-the-command-that-resolved-its-stop-most-often-before.md)).

The guard before append (`src/engine/admit.ts`) checks each event against the folded state: its schema, the lanes it may come from ([the batch lifecycle](../engine/lifecycle.md)), and then the fold itself.
The fold marks the unfinished attempts of a batch abandoned when it gets Stuck, and the guard refuses a late start or finish of one, except the cancelled end of an attempt the stop that holds the batch abandoned, which the Stuck lane names and the fold records with `stopped` ([ADR 0302](../../adr/0302-a-stopped-attempt-s-end-is-recorded-and-its-retry-resumes-its-session-and-spends-no-attempt.md)).
It also refuses two things the fold records as they come ([ADR 0025](../../adr/0025-batch-lifecycle-stuck-reminders-and-rewind.md)): a breakdown that moves a sub-order with batches to another repository, and a bottle that lists a sub-order that does not exist, targets another repository or has no batch on tap ([ADR 0013](../../adr/0013-single-repo-sub-orders-bottles-and-releases.md)).
And it refuses a `release.observed` of a repository (in lower case) and version the fold already holds, so two writers record a release once ([ADR 0223](../../adr/0223-the-intake-records-a-release-that-holds-a-waiting-release-blocker-s-merge.md)).
It refuses a `system.mapped` of a repository (in lower case) at the commit its latest entry was read at, so two writers record a map once ([ADR 0317](../../adr/0317-the-planners-read-a-system-map-computed-from-each-repository-s-manifests-with-no-model.md)).
