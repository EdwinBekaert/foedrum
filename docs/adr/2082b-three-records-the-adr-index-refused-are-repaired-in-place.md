# 2082b. Three records the ADR index refused are repaired in place, and one it skipped is renamed

Date: 2026-12-22 · Status: Accepted

## Context
The ADR index refused records `0840`, `1981a` and `1981b`, and with them the whole folder.
`1981a` and `1981b` had no `Date: … · Status: …` line on their third line, and the title of `0840` read `840`, not the number of its file.
The status line of `0840` also left out two records whose rule it changes, [1434](1434-a-taster-s-approval-with-a-finding-from-before-the-change-sends-no-round-and-its-mark-opens-the-brewery-issue.md) and [1757](1757-an-approving-round-s-mark-files-its-finding-a-cancel-asks-to-unassign-and-a-claim-holds-back-only-an-issue-it-can-have-made.md).
A fourth record, `818`, was not refused but skipped: a record's file name starts with four digits or more, so the index did not read it and named no problem.
An accepted record is never edited, but the index reads the file itself, so a new record cannot make it readable.

## Decision
- The three refused records are corrected in place, as the order of #2082 asks: the title of `0840`, and the status lines of all three.
- `818` is renamed to [0818](0818-the-change-input-lists-its-files-and-is-cut-only-between-them.md), in its file name and title.
- The context, decision and consequences of all four stay as they were.
- The status line of `0840` names 1434 and 1757 among what it amends: an approving Taster's mark on an unmet item opens no Brewery issue.
- This is for these four records: any other change to an accepted record is still a new record.

## Consequences
- The index reads every record in the folder.
- The "Amended by" part of 0281 names `1981a` once a milestone's last call rebuilds the back links.
- The "Amended by" part of 0331 names `0818` once a milestone's last call rebuilds the back links.
- The "Amended by" parts of 1434 and 1757 name `0840` once a milestone's last call rebuilds the back links.
- Existing Brewery: nothing by hand.

## Alternatives considered
- **A new record that amends the three:** the index would still refuse them.
- **The index accepts the old forms:** a second reading kept for three files.
