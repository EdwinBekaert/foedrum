# 1506. A narrowed green compares the named tests of the test files it ran

Date: 2026-12-06 · Status: Accepted · Amends [1477](1477-a-later-green-reads-its-change-from-the-tree-an-earlier-green-passed.md) (a green narrowed to the passing tree compares the Gauger's named tests that live in the test files it ran, and no others)

## Context
ADR 1477 has a green that ran only the tests closest to the change since the passing green's tree compare none of the Gauger's named tests, so the earlier green's record stands.
That record goes stale when a fix round touches a named test.
Green #1 runs the full test and finds every named test; a fix round renames one; green #2 is narrowed, runs that test file and records nothing, so the status comment and the merge brief keep green #1's clean record, where green #2 would have said `Not proven: <old name>` before 1477.
The reverse holds too: a `Not proven` from green #1 is never cleared by a round that fixed the file and a green that ran it.

## Decision
- **A narrowed green compares the named tests of the files it ran.** The files it ran are those its test reports place a test in. A named test lives in the files of the Gauger's commits (from where its first attempt started to the tip it recorded, ADR 0478) that add a line holding its name, so a name added in a file the green ran is compared with the reports of that run, as ADR 0342 compares it.
- **The earlier record stands for the other names.** The green records the names of the files it ran that its reports do not hold, and the names of the earlier record (the latest of the current recipe) that live in no file it ran. A name its run now holds leaves the record, and an empty record clears it.
- **Where it cannot read, the earlier record stands whole.** A report that is unread, looked for in vain or a TRX one, the Gauger's commits that git cannot read or that record no tip, a run whose reports place no named test's file, and a comparison past its limit of work record nothing, as before. A name no added line holds (a regression test the Gauger did not add, or a suite's name before it) lives in no file this reads: its earlier record stands.
- **A green that ran the full `test` compares every name**, as ADR 0342 says.

## Consequences
- A fix round that renames a named test, or fixes one, shows in the status comment and the merge brief after its narrowed green.
- The check step reads the Gauger's diff once more for a narrowed green that passed and has a named test.
- An earlier record keeps at most 10 names and a count of the rest (ADR 0342); the narrowed green keeps the names, and drops the count of the ones it could not name, so a record of more than 10 can lose that count when a narrowed green rewrites it.
- Existing Brewery: nothing by hand.

## Alternatives considered
- **Comparing every name against the narrowed run's reports**: reads every named test in a file it did not run as unreported, the failure ADR 1477 avoided.
- **Keeping the earlier record whole**: leaves a renamed test unsaid and a fixed one said, as today.
- **Finding a name's file from the reports of the full run**: the record keeps names only, and a later green does not rerun the full test.
