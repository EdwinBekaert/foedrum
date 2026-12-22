# 0818. The change input lists its files and is cut only between them

Date: 2026-12-20 · Status: Accepted · Amends [0331](0331-a-taster-on-a-diff-reads-the-repository-s-rules-as-its-standard.md) (when a diff Taster judges by the rules as HEAD has them)

## Context
The `change` input, and a later round's `roundChange`, held the commit log and the whole diff, cut mid-file at 256 KiB with one line saying so.
The brewer was not told which files it never saw.
Over 981 kept `change` inputs of 79 batches, 3 batches had a cut change, in 25 attempts, each from many ordinary files and none from one big file.
Test diffs come last, so the cut dropped them: a test-design Taster approved after reading only the visible part, and two mutants runs chose from the code alone.
Leaving out lockfiles, generated files and delete-only hunks would save under 1% of the diff's bytes.

## Decision
- **Every file is listed before the diff**, with the bytes of its part of the diff, and a file the range adds or deletes says so.
  The list comes from `git diff --name-status`, read apart from the diff, so it holds the files past git's own output limit too.
  A file git did not print whole has no size.
- **The diff is cut only between files.** It stops after the last whole file that fits, and a smaller file after that one is left out too.
  The files left out are listed apart, under a line that says they are not shown.
- **The brewers that get the input read the files left out** at HEAD, and say which they judged without the lines the change removed from them: a Taster under `riskLeft`, Brett and the Finers in their out doc's body.
- **The list counts toward the limit.** Lists that alone pass it are cut mid-list, with the line that says the input was cut.
- **The rules as HEAD has them** (0331): a Taster judges by them, and lets them only make its lens stricter, when the input names an instruction file as not shown, does not list every file or was cut.

## Rejected
- **Leaving out lockfiles, generated files or delete-only hunks:** too few bytes to matter.
- **Filling the room with later, smaller files:** the diff would have gaps a reader has to find, for a case met in 3 of 79 batches.
- **Pasting less than the whole change to save tokens:** it needs a real comparison first (#2064).

## Consequences
- A change input within the limit grows by its list, one line per file.
- A brewer that judges a file left out reads it at HEAD, so it cannot see what the change removed from it.
- A Brewery that replaced one of these brewer files keeps its own text, which may still tell its brewer to read the rest of a cut change in the changed files.
