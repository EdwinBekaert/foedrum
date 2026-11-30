# Target-repository issues: a work queue

A team often shares a target repository while every member has a private Brewery, so several Breweries pick issues from one repository ([ADR 0043](../../adr/0043-target-repository-issues-as-a-work-queue-claimed-by-a-ref.md)).
GitHub refuses to create a ref that exists, so the claim ref decides which Brewery takes an issue (`githubClaimHost`, `src/github/claims.ts`):

```mermaid
sequenceDiagram
  participant A as Brewery A intake
  participant G as target repository on GitHub
  participant B as Brewery B intake
  A->>G: list open issues that pass the intake filter
  B->>G: list open issues that pass the intake filter
  A->>G: create refs/foedrum/claims/issues/42
  G-->>A: 201, A holds the claim
  B->>G: create refs/foedrum/claims/issues/42
  G-->>B: 422 Reference already exists
  Note over B: skips issue 42, it is taken
  Note over A: batch.ordered records the claim
  A->>G: marks through the ledger, assignee, label, claim comment
  Note over A: opens the Brewery issue that is the order, in its own repository
```

- **A work queue where a Brewery asks for it.** A repository with an **intake filter** (labels, optionally a milestone) has its open issues polled.
  The intake picks an issue that passes the filter, has no assignee or only this Brewery's own GitHub user (assign an issue to yourself and your Brewery picks it up), has no batch in this Brewery in any lane (`mayBeCandidate`), and has each of the filter's labels last added by someone in the Brewery's `users`, whoever opened it (`isCandidate`, `src/engine/issue-claims.ts`; [security](../security.md), [ADR 0359](../../adr/0359-the-intake-takes-an-issue-only-when-someone-in-users-added-its-labels.md)).
  So a maintainer approves a community member's issue by labelling it, and a team adds its colleagues to `users`.
  Who added a label comes from the issue's events, the latest `labeled` event for it, read through the conditional reads only for an issue that passes every other check (`withLabelsAdded`, `src/engine/intake.ts`; `labelsAdded`, `src/github/tracker.ts`); a deleted account's adding never counts.
  A read that fails leaves the issue out for that pass, and the Cellar says so once; it says once too who added the label of an issue it does not take (`<repo>#<n> is not taken: …`).
  The label approves the issue as it is when it is labelled: a change of its title or body, or a comment, after that, by anyone but Foedrum, stops its batch before the next attempt that reads the issue starts, Stuck `order_changed`, until the engineer answers continue or stop (`src/engine/order-changes.ts`, [ADR 0368](../../adr/0368-an-issue-changed-after-its-approval-asks-the-engineer-whether-to-continue.md)).
  A pass claims candidates in rank order, by arrival across the Brewery and every repository unless a person moved one ([ranking](ranking.md)), only up to the Brewery's free capacity (the capacity less its Ordered and Brewing batches, `freeCapacity`) and never one the open-order limit holds, nor one an open issue blocks on GitHub ([limits](limits.md)), and leaves the rest for the next pass and for the other Breweries.
  A claim another Brewery holds costs no capacity, and a claim the code host fails ends that repository's claims for the pass: the cause is likely a rate limit or lost access, and the next pass tries again.
  Such a repository names a short **alias** in `foedrum.jsonc` (a lower-case letter, then letters and digits, at most 20, unique; `foedrum doctor` refuses a duplicate), and the batch of a claimed issue is `<alias>-<issue>`, which never collides with a Brewery issue's `<issue>-<n>`.
  Its `OrderRef` names the repository, and its batch is kept apart from the Brewery's own orders and sub-orders, whose numbers it would collide with (`createIntake`, `src/engine/intake.ts`; [ADR 0050](../../adr/0050-the-intake-of-target-repository-issues.md)).
- **The claim** is the ref `refs/foedrum/claims/issues/<n>` in the target repository, created through the API: creating a ref that exists fails, so exactly one Brewery wins.
  It points at a commit whose message names the Brewery (`{"brewery","issue","claimedAt"}`, no host or user names).
  A ref that names this Brewery is its own claim, left by a run killed before it ordered the batch, or by a `foedrum order` refused or stopped after its claim (running it again finds the claim as its own, [ADR 0105](../../adr/0105-foedrum-order-orders-an-issue-again-as-a-human-command-recorded-on-batch-ordered.md)); any other ref, or one that cannot be read, skips the issue.
  The claim comes before the order, and is the second effect outside the idempotency ledger next to the state branch's push: it is idempotent by its own atomic creation, and `batch.ordered` records it.
- **The marks** follow the order, through the ledger as the driver's effects of the batch (`claimEffectsDue`, `claimEffects`): the issue is assigned to the Brewery's user, labelled `foedrum:claimed` (the claim, not the lane: it stays through Stuck and Conditioning), and gets a claim comment naming the Brewery and batch and saying that its status is on its order's issue in that Brewery, for those who can see it, a comment of its own, so a person outside the Brewery cannot see a Stuck ([ADR 0336](../../adr/0336-small-rough-edges-of-the-self-brew-trial.md)); the batch's status comment and lane label are on its Brewery issue ([on GitHub](../humans/github.md)).
- **The Brewery issue** is the order of a claimed issue: the target issue shows only the marks, and the order's own work happens in the private Brewery ([ADR 0144](../../adr/0144-a-claimed-target-issue-gets-a-brewery-issue-that-is-its-order.md)).
  After the marks, the driver opens it once, through the ledger (`order.issue`), with only the target issue's title and a body that links the target issue and carries the effect's key.
  A run killed before it recorded finds it by that key in an issue its own identity opened (`IssueMarks.findIssue`).
  Its number is the ledger's result for that effect (`claimOrderOf`, `src/engine/claim-orders.ts`), and `foedrum status` and `foedrum stuck` show both issues: `#200 (web#123)`, or `web#123` until it is open.
  The batch keeps its id `<alias>-<issue>`, and `batch.ordered` keeps the target issue.
  Its pull requests are opened in the target repository and close the target issue (`Closes owner/name#<n>`); they never name the Brewery issue.
  The intake never orders that Brewery issue as one of the Brewery's own; every command takes its number and acts on the claimed issue, and its alias form is refused with that number while it is alive ([ADR 0240](../../adr/0240-order-and-recipe-work-by-the-brewery-issue-on-both-surfaces.md), [ADR 0329](../../adr/0329-one-number-per-piece-of-work.md)).
- **A claimed order's recipe label goes on its Brewery issue**, never on the target issue: the intake routes a claimed batch by the one `recipe:<name>` label of its Brewery issue, read from the Brewery's listing, and ignores the target issue's labels and whether it still passes its filter ([ADR 0156](../../adr/0156-a-claimed-order-is-routed-by-its-brewery-issue-s-recipe-label.md)).
  The `foedrum brew` that opens its Brewery issue says so when the target issue carries one, and still does not route by it ([ADR 0336](../../adr/0336-small-rough-edges-of-the-self-brew-trial.md)).
  Until the Brewery issue is open the batch waits unrouted, its routing deadline running, and only people who can label issues in the Brewery choose its recipe over the default.
  Once it is open and listed with no recipe label, `foedrum serve` routes the batch to the Brewery's default recipe as the router, and labels nothing; so does a `foedrum brew` that opens it ([ADR 0449](../../adr/0449-foedrum-serve-routes-a-claimed-order-with-no-recipe-label-to-the-default-recipe.md), [ADR 0370](../../adr/0370-foedrum-brew-runs-the-brewery-s-default-recipe-on-an-issue-with-no-recipe-label.md), [routing](routing.md)).
- **Release** when the batch is cancelled or every pull request it opened is merged or closed: the label goes, a release comment says why, and the ref is deleted if it still names this Brewery, only while it points at the commit that was read (GraphQL `updateRefs` with `beforeOid`, proven against GitHub in an opt-in integration test, [ADR 0050](../../adr/0050-the-intake-of-target-repository-issues.md)).
  The end of each pull request is a recorded event, `pull_request.ended` ([open pull requests](open-pull-requests.md)); what is due follows from it, never from asking the code host.
  A merge closes the target issue, and the release closes its Brewery issue too (`release.order`, before the ref goes); a cancel or a closed pull request leaves both open.
  A Brewery issue a person deleted is gone (GitHub answers 410 and says it was deleted): its close records that instead of failing, so it never holds off the rest of the release.
  A 410 for a repository that turned issues off, or a 404, is not gone: the close fails and is reported on every pass ([ADR 0144](../../adr/0144-a-claimed-target-issue-gets-a-brewery-issue-that-is-its-order.md)).
  The assignee stays, so the release comment of a batch that was not merged ends with "Unassign the issue to make it available again." A silent Brewery's claim is never taken over automatically; a human releases it (delete the ref, unassign the issue).
- **One live batch:** a Brewery issue on tap with a pull request with no recorded end is not ordered again, by `foedrum order` or `foedrum recipe`, as a target issue's held claim refuses it, so a number always reaches its issue's live batch; its line says `foedrum brew <n>` or `foedrum serve` reads the end if there is one, or `foedrum serve` alone for a batch that is not the latest, and otherwise to close the pull request first, and a batch on tap with no pull request, such as an approved plan, can still be ordered again ([ADR 0339](../../adr/0339-an-issue-has-one-live-batch-no-second-batch-while-its-pull-request-is-open.md)).
- **Ordering again** is a person's: `foedrum order <n>` orders a Brewery issue again as `<n>-<k>`, or, for a claimed order's Brewery issue, claims its issue again (won or ours; taken is refused with its holder) and orders it as `<alias>-<n>-<k>`, and `foedrum order <alias>#<n>` does the same only when no Brewery issue of it is alive (none opened, or a person deleted it, [ADR 0329](../../adr/0329-one-number-per-piece-of-work.md)); `foedrum recipe <issue> <recipe> <reason>` of an ended issue orders it the same way and chooses the recipe on the new batch ([ADR 0240](../../adr/0240-order-and-recipe-work-by-the-brewery-issue-on-both-surfaces.md)).
  `decide` refuses it while the issue has a live batch, while a Brewery issue on tap has a pull request with no recorded end, or while its last claim is held or its release not yet applied (`claimStanding`), and records it on `batch.ordered` with `by` and `via`; the intake's own order of a target issue is refused the same way, so the two never order one issue twice ([ADR 0105](../../adr/0105-foedrum-order-orders-an-issue-again-as-a-human-command-recorded-on-batch-ordered.md)).
  A claimed issue ordered again keeps its Brewery issue, which the new batch reopens however it was closed (`order.reopen`, found done while it is open); when a person deleted it, the new batch opens its own ([ADR 0144](../../adr/0144-a-claimed-target-issue-gets-a-brewery-issue-that-is-its-order.md)).
- Orders made in the Brewery and their sub-orders need no claim: nobody else can see them.
  Every branch pushed to a target repository carries the Brewery ([the state branch](../engine/state-branch.md)), so two Breweries never push the same branch.

**Code, order check:** `src/engine/order-changes.ts` (`approvedAt`, `changesSince`, `createOrderCheck`), read by `src/github/order-activity.ts` and run by the driver before each attempt of a claimed order that reads its issue (`changedOrder`); Stuck `order_changed`, answered by `foedrum answer <n> continue|stop` ([ADR 0368](../../adr/0368-an-issue-changed-after-its-approval-asks-the-engineer-whether-to-continue.md))
