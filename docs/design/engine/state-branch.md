# State in the Brewery repository

The Brewery is a git repository, so it also holds Foedrum's durable state ([ADR 0011](../../adr/0011-state-in-the-brewery-repository.md)).
SQLite is written first; the supervisor's next tick flushes the new events to the state branch, and a rejected push stops the engine instead of merging (`StateBranchStopError`, `src/engine/state-branch-git.ts`):

```mermaid
sequenceDiagram
  participant C as command log
  participant S as SQLite store
  participant T as supervisor tick
  participant W as state worktree
  participant R as foedrum/state on GitHub
  C->>S: append the events, one transaction
  T->>S: read the events after the pushed-through marker, then the kept out docs
  T->>W: write them to each batch's events.jsonl and step-attempt.md, commit without the user's hooks
  W->>R: push
  alt push accepted
    T->>S: move the marker to the last pushed event, forget the pushed out docs
  else rejected, another engine wrote
    T->>C: stop the engine, never merge
  else refused by push protection
    T->>C: stop the engine, naming the commit and GitHub's unblock page
  end
```

- On a dedicated **`foedrum/state` branch**, so that the engine is its only writer and a rejected push means another engine wrote (keeping `main` for configuration, [ADR 0263](../../adr/0263-the-state-branch-is-separate-so-the-engine-is-its-only-writer.md)), each batch has a folder with an append-only `events.jsonl` and its **out docs** (plans, reviews, reports) — readable, reviewable history.
  Events without a batch (bottles, releases, system map entries, pauses and continues, wind-downs, ranks, orders recorded as over, the Barkeeper's rights granted and revoked, its decisions, its notes, the hand steps, what each helper used, the comparisons of its picks with the engineer's commands, and a refused `pause`, `continue`, `concurrency`, `group`, `file`, `label`, `close`, `ticket` or `milestone`, or a refused `recipe` on an issue with no batch, of the Barkeeper) go to a top-level `events.jsonl`.
  What `foedrum group`, `file`, `label`, `close`, `not-now`, `ticket rewrite`, `size` and `milestone`, `milestone close` and a discussion's `foedrum talk` did, the ledger's entries under the id `issues`, goes to `batches/issues/events.jsonl`, a folder of no batch.
  When rack archives (below), it also moves the folder of any batch its store does not know, but never `batches/issues/`: a rebuild reads only `batches/`, so those entries stay there ([ADR 2228](../../adr/2228-the-barkeeper-groups-files-labels-and-closes-issues-and-sends-a-pull-request-back.md)).
  Every line carries the store's event id, so a rebuild merges the files by id and gets the same ids and state ([ADR 0024](../../adr/0024-state-branch-layout-outbox-and-divergence.md)).
  A line whose `step.finished` holds the agent program's report under `claude` is read as `program` ([the event store](event-store.md), [ADR 1600b](../../adr/1600b-a-step-whose-model-differs-from-the-one-asked-for-stops.md)).
  A flush leaves such a line as it is up to the pushed-through marker; one a crashed flush left past the marker counts as the same event as the store's, which replaces it.
  Batch and step ids are path segments: lower case, a letter or digit at both ends, at most 64 characters, no Windows device names (`src/schemas/ids.ts`).
  A remote branch with a symbolic link or submodule is refused before checkout.
- **Out docs** go through the store ([ADR 0103](../../adr/0103-out-docs-reach-the-state-branch-through-the-store.md)): the runner ends an attempt with the text it read, `keepOutDocs` keeps it in the store before the driver records `step.finished`, and the flush writes it at `batches/<batch>/<step>-<attempt>.md` in the commit of that event, then forgets it with the marker.
  A kill in between leaves both on the branch, or the next flush writes the doc again; a doc kept after its events were pushed (an abandoned attempt's) is pushed alone.
  Each line of a doc that looks like a secret (`findSecrets`, a full commit hash excepted) is written as a fixed line naming its step and attempt, never the line, and so is every line of a private key's block ([ADR 0378](../../adr/0378-out-doc-lines-that-look-like-secrets-stay-off-the-state-branch-and-a-push-refused-for-one-stops-the-engine.md)).
  A Taster's out doc gets its findings after the text, one bullet line each with no number, since `foedrum answer` numbers one list across a parallel group, with the same left-out rule applied to the line ([ADR 0542](../../adr/0542-the-status-comment-lists-the-innkeep-step-first-links-a-failed-step-s-report-and-a-taster-s-report-lists-its-findings.md), [ADR 1756](../../adr/1756-a-taster-s-report-gives-no-numbers-a-fix-under-claude-is-refused-and-next-gives-the-forms-its-options-give.md)).
  The text is model output: stored byte for byte but for those lines, never a log, never read back as an instruction, and past 256 KiB replaced by a fixed line, which a later step's input never reads as the out doc ([ADR 1755](../../adr/1755-five-outside-sized-texts-get-a-cap-where-they-leave-the-engine-or-enter-a-prompt.md)).
  So its body outlives the worktree the cleanup deletes; `foedrum replay` points at it, and a `step:<id>` input, or a `group:<group step id>` input for each child's doc, reads it there once its worktree is gone ([ADR 0465](../../adr/0465-a-step-input-reads-the-state-branchs-copy-of-an-out-doc-once-its-worktree-is-cleaned.md)).
  A rebuild of a past attempt's inputs reads only that copy, of the attempt the original read, never a later one, and makes every other input from the batch as it stood when the original started, but for what [ADR 1797a](../../adr/1797a-rebuild-makes-the-inputs-a-past-attempt-read-from-the-state-cut-at-its-start.md) lists as read as the store holds it now ([ADR 1192c](../../adr/1192c-a-past-attempt-s-inputs-are-rebuilt-from-the-state-branch-and-its-comment-mark.md)).
  A copy that begins with that fixed line is no input of a rebuild: no text and no placeholder reaches the prompt, and no other copy is read in its place ([ADR 1784](../../adr/1784-a-rebuilt-out-doc-input-refuses-the-state-branch-s-left-out-line.md), [ADR 1797c](../../adr/1797c-a-proof-runs-with-the-inputs-it-can-make-and-the-list-names-those-that-changed.md)).
  Its change, its round's change and the earlier findings are read again from git between the commits the batch's records then named, with a fresh attempt's arguments and limits ([ADR 1797b](../../adr/1797b-a-rebuild-makes-the-change-and-earlier-findings-from-git-and-the-batch-then.md)).
- State is committed at **every step boundary** (`step.finished`, or any event that changes a batch's lane) and pushed.
  SQLite is written first; a flush writes every event after the store's pushed-through marker, commits, pushes and only then moves the marker.
  The local SQLite database is an index and working store that `foedrum serve` rebuilds from the state branch on any machine.
- The branch has its own worktree of the Brewery clone in the work root.
  Commits and pushes skip the user's git hooks; signing follows the clone, and a test commit at start-up refuses to start when signing cannot work unattended.
- **One writer of the state worktree at a time:** a start and a flush hold its writer lock, `<workRoot>/state.lock` (a SQLite file lock, as the driver locks are), so an `index.lock` or `HEAD.lock` a killed git left in the worktree's git folder, and the locks of the branch's ref and the signing check's ref (`refs/heads/foedrum/state.lock`, `refs/foedrum/signing-check.lock`) in the clone's common git folder, with the clone's `packed-refs.lock`, which a ref's delete takes, are stale at once (its git runs with auto gc and maintenance off, so none outlives the lock): the start removes the clone's before it opens the worktree (whose add may create the branch) and the worktree's before the test commit, a flush all five before it writes, each saying so in one line with the folder it was in, and a flush whose commit left the branch where it was (a user's gc packed it back) fails without pushing ([ADR 0111](../../adr/0111-the-state-branch-s-ref-lock-and-head-lock-are-stale-under-the-writer-lock.md), [ADR 0115](../../adr/0115-no-git-of-the-state-branch-outlives-the-writer-lock-and-its-ref-locks-go-before-the-worktree.md)).
  A start waits up to 150 s for another driver's writer lock; a flush that finds it held fails, and the next tick retries ([ADR 0107](../../adr/0107-one-writer-of-the-state-worktree-at-a-time-and-its-stale-index-lock.md)).
- **Unless a local target shares the clone:** when a repository with `source: local` names the Brewery's checkout as its clone (by real path), its attempt worktrees' `fetch --prune` and branch deletes take `packed-refs.lock` outside the writer lock, so the state branch leaves that file alone, and a start it stops says to delete it once no git runs in the checkout ([ADR 0351](../../adr/0351-the-clone-s-packed-refs-lock-is-stale-under-the-writer-lock-unless-a-local-target-shares-the-clone.md)).
- **One active engine per Brewery:** a rejected push means another engine wrote in between; the engine stops instead of diverging.
  At start-up a missing or behind database is rebuilt from the branch; unpushed local events while the branch moved stop the engine with an error naming both heads.
  Foedrum never merges or rewrites state history.
- **A push GitHub's push protection refuses** (`[remote rejected]` with push protection's words on stderr, `classifyPush`) stops the engine too, since every later commit carries the refused one: the line names the commit, the events it holds and each unblock page GitHub printed, never the secret ([ADR 0378](../../adr/0378-out-doc-lines-that-look-like-secrets-stay-off-the-state-branch-and-a-push-refused-for-one-stops-the-engine.md)).
  A real secret is revoked or rotated first, since the branch keeps it for good; then the account that pushed allows it on that page and starts the engine again within three hours, and the same commit is pushed; else the database is moved aside and rebuilt from the branch, losing what is not on it.
  Any other refusal or network failure is a failed flush, reported and retried at the next tick.
- **Rewind:** every step records the commit SHA of each repository involved.
  `/foedrum rewind <step>`, offered when a batch is Stuck, resets the batch's branches to those SHAs and appends a `batch.rewound` event that records them.
  History is never rewritten; work continues from an earlier point.
  An already open bottle is **updated in place**: its branch is force-pushed to the rewound state and a comment on the pull request explains the rewind.
  Not yet: for now a batch whose task tree moved after its push fails its openPullRequest action and goes Stuck, rather than going on tap with the old pull request ([ADR 0071](../../adr/0071-the-openpullrequest-action-two-effects-of-the-batch.md)).
- **No duplicate pull requests after a crash:** branch names are deterministic (`foedrum/<batch>/<repo>`, the repository as `<owner>.<name>`), so Foedrum looks up an open pull request, or one that ended at the commit it pushed, before creating one, even if the last event never reached the state branch, and never takes a closed pull request of an ended batch of the same branch name for its own ([ADR 0507](../../adr/0507-a-first-push-over-an-ended-batch-s-bottle-branch-goes-by-lease-and-a-branch-another-holds-or-a-refusal-stops-the-batch.md)); the push and the pull request are effects of the batch in the ledger ([ADR 0071](../../adr/0071-the-openpullrequest-action-two-effects-of-the-batch.md)).
  A branch is pushed to a target repository as `foedrum/<brewery>/<rest>` for the local `foedrum/<rest>`, the Brewery as `<owner>.<name>` in lower case (`remoteBranch`, `src/workspace/attempt-worktrees.ts`), so two Breweries with the same batch ids never push the same branch; the lookup uses that name ([ADR 0043](../../adr/0043-target-repository-issues-as-a-work-queue-claimed-by-a-ref.md)).

- **The archive** is the folder `archive/<date>/<batch>/` of the branch: rack moves a finished batch's `batches/<batch>/` there as it is, once the newest attempt of its group's batches had its deadline 30 days ago ([ADR 0419](../../adr/0419-doctor-lists-the-untasted-models-in-use-and-the-cheaper-levels-a-tasting-could-try.md)), after deleting the batch's rows from the store, and the flush of the rack step commits the move with its events.
  The move retries a rename Windows refuses while a file in the folder is held (`replaceFile`, `src/platform/replace-file.ts`).
  A batch goes with every batch of its issue, a split order with its sub-orders', and a batch that handed its text to an evaluation issue with that issue's batches ([ADR 1964](../../adr/1964-a-recipe-file-or-a-file-the-change-adds-needs-the-code-of-its-own-change.md)), once each has ended (its status comment showing it, or on tap with no pull request on its lane and none of [those a learning batch's write step opened](../humans/states.md) open), no close or release is still due, and its issues are closed on GitHub.
  None of them goes while one holds its repository's kept answer about [broken files](../humans/commands.md#broken-files-of-a-repository), the latest that replaced files ([ADR 2269g](../../adr/2269g-a-project-with-broken-files-gets-one-question-whose-answer-holds-until-they-change.md)).
  Foedrum never reads a file of the archive: a rebuild reads only `batches/`, and a new batch's id skips the archive's folder names.
  Rack deletes an `archive/<date>/` older than its `olderThan` in an ordinary commit; nothing is deleted from history ([ADR 0383](../../adr/0383-rack-archives-finished-batches-and-deletes-old-archive-folders-and-temporary-files.md)).

**Code, out doc secrets on the state branch:** `withoutSecretLines` and `outDocFile` in `src/engine/state-branch.ts` (which also adds a Taster's findings as a `## Findings` list of bullets with no number after its text, [ADR 0542](../../adr/0542-the-status-comment-lists-the-innkeep-step-first-links-a-failed-step-s-report-and-a-taster-s-report-lists-its-findings.md), [ADR 1756](../../adr/1756-a-taster-s-report-gives-no-numbers-a-fix-under-claude-is-refused-and-next-gives-the-forms-its-options-give.md)), and the `secret` push outcome (`classifyPush`, `secretRefusal`) that stops the engine ([ADR 0378](../../adr/0378-out-doc-lines-that-look-like-secrets-stay-off-the-state-branch-and-a-push-refused-for-one-stops-the-engine.md))
