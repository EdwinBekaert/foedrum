# 2306b. The records of one file in an LCOV report join their branches by order

Date: 2026-12-26 · Status: Accepted · Amends [0274](0274-the-red-proof-reads-line-coverage-of-the-change-and-a-test-map-not-test-names.md) (how the branch data of one file's records in an LCOV report is read)

## Context

An LCOV report can hold several records of one file, as when a test run loads a module in more than one copy.
`parseLcov` kept of a line the record with more branches taken, so a branch a test took in one copy could read as not taken.
node's LCOV also leaves out a branch that ran as often as the code around it, so one copy's record can list fewer branches of a line than another's.

## Decision

- **A branch of a line is taken when any record of its file in one LCOV report took it** (`parseLcov` in `src/formats/lcov.ts`).
- **The records' branches are matched by their order on the line**, since LCOV gives a branch no column.
  The line has as many branches as the record that lists the most.
- **A record that ran a line also took each branch at a place past those it lists there.**
  A record with no branch data at all says nothing this way, nor does one of the line of a function it never called, whose blocks V8 does not list.
- **Separate reports merge as before:** of two reports' branches of a line, the count with more taken.

## Consequences

- A record that leaves out a branch before others it lists shifts those after it, so the joined count of that line can be wrong, too high as well as too low.
  Records listing `[taken, not]` and `[not, taken, not]` of one line give 3 of 3, where the truth can be 2 of 3: a branch no test took then reads as taken.
- Two reports that took different halves of a branch still show the higher count, not their union.
- An existing Brewery need do nothing.
- Design: [the red proof](../design/checks/red-proof.md).

## Alternatives considered

- **Keep the count with more taken between records too:** a branch taken only in one copy of a module reads as not taken.
- **Take a record's missing branches as not taken:** a branch node left out because it ran as often as the code around it reads as not taken.
