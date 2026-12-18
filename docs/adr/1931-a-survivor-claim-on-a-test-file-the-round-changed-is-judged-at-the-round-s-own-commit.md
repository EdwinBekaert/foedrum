# 1931. A survivor claim on a test file the round changed is judged at the round's own commit

Date: 2026-12-18 · Status: Accepted · Amends [1810](1810-a-survivor-finding-is-answered-by-naming-the-test-file-that-catches-the-mutant.md) (the engine runs a claim at the commit Brett tested: it now runs a file the round changed or added at the round's own commit)

## Context
A Gauger round that answers surviving mutants may add the killing case to a test file that already exists, and claim `fixed` naming that file. The engine judged every claim at the commit Brett tested, where the new case is not: the file survived the mutant, or, for a file the round added, was refused as absent. In batch #386 two attempts claimed this way and every claim stayed open until the attempts ran out.

## Decision
- **A claimed file the round changed or added is judged at the tip of the round's branch.** The engine reads that tip from the Gauger's branch in the clone and compares the file's blob there with the one at Brett's commit: a different or new blob is judged in a scratch tree of the tip, the unmutated run and the mutant run both.
- **Any other file is judged at the commit Brett tested,** as before.
- **The survivor's edit is applied to the source file at the commit the claim is judged at.** A round that changed that line leaves the finding open saying the edit cannot be applied again.
- **When the tip cannot be told** (the attempt has no worktree, git cannot read its branch, or the file at the tip), the claim is judged at Brett's commit, so a failure of git never moves it to a commit nobody read.
- **The test map is read at the commit Brett tested,** so a test area only the round added is not seen.
- A file in neither commit is refused without saying whose commit it is.

## Consequences
- A round that claims costs one more git read for the branch's tip and two for each claim's file (its blob at each commit); a round that claims nothing costs none.
- The unmutated run is made once per commit a round's claims are judged at, so a round with changed and unchanged files may run two baselines.

## Alternatives considered
- **Tell the Gauger a claim names a file as Brett's commit holds it:** the Gauger would answer such a survivor by commit alone, which the red proof of ADR 1897 already judges; a claim on the file it just changed is what the Gauger naturally writes.
