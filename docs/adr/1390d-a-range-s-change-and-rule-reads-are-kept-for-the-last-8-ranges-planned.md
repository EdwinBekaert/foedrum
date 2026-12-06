# 1390d. A range's change and rule reads are kept for the last 8 ranges planned

Date: 2026-12-06 · Status: Accepted

## Context
The count in `docs/design/engine/git-use.md` shows the change's `log` and `diff`, the house-yeast `diff --name-status` and the `ls-tree` and `cat-file` of `.foedrum/house-yeast/` asked 60 times in one batch.
The Tasters of a parallel group start at one tip, so each of them asks the same range again, four times in one pass of a taste round.
Each of these questions names only full shas, so its answer can never change.

## Decision
- **`createAttemptPlans` keeps what git answered for a range of full shas.** One memo (`remembered`, in `src/brewers/attempt-plans.ts`) holds, per repository and range, the change's `log` and `diff` together, the changed files, and per repository and start the rules' `ls-tree` and `cat-file`. The output git was cut at is kept as `keepCut` returns it, and what a Taster is given from it (the regression tests, the lens's rules) is still made for each plan.
- **The key is the repository's name in lower case and the full shas.** Every start and head of a plan is a commit the batch recorded, never a ref name; a repository is named in any case, as `sameRepo` reads it.
- **The last 8 ranges used are kept, the oldest dropped.** The rules at a start count as a range of their own. The memo lives as long as the driver's plans, so a run's memory does not grow with its batches.
- **A failed read is not kept.** A git failure or a timeout is thrown to every plan that asked at once, and the next plan asks again. Plans that ask together share one read.
- **Not kept:** the ancestry checks (`merge-base --is-ancestor`) and the commits a Cellarman's earlier attempts left out; this order asks for the change and the rules only.

## Consequences
- A group's Tasters at one tip read the change and the rules once: the plans of a taste round start at most one process for each of them.
- A range read again after 8 others were planned asks git again.

## Existing Brewery
Nothing by hand: no Brewery file, setting or behaviour changes.

## Alternatives considered
- **A generic memo over the `Git` port for commands with full shas:** one place would have to know which commands and options are content-addressed (output limits, stdin).
- **A memo per pass:** the same ranges are read again in later steps and rounds, so a per-pass memo would hit less.
- **No bound:** a driver plans every batch it serves, and its memo would grow with each.
