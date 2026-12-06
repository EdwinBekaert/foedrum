# 1565. Dry-hop sends a conflict with main to the Blender

Date: 2026-12-06 · Status: Accepted · Amends [1510](1510-dry-hop-polishes-an-order-that-keeps-what-the-code-does.md) (Dry-hop gets the `blend` step, and a conflict at green or on its open pull request goes there)

## Context
ADR 1402 gave Nip and Deep-brew a `blend` step that runs only when a conflict route sends the batch to it, and an `onConflict` route on green and on the open pull request, with rounds of their own.
Dry-hop, which came after it (ADR 1510), has neither: a conflict at green goes along `onFail` to the polish, and a conflict on its open pull request along `onPullRequestFail`, sharing those routes' rounds.
Dry-hop's orders move and rewrite tests across many files, so they conflict often: on 2026-12-06 four of its pull requests conflicted with main within an hour, and one batch stopped at its open pull request after its 2 rounds, on a conflict.
The polish is the wrong step for a conflict: it is told to do the order's list, and it runs on the `strong` level as the Blender does, for a job the Blender does with the fewest changed lines.

## Decision
- **`defaults/recipes/dry-hop.jsonc` gets the `blend` step** right before green, as Nip has it: the brewer `blender`, the level `strong`, effort `moderate`, `onlyWhenSent`.
- **Green and the `openPullRequest` action get `onConflict: { goto: "blend", maxRounds: 3 }`**, as in Nip; `onFail` and `onPullRequestFail` still go to the polish, twice at most, and count only failing checks.
- After the Blender, green and the three Tasters run again, as after any round back (ADR 1402).

## Consequences
- A conflict in a Dry-hop batch costs a Blender attempt, green and the Tasters, not a polish attempt, and no longer uses the failing checks' rounds.
- **An existing Brewery** need do nothing by hand: serve reads Foedrum's default recipes at its start. A Brewery with its own copy of `dry-hop` keeps the old routes until it adds the step and the routes, as ADR 1402 says for Nip.

## Alternatives considered
- **Leave Dry-hop as it is.** Its conflicts would keep stopping batches at the open pull request once the 2 shared rounds are used, as #1553 did.
