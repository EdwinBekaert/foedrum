# 2287c. The change since an earlier tree is read only for the files that are judged

Date: 2026-12-25 · Status: Accepted · Amends [1477](1477-a-later-green-reads-its-change-from-the-tree-an-earlier-green-passed.md) (the uncovered-line check reads the change since the passing tree only for the files the batch changed) and [2280](2280-with-test-first-off-a-mutant-step-s-survivor-round-goes-to-the-first-step-that-ran.md) (the lines of the survivors are found in the change of the batch's files and the survivors' files only)

## Context

A git call of a diff read holds at most 16 MiB of git's output, and `--text` prints a binary file's content, so that a committed `.gitattributes` cannot hide a test.
The range from the tree an earlier green passed, or from the commit the survivors were found at, to the tip holds everything a merge of main brought in between.
Brewery batch 606-1 stopped at green 6, blocked by its environment, on "git wrote more than 16 MiB of output": main had gained a PDF and seven PNG files.
The order measured 16.4 MB from git on that range, 29.0 MB as the process runner counts it, and 0.24 MB for the batch's own diff against main.
`commonChange` keeps only the files the batch itself changed, so what git printed for the others was of no use.
The read that finds the survivors' lines takes the same kind of range, and past the limit it leaves every mutant `notJudged`, which blocks nothing.

## Decision

Both reads name the files they need, through the `paths` of `readDiff`:

- The uncovered-line check reads the change since the earlier green's tree for the files the batch's change leaves in place.
  With no such file it reads nothing, since a read that names no path reads every file.
- The mutant step finds the survivors' lines (`onLinesNow`) in the change of those files and of the survivors' files.

A command line holds only so many paths (Windows' 32,767 characters), so `readDiff` gives many paths to git over several calls, with at most 24,000 characters of them in each (`runsOf`), and joins the files they read.
A call that fails fails the whole read.

`--text` and the 16 MiB limit stay as they are, and the limit holds for each call.

## Consequences

- A merge of main that brought large files between two greens, or between a survivor round and the run after it, no longer stops the green or leaves the survivors unjudged.
- A batch whose own change since its base is past the limit still stops, or leaves its mutants `notJudged`, since that read names no path.
- A read of the change since an earlier tree still fails when what one of its calls prints is past the limit; over several calls it can hold more than 16 MiB in all.
- A survivor's line that went to a file neither the batch changes nor a survivor names counts as gone, and that survivor is not run.
- Existing Brewery: nothing by hand.

## Alternatives considered

- **Raising the limit, or dropping `--text`.** A larger limit is passed by a larger file, and without `--text` a `.gitattributes` could hide a test.
- **Leaving it to `foedrum retry`.** A retry has no passing tree and judges the batch's whole change, so it passes, but each batch that merges such a main after a passing green can stop once.
