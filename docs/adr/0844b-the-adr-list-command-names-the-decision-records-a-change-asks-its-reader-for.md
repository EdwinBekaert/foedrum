# 0844b. The adr-list command names the decision records a change asks its reader for

Date: 2026-12-20 · Status: Accepted · Amended by [2062b](2062b-a-line-the-change-only-moved-is-no-mutant-candidate-and-the-adr-list-reads-moved-lines-as-the-mutants-step-does.md) and [2194d](2194d-must-read-lists-the-records-a-change-changes-before-the-ones-it-names.md)

## Context
A reviewer of a change reads the decision records it touches, and the review skill finds them by hand: the changed files of `docs/adr/`, the numbers the diff holds, the records that amend or supersede them. Which records a change reaches without naming them, and which it only mentions in a line it moved, was left to each reviewer. The records that no reader could parse went unseen.

A list made from the whole text of the diff was considered and left out: a line git moved names a record without the change deciding anything about it.

## Decision
- **`node scripts/adr-list.ts <full commit id>` prints three sections.** `## Must read` holds the changed record files and each record that a line the change wrote names, by `ADR <id>` or by its file name; `## Index` holds one line for each record that two changed files reach; `## Could not read` holds each record the parser refuses, with its line, and each file name that is more than a file name may be. One line of reading text opens the output, above the sections, so a skill and a lens that pass the output on pass the same words. It tells the reader to read each record under Must read in full, that it may open any record of the index the change needs, and to name every record it read under `Rules read:`.
- **A written line is one git colours so.** The shell fixes the colours of an added line, of the two kinds of moved line, of a file header, of a hunk header and of a context line (`git -c color.diff.*`), whatever the user's settings say, and the core reads only a line that starts with a green `+`. A moved block names no record. The core gives each written line with its file and its line number in the new file (`writtenLines`, which only `listAdrs` calls today), so another reader of written lines can share it.
- **An index line holds the id, the title, the current status and the first sentence of `## Decision`.** The status comes from the forward links of the other records, never from a back clause in the record's own status line. A record that another supersedes whole is left out of the index; one superseded in part stays and says so.
- **A file reaches a record by its path or its file name.** A name counts when it stands whole in the record's text, and two changed files with one file name count once. A changed file name that more than 20 records name tells nothing and counts for none, and a changed record file is no file to reach. The index holds the 40 records that reach most files, in number order, and names the rest it left out. `## Must read` holds at most 40 records, in number order, and names the numbers of the rest it left out.
- **The output holds no line a record wrote.** Control characters, line breaks and runs of spaces in a title, a status, a sentence or a file name become one space, and each piece is cut at 300 characters. A record file name outside letters, digits, `.`, `_` and `-`, one with a line break in it included, is listed under `## Could not read` and never under `## Must read`.
- **The records are read from git at the base commit, and a record the change adds at `HEAD`.** The shell asks git through argument arrays, from the checkout's root, and prints nothing when a git call fails (exit 1); a base that is no full commit id exits 2. A record the change adds is read too, so that one the parser refuses shows under `## Could not read`. The shell lists the folder by path from the repository's root (`--full-tree`), so a run from a subfolder reads the same records and a base without `docs/adr/` lists nothing and is no failure.
- **A record under `## Must read` is not repeated in `## Index`,** and a folder with no record prints the line `No decision records in docs/adr/` above the sections.

## Consequences
- A reviewer and the skill take their reading list from one command, and a record the parser cannot read shows up where the change names it.
- A record a written line names with only its number, without `ADR` before it, is not found.
- A path with a space or a bracket in its name never counts as reached, since the core finds names as words of letters, digits and `./@+-`.
- The index leaves out a record when more than 40 reach the change, so a very wide change shows its 40 most reached records and the numbers of the others.
- The command writes nothing: it changes neither `docs/adr/README.md` nor a record.
