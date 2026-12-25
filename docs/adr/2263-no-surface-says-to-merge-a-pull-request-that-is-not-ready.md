# 2263. No surface says to merge a pull request that is not ready

Date: 2026-12-25 · Status: Accepted · Amends [0225](0225-a-ready-pull-request-gets-a-merge-brief.md) (the status comment's line that says a pull request is ready to merge, of a draft a person holds), [0316](0316-a-brewery-issue-s-label-and-status-comment-name-the-person-s-next-action.md) (on tap with an open pull request is labelled `foedrum:awaiting-merge` only while one is ready to merge), [0350](0350-a-brewed-pull-request-is-a-draft-until-its-merge-brief-and-the-next-line-follows-the-brief.md) ("The label does not change", the `Next:` clause of a draft a person holds and of a pull request Foedrum follows no more that is not ready, and the held draft's line in the status comment), [0385](0385-a-person-reads-a-batch-as-one-of-four-states.md) (what a batch on tap with an open pull request waits for) and [1062](1062-serve-tells-what-waits-through-a-command-the-engineer-chooses.md) ("What waits": which pull request on tap is told)

## Context

`foedrum status` shows what waits for a person.
A batch with an open pull request read `merge a pull request` also while that pull request was a draft, had red or running checks, or was being fixed by hand.
Twice on 24 December 2026 the engineer was told to merge a pull request that was not ready.
The merge brief and the draft mark already said which pull request is ready (ADR 0225, ADR 0350), and the notify message and the `Next:` line followed the brief, but `foedrum status`, the status comment's first line and the lane label did not.

## Decision

- **One rule says what each open pull request on tap waits for** (`mergeWaits`, `src/engine/merge-wait.ts`), and `foedrum status`, the status comment, the lane label and the notify message all read it.
- It reads the log only, and takes the first of these that holds:

  | The pull request | It waits for |
  |---|---|
  | is not the one the batch's ledger opened | nothing: a person is to merge it |
  | was pushed to by someone else, as a base check or a round found | `pushed` |
  | has a head no push of the batch made, and its latest push pushed nothing | `pushed` |
  | can get no brief (its head is one no push of the batch made, or its latest push pushed nothing), and the checks read last have not passed | `checks` |
  | can get no brief, and its draft marks leave it a draft | `draft` |
  | can get no brief | nothing |
  | has a current merge brief, and a person holds it as a draft (a draft mark recorded `held`) | `draft` |
  | has a current merge brief | nothing |
  | has a recorded review that still has to start a fix round | `review` |
  | has no record that makes it ready (`readyOf`) | `checks` |
  | otherwise | `brief` |

- **Each wait has its words** (`unreadyWords`), shown where `merge a pull request` stood:
  - `draft`: `mark a draft pull request ready`
  - `checks`: `no merge yet, a pull request waits for green checks`
  - `brief`: `no merge yet, a pull request waits for its merge brief`
  - `review`: `no merge yet, a pull request waits for the fix round of its review`
  - `pushed`: `look at a pull request someone else pushed to`
- **The state stays Waiting for you**, also while the words say no merge yet: `batchState` is unchanged.
- **The batch's words change only while none of its open pull requests is ready**, and are then the first one's.
  Beside one to merge, `foedrum status` names the others after `not ready to merge yet:`.
- **The status comment** shows the same words on its first line.
  Of a pull request that waits for `draft`, its `Next:` line says `mark <url> ready yourself, then merge it: it is a draft`.
  Of one Foedrum follows no more that waits for anything else, it says `Foedrum follows <url> no more:` and that wait's words.
  Of a draft a person holds, a current merge brief's line says `is a draft a person holds, with a merge brief on <sha>` in place of `is ready to merge on <sha>`.
- **The lane label is none** while no open pull request of the batch is ready, and `foedrum:awaiting-merge` once one is.
- **The notify message** tells of a pull request only once it waits for nothing.

## Consequences

- A batch on tap with no pull request ready has no lane label and sends no message, though `foedrum status` and the status comment still show it as waiting for you.
  A recipe with no way back from a failed check therefore tells of a red one only there.
- A pull request whose push by someone else a base check or a round found is never told: Foedrum reads no check of it any more, and counts no earlier pass.
- Under `foedrum brew` alone no check is read, so a followed pull request reads as waiting for green checks until `foedrum serve` reads them.
- The draft state is known only from the draft marks of the ledger.
  A pull request a person makes a draft while its brief stays current is not seen as one.
  A recorded hold is never taken back, so one they mark ready again reads as a draft, and is not told, until it ends.
- A pull request the batch's ledger did not open reads `merge a pull request` whatever its draft state and checks.
- The status comment's `Next:` line and the pull request's line keep their other rules, so for a head someone else pushed that Foedrum still follows they can speak of a merge brief that will not come, under a first line that says to merge.
- **What an existing Brewery must do:** nothing.
  The first pass after the upgrade takes `foedrum:awaiting-merge` off each issue whose pull request is not ready, and edits its status comment.
