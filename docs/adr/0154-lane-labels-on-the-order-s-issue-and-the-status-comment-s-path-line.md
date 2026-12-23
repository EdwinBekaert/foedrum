# 0154. Lane labels on the order's issue, and the status comment's path line

Date: 2026-10-23 · Status: Accepted · Amends [0072](0072-the-status-comment-edits-as-revisions-in-the-ledger.md) (the comment shows the attempts in the order they ran, and the lane labels are a third source of the driver's effects), [0078](0078-the-red-proof-reads-the-test-report-and-testsunchanged-compares-lines.md) (the forms of a test's name) and [0123](0123-foedrum-brew-drives-one-batch-under-an-owner-of-its-own.md) (what `foedrum brew` prints, and the effects `wireDriver` gives) · Amended by [0144](0144-a-claimed-target-issue-gets-a-brewery-issue-that-is-its-order.md), [0155](0155-a-claimed-order-s-brewery-issue-gets-the-status-comment-and-the-lane-label.md), [0159](0159-foedrum-brewers-reports-each-brewer-s-attempts-outcomes-stuck-batches-and-tokens.md), [0233](0233-a-plan-is-an-out-doc-whose-paths-the-engine-checks-shown-as-one-comment-per-order.md), [0261](0261-the-status-path-says-why-a-failed-attempt-failed-and-what-answered-a-question.md), [0272](0272-the-status-comment-names-a-pull-request-once-and-breaks-its-path-per-round.md), [0316](0316-a-brewery-issue-s-label-and-status-comment-name-the-person-s-next-action.md), [0386](0386-findings-times-and-step-lines-read-in-plain-words.md) and [2131](2131-an-attempt-that-cannot-reach-github-at-its-start-waits-and-tries-again-and-spends-no-attempt.md)

## Context
The first order Foedrum brewed on itself (#374, batch `1-1` for #401) went Stuck at its red proof, and its issue showed where it was badly (#406):

- **No lane on the issue.** `docs/design/humans/github.md` names labels that mirror the lanes, but none was built: an issue list cannot show which orders are brewing, stuck or on tap.
- **The steps in the recipe's order hide the path.** The status comment lists the recipe's steps in order, each with its latest attempt. The trial ran `gauge` #1 ✅, then `red` #1 ❌, then `gauge` #2, which stopped as blocked: the list put the 🔔 on `gauge`, above the ❌ on `red`, so it read as stuck before the red proof.

- **The red proof took an old test for a new one.** A name also counted as its last part after `.`, `::`, `#`, `/`, `\` or ` > ` (ADR 0078), so `grants git status, add and commit in Bash to a brewer with git.commit` counted as `commit`, which the Gauger's added line `{ commit: '', … }` held: the old, passing test was judged the step's, and the red proof refused.
- **`foedrum brew` looked stuck.** For minutes it printed only `red #1 started` while `npm ci`, the tests and `claude` ran, and it never said where the status comment was.
- **`foedrum status` failed on a fresh Brewery** with `no event store at …\.foedrum\index.db`: the store is made when `serve` or `brew` first starts, so a Brewery that never ran one has none.

The folded state keeps each step's attempts by number, but not the order in which attempts of different steps ran; the comment is rendered from the folded state alone (ADR 0072).

## Decision

### The path line
- **The fold keeps a batch's `path`**: each attempt's step and number, appended when its `step.started` is folded, so in the order the attempts started across the batch's steps. It is absent while no attempt has started. A rewind or a recipe change keeps it: it is what ran.
- **The status comment shows it on one line before the step list**: ``Path: `gauge #1` ✅ → `red #1` ❌ → `gauge #2` 🔔``, each attempt marked as the step list marks it (✅ succeeded, ❌ failed, ❓ asked for input, ⏹️ stopped, ▶️ running, 🔔 where the batch is Stuck). Each attempt is a code span: GitHub links a bare `#1` to issue 1.
- When the batch is Stuck at an attempt that never started (scheduled, then Stuck), the path ends with that attempt and its 🔔, so it ends where the step list says the batch is.
- The path changes only at an attempt's start or end, so the comment still changes at step boundaries and lane changes alone, and its revisions stay within one a minute (ADR 0072).

### The lane labels
- **Every batch of a Brewery issue keeps one lane label on that issue**: `foedrum:ordered`, `foedrum:brewing`, `foedrum:conditioning`, `foedrum:stuck` or `foedrum:on-tap`, the others taken off. A cancelled batch keeps none. Labels that are not lane labels stay as they are. Names compare without case, as GitHub's do.
- **Only the issue's latest batch labels it.** An issue ordered again (ADR 0105) has a batch before; its revisions are never due again, so a revision of the older batch cannot take off or replace the label of the one that brews now.
- A claimed target-repository issue gets no lane label: it keeps only `foedrum:claimed` (ADR 0050), for the reason it gets no status comment (ADR 0072).
- **Each change is an effect of its own**, keyed `[batchId, "label.<n>"]` with revisions numbered from 1, as the status comment's `status.<n>` (ADR 0072). A revision records `{ label }`, the lane label it left on the issue, or `null` when it took them off. It is due when the batch's lane label is not the latest revision's; a batch cancelled before its first label has none due.
- **Find**: the issue's labels are read; the revision is found when the issue carries its label and no other lane label (or none, for `null`). So a run killed after setting the label and before recording it finds it set.
- **Apply**: when the label is not on the issue, it is made in the Brewery first (`POST /repos/{owner}/{repo}/labels`, GitHub's `already_exists` counting as made) and then added; then every other lane label on the issue is taken off.
- A lane changes a few times in a batch's life, so the labels need no limit of their own beside the client's pause on GitHub's limits (ADR 0052).
- The status comments, the lane labels and the claim effects are the sources the driver applies together (`combineEffects`), in `foedrum serve` and `foedrum brew` alike.

### The red proof's name forms
A test's name counts as written, without a runner's parameters, as its part after the last suite title (` > `, which joins describe titles that hold spaces), and as that part's last part after a class or module (`.`, `::`, `#`, `/`, `\`) only when no part before it holds a space: a class or module name holds none. So `com.acme.AddTest.adds` still counts as `adds` and `the calculator > adds two numbers` as `adds two numbers`, while a sentence that ends in a dotted word (`… with git.commit`) counts only as a whole.

### What `foedrum brew` prints
Besides the lines ADR 0123 lists:
- **The status comment's link**, once, as soon as its first revision is recorded: `status comment: https://<host>/<brewery>/issues/<n>#issuecomment-<id>`. A claimed target issue has no status comment, so no link.
- **A progress line about every 30 s** while an attempt runs and the lane line has not changed: `batch <id> brewing: <step> #<n> running for 1m 30s`, for each running attempt. The time is counted from the tick at which this driver first saw the attempt run, from its own clock: the fold keeps no start time. A new lane line starts the 30 s again; a notice or the link does not, so a progress line may follow one at once.

### `foedrum status` without a store
`foedrum status` in a folder without an event store prints `No batches yet.` and exits 0, and still makes no store (ADR 0030): a Brewery that never ran a driver has no batches. The other read commands (`stuck`, `replay`) still refuse in one line, since they ask about batches that would have to be there.

## Consequences
- An issue list in the Brewery filters orders by lane, and a person reading the status comment sees the path the batch took before the step list.
- `Batch` gains `path`; the fold's invariants are unchanged (it only appends, from the events).
- A lane change costs three to five GitHub requests: a read of the issue's labels to find the revision and another to apply it (both conditional, ADR 0052, and kept apart since find and apply are separate calls of the ledger), then the label's making and adding, and the removal of the one before.
- The tests apply the labels with a fake of the labels host and through `foedrum brew` against the fake GitHub API; none reaches GitHub (ADR 0021).

## Alternatives considered
- **Order the step list by when each step last ran:** no new state, but it would move the recipe's not-reached steps around and still show only each step's latest attempt, not the ones before.
- **Keep a start time on each attempt and sort by it:** the order of the events already is the order the attempts started, and two attempts started in one tick would sort as a tie.
- **One effect per label added and per label removed:** each idempotent alone, but a lane change would be several keys, and a run killed between them would leave two lane labels until the next.
- **Set the labels outside the ledger at every pass:** simpler, but a request per order every tick, and an external side effect outside the ledger (I4).
