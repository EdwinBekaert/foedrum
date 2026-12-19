# 1940. A person's entry records what it waits on, with a `branch` dependency

Date: 2026-12-18 · Status: Accepted · Amends [1266](1266-a-change-under-claude-is-a-person-s-never-a-brewer-s.md) (what a person's entry's issue says: what it waits on, and when it opens) and [0233](0233-a-plan-is-an-out-doc-whose-paths-the-engine-checks-shown-as-one-comment-per-order.md) (the kinds of a dependency: `code`, `release` and `branch`)

## Context
A person's entry waits on brewed sub-orders like any other, but nothing told the Brewmaster to record it: its prose said "it must land in the same pull request as the house rule" and "a person writes it after the guard merges", and both entries of the #1907 mash plan had `"dependencies": []`. The issues Foedrum opened carried no "blocked by" link, and nothing said on which branch to do the work, since a dependency was `code` (after the merge) or `release`.

## Decision
- **A third kind, `branch`.** `Dependency.kind` is `code`, `release` or `branch`: the sub-order is done on the other sub-order's open pull request branch, before it merges. Only a person's entry may use it: `PlanOutDoc` refuses a brewed sub-order's `branch` dependency, at `subOrders[n].dependencies[m].on`, since a brewed sub-order starts from merged code.
- **The Brewmaster records the wait.** Its prompt (version 14) tells it to name in a person's entry's `dependencies` the brewed sub-order it waits on: `code` when the entry comes after the merge, `branch` when it must land in the same pull request. The rule that no other sub-order waits for a person's entry stays.
- **The link is set for every kind**, as for a brewed sub-order, and the entry's issue body gets one line for each wait: `Blocked by #<issue>`, then what to do: start once its pull request has merged (`code`), once its repository has released (`release`), or push to the branch of its pull request, before it merges (`branch`).
- **A person's entry opens after the issues it waits on**, so its body can name their numbers: its issue key is due once theirs are in the ledger, and `order.decomposed` is recorded once every issue is. A brewed sub-order still opens in the plan's order.

## Consequences
- A person picks up an entry in the right order and on the right branch: the issue says which.
- An entry listed before its blocker in the plan gets a higher issue number than that blocker.
- The sibling pull requests' section and the ready set are unchanged: neither reads a person's entry.

## Alternatives considered
- **Open the issue in the plan's order and edit its body once the blocker's number is known.** It needs a new call on the Brewery's issues and an effect of its own for what one opening does.
- **Keep the wait as prose in `why`.** It is what #1907 did: no link, no check.
