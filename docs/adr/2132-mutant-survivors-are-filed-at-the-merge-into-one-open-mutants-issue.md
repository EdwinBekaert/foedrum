# 2132. Mutant survivors are filed at the merge, into one open mutants issue

Date: 2026-12-22 · Status: Accepted · Amends [2068](2068-a-blocking-brett-step-whose-send-backs-ran-out-files-a-follow-up-issue-and-the-batch-goes-on.md) (the survivors are filed at the merge, not at the cap, into one open mutants issue per repository that is not labelled to brew)

## Context

A follow-up issue opened at the cap, labelled `foedrum:brew`, asked for tests of code that was not on main, and the intake ordered it at once.
Later rounds of the same batch could still kill a listed survivor, and a cancelled batch left an issue about code that never landed.
Each capped run filed an issue of its own, often for a single test, and each paid a whole batch.

## Decision

- Survivors are filed only once every pull request of the batch merged, once per batch: those no later run killed and no earlier follow-up in the ledger lists. A cancelled batch files none.
- They are added as a section of the batch at the end of the repository's open mutants issue, the one the Brewery's login opened that carries `<!-- foedrum:mutants-issue -->` and is not labelled `foedrum:brew`. The text already there stays.
- A new mutants issue, labelled `enhancement` only, opens when none is open, when the open one would then list more than `subOrderLines` / 50 survivor lines, or when its body would pass what GitHub takes.
- The note on the pull request lists the survivors itself and says they are filed after the merge.

## Consequences

- A person or the consultant labels the mutants issue `foedrum:brew` when it is worth a batch.
- An issue opened before this stays, and its survivors are not filed again.
- Two processes that add to the same issue at the same moment can lose one section, as GitHub takes no conditional write of an issue's body.

## Alternatives considered

- **An issue per batch at the merge:** still a whole batch for a single test.
