# 1938. The secret scan reads a renamed file against its old path

Date: 2026-12-18 · Status: Accepted · Amends [0079](0079-the-push-scans-the-batch-s-commits-for-secrets.md) (the scan's diff flags turn renames off)

## Context
The scan of a commit's patch read it with `--no-renames`, so a renamed file showed as one file deleted and one added, and every line of it, even the ones the base already had, read as a new line.
On Brewery batch #352 (issue #1876) a Gauger renamed a test file at 89% similarity, and the scan refused a 32-character hexadecimal value that main's own file held.
The Gauger wrote the value another way to get past the scan, the final taste asked to undo that as an edit the order did not need, and the scan refused the restored value.

## Decision
- The scan's diff flags turn rename detection on (`--find-renames`, git's default similarity) in place of `--no-renames`, for each commit's own patch and for each merge's patch against its last parent.
- A renamed file's patch is then against its old path, so only the lines the rename changed are added lines, and a line it kept is not read again.
- A line the rename adds that looks like a secret is still a finding, and a renamed binary file whose content changed is still refused.
- A finding in a renamed file names the new path, the one the commit publishes: the parser takes it from the `rename to` line, since the halves of the `diff --git` line differ.
- Where git does not detect the rename (the files are too different, or past `diff.renameLimit`), the file is read as one deleted and one added, as before.
- The attempt's scan and the push's scan share the flags, so both take the rule.

## Consequences
- A rename that keeps a value the base had no longer fails the attempt, and the Gauger need not rewrite the value.
- The rule leans on the rename's old path being in the base or in an earlier commit of the range, which the scan has read.
- An existing Brewery has nothing to do: the scan's flags are the engine's own, not a setting of a Brewery or a repository.
- Code: `DIFF` in `src/workspace/branch-push-git.ts`, `scanPatches` in `src/formats/commit-scan.ts`.
