# 0537. A claimed issue's recipe label is copied onto its Brewery issue when it opens

Date: 2026-12-05 · Status: Accepted · Amends [0156](0156-a-claimed-order-is-routed-by-its-brewery-issue-s-recipe-label.md) (the target issue's `recipe:<name>` label is ignored, and is never copied to the Brewery issue), [0336](0336-small-rough-edges-of-the-self-brew-trial.md) (`foedrum brew` no longer says that it does not read a target issue's recipe label) and [0370](0370-foedrum-brew-runs-the-brewery-s-default-recipe-on-an-issue-with-no-recipe-label.md) (the Brewery issue a brew opens routes by the label copied onto it, and to the default only with none)

## Context
A claimed order is routed by the `recipe:<name>` label of its Brewery issue only ([ADR 0156](0156-a-claimed-order-is-routed-by-its-brewery-issue-s-recipe-label.md)).
The issue the batch builds, in the target repository, is where a person labels work for Foedrum, but a `recipe:` label put there was never read: nothing put it on the Brewery issue the driver opens for the claim, so the order went to the default recipe ([ADR 0449](0449-foedrum-serve-routes-a-claimed-order-with-no-recipe-label-to-the-default-recipe.md)), and the Innkeeper asked for a recipe the person had already chosen (foedrum#1349 carried `recipe:nip`; its Brewery issue #95 had none).
ADR 0156 rejected copying the label because the public label would still choose and "two places would hold one choice". The maintainer decided on 2026-12-03 that a person who labels the issue they claim has chosen.

## Decision
- When the driver opens the Brewery issue of a claim (the `order.issue` effect, [ADR 0144](0144-a-claimed-target-issue-gets-a-brewery-issue-that-is-its-order.md)), it reads the labels the target issue carries then, and if exactly one is a `recipe:<name>` label (`recipeLabels`, the prefix in any case), it opens the issue with that label, in the same call (`IssueMarks.openIssue` takes the labels, as `SubIssues.openIssue` does). A crash cannot leave an opened Brewery issue without its label, and the routing reads it as it reads any Brewery issue's label, with no change.
- The issue carries a recipe label from its opening, before the ledger records it as the claim's, which is all that tells it from an order of the Brewery's own (`isBreweryOrder`; the Brewery's login can be in `users`). So the intake orders no Brewery issue while an Ordered claimed batch has no Brewery issue recorded (`claimOpening`, `src/engine/claim-orders.ts`), as an approved plan's sub-issue carries `foedrum:sub-order` from its opening ([ADR 0285](0285-an-approved-plan-becomes-brewery-sub-issues-through-the-ledger.md)). A pass that holds orders the issue at the next poll.
- Two or more `recipe:` labels on the target issue: none is copied, and the Brewery issue's body says which labels clash and that it needs one. The batch is routed as with no label, so the Innkeeper asks, or `foedrum brew` says `carries recipe:a and recipe:b, and none is copied to its Brewery issue` and waits for a label on the Brewery issue.
- No other label of the target issue is copied.
- The label is read when the Brewery issue opens. A `recipe:` label added to the target issue afterwards is not read, and a claim ordered again reuses the earlier Brewery issue and copies nothing: the Brewery issue's labels stay the place to change a recipe, with `foedrum recipe` or a label there.
- `foedrum brew` shares the open effect: after the tick that opens the Brewery issue it reads that issue's recipe label and routes by it, so a claimed issue with one label brews at once, as the label's recipe, with no line that the label is not read.
- A label the Brewery repository lacks is not created by a call of ours: the open names it, as the plan's sub-issues name their `recipe:` label (`openSubIssues`, `src/engine/plan-issues.ts`), and GitHub answers for it. This was not checked against GitHub. A label naming no recipe is refused at routing as any Brewery issue's is.

## Consequences
- The target issue's `recipe:<name>` label chooses the recipe once, at the claim; ADR 0156's "ignored" holds for every later label, and for a Brewery issue that is already open: existing claims need nothing.
- Anyone who can label the target issue before the claim opens chooses a claimed issue's recipe, as ADR 0068 once accepted. The claim is made only for an issue whose intake label a login in `users` added ([ADR 0359](0359-the-intake-takes-an-issue-only-when-someone-in-users-added-its-labels.md)); the recipe label is read when the Brewery issue opens, which can be after the claim, so a label added in between counts.
- A Brewery needs no change: nothing in `foedrum.jsonc` or its repository is new.

## Alternatives considered
- **Read the target issue's labels at routing:** the public label would go on choosing after the claim, in two places, which ADR 0156 left.
- **Add the label to the Brewery issue after it opens, as a second effect:** a crash between the two leaves an order the Innkeeper asks about, and it needs the label created first.
