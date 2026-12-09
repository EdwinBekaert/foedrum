# 1308c. A Stuck batch recommends the command that resolved its stop most often before

Date: 2026-12-09 · Status: Accepted · Amends [0494](0494-a-stuck-batch-recommends-from-a-fixed-list-of-rules-over-the-facts-foedrum-recorded.md) (its list of rules: this is the second)

## Context
[ADR 1308a](1308a-a-stop-s-fingerprint-is-its-structure-worked-out-on-read-and-the-fold-keeps-each-batch-s-stops.md) gave each stop a fingerprint, and [ADR 1308b](1308b-the-fold-attaches-to-each-stop-the-command-that-resolved-it-and-stop-history-counts-stops-by-fingerprint.md) the command that resolved it and whether it worked.
A person who meets a stop the store has seen before still reads the replay to find what moved it on last time.
This record is the third of the sub-orders of #1308: the recommendation reads what the first two recorded.

## Decision
- **A second rule in `cannotTellText`**, after the rule that retry is not recommended twice: among the retry and rewind commands the stop offers, it names the one whose resolutions of stops with the same fingerprint worked most often, in the place of the line that says Foedrum cannot tell, after the options.
  - The line reads `Foedrum recommends <command>: it resolved a stop like this one and the batch got past it N of M times before.`, with the rewind's step in the command and the rest the option line above it takes: `<owner/name>=<commit>` for the person to fill in, or the repository and the full head recorded at a pull request that failed its checks, since a rewind with the step alone is refused.
  - A rewind to one step and a rewind to another count apart, since they are different commands.
  - M counts the resolutions of that command known to have worked or failed, and N those that worked. A stop still open, and a resolution not yet known, are in neither.
  - A stop with no resolution that worked, or whose command the stop does not offer, keeps the line that says Foedrum cannot tell.
- **Only the resolutions of batches that brewed the recipe of this one when they were resolved count**, since a rewind goes back to a step its recipe has, and the command is refused for a step another recipe lacks: a fingerprint holds the kind of the stop and its step, never a recipe. A batch's recipe can change after its stop, so the fold records the recipe with each resolution.
- **Only retry and rewind** are named, since `worked` is kept for no other command (ADR 1308b), and the others take words the history does not hold.
- **`remediesFor(state, batch)`** in `src/engine/stop-history.ts` counts them for the fingerprint of the batch's latest stop. `foedrum stuck` calls it with the state it prints, and the status comment's `statusDue` with the state it renders from.
- **A tie goes to the command whose resolution the store holds first.** The fold keeps `State.resolved`, the stops that were resolved in the order the log holds their resolutions, and `remediesFor` counts in that order; no timestamp tells it, since a resolution carries none.
- **The step of a rewind is shown on one line**: it is a person's word, possibly typed in a GitHub comment, and reaches the status comment on GitHub. Its schema refuses an unsafe step id when the rewind is recorded, and the text writes it on one line besides, so a step id that got into the log by another way cannot start a line of its own in the comment.

## Consequences
- A stop's recommendation can change when another batch's stop is resolved, so the status comment of a Stuck batch gets one new revision then; revisions are keyed by the digest of their text, so no schema changes.
- No event is new, and nothing is migrated.

## Alternatives considered
- **Rank by the rate N/M:** one rewind that worked once outranks a retry that worked nine times of ten, on one case.
- **Name any command that worked:** `answer`, `recipe` and `lauter` take words the history does not hold, and `worked` is not kept for them.
- **Keep the position on each resolution:** every test of the fold that compares a stop's resolution would change with it.
