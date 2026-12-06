# 1390c. A test map read at a full commit is read once

Date: 2026-12-06 · Status: Accepted

## Context
The test map at a commit is asked of git with `ls-tree` and `cat-file` by every reader the driver wires: the survey, the check runner, the tests guard, the red step's test files, the mutants, the push and the start refusal ([git-use](../design/engine/git-use.md)).
One measured run asked 55 times for 4 distinct questions.
A commit's tree never changes, so the answer to a question that names a full sha cannot either.

## Decision
- **`testMaps` keeps what it read at a full commit.** The key is the repository, matched without regard to case as the driver matches it, and the 40-hex commit. The one `mapAt` the driver builds is shared by every reader, so each of them is served from it.
- **Only a map, or no map, is kept.** A read that ended `unreadable` is read again: git may have failed, timed out or been stopped by a signal, and none of these is a property of the commit.
- **Only a full commit is kept.** A branch name (the attempt's tip, read by the step's refusal and its checks) moves, and a short sha is no name the memo can trust.
- **64 entries, the oldest read dropped first.** The memo lives as long as its `testMaps`, the driver's life. The Brewery's own map is read without git and is not kept.

- **Only a read that has ended is shared.** Two readers that ask for one commit while the first read is still running each start git: a read in flight carries its caller's signal, so sharing it would hand one caller another's stop as an `unreadable` answer.

## Consequences
- A repeated question at a full commit runs no git; the reads by branch name still do.
- A wrong answer would reach every check that shares the reader, so a failure is never kept and the key holds the whole sha.
- **Brewery migration:** none: the engine restarted with a pull reads the new rule.
