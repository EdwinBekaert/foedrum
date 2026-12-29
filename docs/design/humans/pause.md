# Pause, continue, wind-down and stop

An engineer halts work with `foedrum pause` and goes on with `foedrum continue`, for one order or for the whole Brewery ([ADR 0202](../../adr/0202-pause-and-continue-hold-an-order-or-the-whole-brewery-at-its-next-convenient-point.md)), lets what brews finish while nothing new starts with `foedrum wind-down` ([wind-down](#wind-down)), or ends an order's work at once with `foedrum stop` ([stop](#stop)).

```mermaid
flowchart LR
  P["pause #12 or --all"] --> N["no new attempt starts"]
  P --> R["a running attempt ends<br/>at its next convenient point"]
  R --> W["what it schedules waits,<br/>without its deadline"]
  B["--by passed"] --> K["what still runs is stopped,<br/>counting against no retry"]
  W -->|"continue"| G["a new deadline for each waiting attempt,<br/>brewing again"]
  K --> W
```

- `pause [<order> | --all] [--by <time>] [--why <reason>]` and `continue [<order> | --all]` are recorded commands: `order.paused` and `order.continued` carry who issued them and from where, and the pause its reason; with no `order`, they are `--all`.
- An order is written as `order` takes an issue (`<alias>#<n>` until its Brewery issue is open, then its number, [ADR 0329](../../adr/0329-one-number-per-piece-of-work.md)); its pause holds every batch of that issue, a sub-order's batch with its order's; `--all` holds every batch, those ordered later too, and the intake.
- A pause of an order with no batch that has not ended is refused, and a pause of a sub-order is refused with the order to pause instead; a second pause of the same scope replaces the first, and under `--all` an order's own `--by` still stops it when it comes first; `continue <order>` is refused while `--all` holds, and `continue --all` lifts every pause.
- No driver starts a scheduled attempt of a paused batch, so `serve` starts nothing paused, also after a restart; `brew` of a paused order is refused with a line that says to continue it, and a `brew` underway ends with that line once a pause that came holds its batch and nothing of it runs.
- A running attempt ends as it would: its out doc, a question, a pull request opened, a review delivered; a parallel group's children each end at their own point, and the group waits for the ones that had not started.
- A pause holds no [small fix](commands.md#a-small-fix), which is no step: one of a paused batch on tap still starts, and its approved commit is still pushed ([ADR 2373](../../adr/2373-a-small-fix-of-a-pull-request-is-pushed-after-its-commit-is-approved.md)).
- The supervisor expires no scheduled attempt of a paused batch that has not started, an exception to I5 and one of the exceptions to "every wait has a deadline" ([invariants](../engine/invariants.md)), since the person chose the wait ([invariants](../engine/invariants.md) lists the others); `continue` gives each such attempt of the batches it lifts a new deadline from its step (`step.rescheduled`). Running attempts keep their deadlines, stall limits and reminders, and effects go on.
- `--by` takes a local time (`17:30`, today in the machine's time zone, tomorrow once past) or a duration (`20m`); the event records the UTC instant and the machine's zone. At that instant the driver stops what still runs of the paused batches; the end is recorded with `paused`, counts against none of the step's retries, and the step is scheduled again as a retry, waiting for `continue`; the driver's flag decides, so an end that comes after the pause was lifted or replaced is the pause's too.
- Under `--all` the intake orders and claims nothing, and the engine's `order` is refused; it still records pull request ends and the checks on their heads ([open pull requests](../intake/open-pull-requests.md)), checks bases and open heads against each other, records releases ([ADR 0223](../../adr/0223-the-intake-records-a-release-that-holds-a-waiting-release-blocker-s-merge.md)) and routes Ordered batches. A person's `foedrum order` is not held.
  [The Barkeeper](commands.md#the-barkeeper)'s `recipe <issue> nip`, which orders an issue with no batch, is refused while a person's pause of all or of the issue stands, not by its own ([what stands](commands.md#what-stands)).
- The status comment says **Paused** with who (the GitHub login gh uses, [ADR 0509](../../adr/0509-every-line-that-names-who-did-something-names-the-github-login-never-the-terminal-user-name.md)), from where, why and the `--by` instant in UTC with the time in its zone; `foedrum status` adds `paused by …` to the batch's line (on tap too, while its pull request is open, since the pause holds its fix rounds; while its pull request would start one, the line also says `fix round waits: paused` with the `continue` that lifts it), and `foedrum replay` lists the pause and continue events that held it and the pause in its state.
  For a pause of [the Barkeeper](commands.md#the-barkeeper), the comment names who as [On GitHub](github.md) says, and `paused` on the line of `foedrum status` is followed by the reason after `why:`, the `--by` instant, and last [who it was](commands.md#foedrum-once) ([ADR 2226c](../../adr/2226c-foedrum-once-runs-what-the-engineer-asks-and-every-text-says-who-typed-it.md)).
- A paused order holds no slot of the open-order limit once nothing of it runs ([ADR 0464](../../adr/0464-a-paused-order-holds-no-open-order-slot-and-a-continued-one-waits-for-the-next-free-one.md)): its batches stay in their lanes and `foedrum status` lists them as paused, with who and why, but they leave the `open orders: n of m` count, and the intake serves a new issue in the slot. An order whose attempt still runs when it is paused keeps its slot until that attempt ends; a sub-order counts with its order. An order that only waits holds no slot, paused or not ([limits](../intake/limits.md), [ADR 2341](../../adr/2341-only-an-order-being-planned-or-built-holds-an-open-order-slot.md)).
- A continued order whose slot is taken waits for the next free one: `continue` is accepted and recorded, no attempt of the order starts, and it takes the slot before any new issue the intake would claim or order. Its line and `foedrum status` say `#n waits for a slot` and that pausing another order frees one; the orders that wait take slots in the order they continued, and `continue --all` makes the orders it continues wait in the order their batches were ordered. Who waits is read from the log, so a restart changes nothing, and the order's scheduled attempt has no deadline meanwhile, as a paused batch's has none; the driver gives it a new one when it starts. A wind-down does not wait for such an order: it does not brew until it has its slot. A continued order asks for a slot only while it has a batch to build or a part that could start ([limits](../intake/limits.md)): one that only waits for a person or an earlier part takes none, waits for none and holds up no other continued order.
- Only a person continues, until the Innkeeper's planning job (#227); `stop` kills at once.

## Wind-down

`foedrum wind-down` ends a day of brewing without losing the work of the running batches: nothing new starts, what brews goes on, and serve stops itself ([ADR 0472](../../adr/0472-foedrum-wind-down-holds-what-is-new-lets-what-brews-go-on-and-has-serve-stop-itself.md)).

```mermaid
flowchart LR
  W["wind-down"] --> H["the intake claims, orders and routes nothing,<br/>no fix round starts"]
  W --> B["batches that brew go on<br/>to their next step"]
  B -->|"none brews"| S["serve records the end and stops"]
  X["serve ends another way"] --> L["the next serve ends the wind-down at its start"]
```

- `wind_down.started` carries who and from where, and is written to the store as `pause --all` is, so the serve that runs reads it at its next tick. It is refused with why while serve's own lock is not held, since an interactive brew is a driver but ends no wind-down, and while a wind-down is in force.
- The intake claims no issue, orders no Brewery issue, starts no sub-order a release frees and routes no Ordered batch; the engine's `order` of a new batch is refused, and so is [the Barkeeper](commands.md#the-barkeeper)'s `recipe <issue> nip` on an issue with no batch, while a person's wind-down is in force. A batch on tap whose checks fail starts no fix round until the next serve. Running batches are not held, and a person's commands on them work as before.
- `foedrum serve` starts no [review](commands.md#the-verdict-and-the-review) that waits, and one that runs when serve stops is recorded as failed.
- It starts no brewer of a [small fix](commands.md#a-small-fix) either, and a fix whose brewer runs when serve stops ends unpushed.
- A batch that comes to wait for a person (Stuck, a question, a plan review or a gate) stays there, and so does a continued order that waits for a slot of the open-order limit. Serve stops after the tick in which no batch is brewing, records `wind_down.ended` and says on its last line that it stopped because nothing brews; Ctrl+C stops at once and records no end, and the next serve ends a wind-down it finds at its start and takes orders as usual.
- `foedrum status`'s first line and the first of serve's live lines say `winding down: n batches still brewing, nothing new starts; serve stops when none brews`.

## Stop

`foedrum stop <order> [--why <reason>]` ends an order's work at once, and `retry` continues it from the same step ([ADR 0205](../../adr/0205-stop-makes-an-order-s-brewing-batches-stuck-at-once-and-retry-continues-them.md)).

```mermaid
flowchart LR
  S["stop #12"] --> K["each brewing batch Stuck, stopped:<br/>its attempts abandoned"]
  K --> D["the driver stops their runs<br/>at its next tick"]
  D -->|"its cancelled end,<br/>recorded stopped"| E["the batch still Stuck"]
  E -->|"retry"| R["the step scheduled again,<br/>resuming the stopped session"]
```

- The order is named and refused as a pause's is: a sub-order is refused with the order to stop; an order with no brewing batch is refused too. There is no `--all`: `pause --all --by` stops everything that runs, and one `continue --all` lifts it.
- Each brewing batch of the order, its sub-orders' too, goes Stuck with reason `stopped`, which carries who stopped it, from where and why, and names the first step whose latest attempt had not finished; a batch with nothing running, only scheduled, goes Stuck the same way. Ordered, Conditioning and Stuck batches are left as they are.
- Stuck abandons the batch's unfinished attempts and marks them `stopped`, so the driver that runs one stops its process tree at its next tick ([ADR 0302](../../adr/0302-a-stopped-attempt-s-end-is-recorded-and-its-retry-resumes-its-session-and-spends-no-attempt.md)).
- The runner's cancelled end of a stopped attempt is recorded with `stopped` on its `step.finished`, with claude's report, while the batch stays Stuck: no route runs and nothing is scheduled. Any other end of it, and the end of an attempt another Stuck abandoned, is refused.
- No stopped attempt counts toward `maxAttempts`, its end recorded or not: the person stopped it, it did not fail.
- What it committed stays on its attempt branch while the batch has not ended, where `rewind` reaches it, and what it had not committed is lost.
- A stopped batch offers `retry`, `skip`, `recipe`, `rewind` and `cancel`, with the Stuck reminder; `retry` always schedules the named step, and in a parallel group also the other children that had not ended. With `retryMode: resume` the retry continues the stopped attempt's session in its worktree, or its checkouts, once its end was recorded ([ADR 0117](../../adr/0117-a-retry-resumes-the-session-of-the-attempt-before-it-in-that-attempt-s-worktree.md)); a stopped attempt whose end never came starts fresh from the task tree, as after any abandoned attempt.
- A stop leaves a pause as it is, so a retried step of a paused batch waits for `continue`; a pause of a stopped batch holds what its retry schedules.
- The status comment's Stuck line says `stopped`, with who (the GitHub login gh uses), from where and why ([ADR 0509](../../adr/0509-every-line-that-names-who-did-something-names-the-github-login-never-the-terminal-user-name.md)).
  `foedrum stuck` and `status` say `stopped` with why, and ` by <name>` only for a stop typed with `--as <name>`; the few words `stopped by <who>` name that name, or the user the stop recorded without one, and neither says from where ([ADR 1947](../../adr/1947-command-replies-and-status-name-only-the-agent-and-the-text-foedrum-outputs-names-no-adr.md)).
  `foedrum replay` words its lane as `status` does, and its event lines show the recorded `by` and `via`.
