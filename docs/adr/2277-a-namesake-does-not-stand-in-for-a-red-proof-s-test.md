# 2277. A namesake does not stand in for a red proof's test

Date: 2026-12-25 · Status: Accepted · Amends [2222a](2222a-the-red-proof-tells-tests-apart-by-path-and-knows-pytest-xunit-and-node-assertions.md) (an added test whose path the run holds twice counts as killing only where the round wrote) and [2276](2276-the-red-proof-asks-the-run-which-declaration-of-a-name-is-a-test-s.md) (a relative path in a report places a test in another module's file no more, and a file that no longer declares a name declares another test where a removed line declared it)

## Context

ADR 2276 left three ways open for a test of one name to be taken for another in a round a mutant step sent back.
A test's path holds no file, so in node's TAP two top-level tests of one name in two files share one, and the older one's failure on a survivor counted as the kill of the added one.
A relative path in a report placed a test in every file whose path ends with it, another module's included, so a killing test could cover a removed line of a namesake there.
A namesake whose declaration the round removed or renamed, beside a killing test declared where no line shows its name, left the file declaring the name nowhere, and the groups could then take the removed line for the killing test's.

## Decision

The rules in full are the [red proof](../design/checks/red-proof.md)'s.

- **A shared path counts a kill only where the round wrote**: when the run of the round's code holds an added test's path more than once, only a test placed in a file the round added lines to counts as killing by it.
- **A relative path that only ends a file's path stays in its module**: it places a test only in a file of the report's own module, while a path that is the file's whole path from the root places it there as before.
- **A file that declares a name nowhere declares its tests out of sight**: a removed line that declared the name is then a namesake's, and lies in no test of that name.

## Consequences

- A batch under way needs no change, and a Brewery changes nothing by hand.
- Refused, though sound: the kill of an added test of a shared path that the report places nowhere, or in a file the round added no line to.
- Refused, though sound: a removed declaration of a killing test that the round rewrote so that no line of the file shows its name, such as a quoted test turned into a loop's.
- Refused, though sound: a line of a test whose report names it by a relative path that ends the file's path, when the file is not of the report's module.
- Still open: an older namesake in a file the round also added lines to counts for the added one.
- Code: `mayStandIn` and `isItsDeclaration` in `src/checks/red-proof.ts`, `killedSurvivors`'s `counts` and `removedOutside` in `src/checks/mapped-proof.ts`.

## Alternatives considered

- **Put the file into a test's path.** node's TAP places no passing test in a file, so the path of one test would differ between the run of the round's code and a survivor's.
