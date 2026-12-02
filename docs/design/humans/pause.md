# Pause, continue and stop

An engineer halts work with `foedrum pause` and goes on with `foedrum continue`, for one order or for the whole Brewery ([ADR 0202](../../adr/0202-pause-and-continue-hold-an-order-or-the-whole-brewery-at-its-next-convenient-point.md)), or ends an order's work at once with `foedrum stop` ([stop](#stop)).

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
- The supervisor expires no scheduled attempt of a paused batch that has not started, an exception to I5 and one of the exceptions to "every wait has a deadline" ([invariants](../engine/invariants.md)), since the person chose the wait ([invariants](../engine/invariants.md) lists the others); `continue` gives each such attempt of the batches it lifts a new deadline from its step (`step.rescheduled`). Running attempts keep their deadlines, stall limits and reminders, and effects go on.
- `--by` takes a local time (`17:30`, today in the machine's time zone, tomorrow once past) or a duration (`20m`); the event records the UTC instant and the machine's zone. At that instant the driver stops what still runs of the paused batches; the end is recorded with `paused`, counts against none of the step's retries, and the step is scheduled again as a retry, waiting for `continue`; the driver's flag decides, so an end that comes after the pause was lifted or replaced is the pause's too.
- Under `--all` the intake orders and claims nothing, and the engine's `order` is refused; it still records pull request ends and the checks on their heads ([open pull requests](../intake/open-pull-requests.md)), checks bases and open heads against each other, records releases ([ADR 0223](../../adr/0223-the-intake-records-a-release-that-holds-a-waiting-release-blocker-s-merge.md)) and routes Ordered batches. A person's `foedrum order` is not held.
- The status comment says **Paused** with who (the GitHub login gh uses, [ADR 0509](../../adr/0509-every-line-that-names-who-did-something-names-the-github-login-never-the-terminal-user-name.md)), from where, why and the `--by` instant in UTC with the time in its zone; `foedrum status` adds `paused by …` to the batch's line, and `foedrum replay` lists the pause and continue events that held it and the pause in its state.
- Only a person continues, until the Innkeeper's planning job (#227); `stop` kills at once.
- A closed usage window holds brewers, or those of its family, beside a pause, and reopens by itself: a paused batch's attempt starts once both are lifted, and gets its new deadline at `continue` ([the usage window](../engine/usage-window.md)).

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
- The status comment's Stuck line, `foedrum stuck`, `status` and `replay` say `stopped`, with who, from where and why; the status comment names the GitHub login gh uses, the terminal's surfaces the user name the stop recorded ([ADR 0509](../../adr/0509-every-line-that-names-who-did-something-names-the-github-login-never-the-terminal-user-name.md)).
