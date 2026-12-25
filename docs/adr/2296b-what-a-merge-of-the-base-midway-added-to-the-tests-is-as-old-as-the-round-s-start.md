# 2296b. What a merge of the base midway added to the tests is as old as the round's start

Date: 2026-12-25 · Status: Accepted · Amends [2292e](2292e-a-test-file-a-round-changed-that-its-start-does-not-hold-reads-there-as-empty.md) (a file the start does not hold still reads there as empty, but what a merge midway added to it counts as declared) and [2124b](2124b-a-gauger-round-is-read-without-what-a-merge-of-the-base-brought-in.md) (for an unplaced test's name, what a merge inside the round added to the test files is read too)

## Context

A test a sent-back round's report places at no line is an older one when the files as they were at the round's start declare it.
A round that merged the base midway and then edited a test file got tests in it from the merge that the start does not hold.
A file the merge brought in read there as empty (ADR 2292e), so the older tests in it counted as added, and one that failed on a survivor was credited as the round's kill.

## Decision

- **The lines each merge of the base inside the round added to a test file count as declared at the round's start**, beside the files read there (`withMergeAdditions` in `src/checks/step-commits.ts`).
- Only the merge's own change is read, from the round's commit before it to the merge commit, so a test the round wrote before the merge or after it is still the round's.
- A merge whose change cannot be read whole is read again for the test files alone, listed at the merge.
  When that list or that read fails too, the red proof blocks on its environment.

## Consequences

- A survivor round that merged the base midway is no longer proven by an older test the merge brought.
- A batch under way needs no change, and a Brewery changes nothing by hand.
- Design: [the red proof](../design/checks/red-proof.md).

## Alternatives considered

- **Reading each changed file as the merge commit holds it.** The merge commit also holds what the round wrote before the merge, which would then count as older.
