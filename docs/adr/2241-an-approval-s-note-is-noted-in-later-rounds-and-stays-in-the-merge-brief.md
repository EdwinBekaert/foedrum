# 2241. An approval's note is noted in later rounds and stays in the merge brief

Date: 2026-12-24 · Status: Accepted · Amends [0191](0191-the-step-a-findings-route-goes-back-to-records-a-disposition-for-each-finding.md) (a finding with no disposition reads as noted, not open, when an approval raised it), [0547](0547-a-taster-that-approves-with-only-minor-findings-the-change-introduced-goes-on-with-no-round.md) (a later round does not judge a kept minor again, and the merge brief lists an earlier approval's too) and [1757](1757-an-approving-round-s-mark-files-its-finding-a-cancel-asks-to-unassign-and-a-claim-holds-back-only-an-issue-it-can-have-made.md) (the merge brief's ten lines of a step hold earlier notes too, and give every filed finding its line before any other)

## Context

A finding a Taster only noted on an approval reached the step's next round as `open`, which the engine's text says to judge again, so it was reported again.
In one batch that happened twice, with three notes and then four.
Only fixed, dismissed, pre-existing and ignored findings were held back.

## Decision

- **A later round reads a note as `noted`.**
  A note is a finding of an approving round that no disposition answered and no person ignored.
  An unmet item is never a note and reads `open`.
  A note of a parallel group's child whose group went back for findings reads `open` too: the round back carried it.
  The round's verdict, and for a group's child the batch's path, say what reads as `noted`, so no event and no out doc gains a field.
- **A later round never raises a noted finding again unless a later change made it worse.**
  The engine's fixed text says so for a change, a plan and an audit.
- **A brewer a person rewound to still reads an approval's finding as `open`,** since it is there to act on what the rounds found.
- **The merge brief keeps an earlier note in sight.**
  It lists as `open` a note about what the change brought in from an earlier approving round of a step, while no later round of that step raised it again at the same place by the same lens.
  A note with no file is never the same as another, so no later round replaces it.
  The notes count among the ten findings a step lists: every finding the step files that the brief may name is listed, and the others, the latest round's before the earlier notes, take the room left, the rest counted in its `and <n> more`.
  A security finding is held back as any other line of the brief holds one back.

## Consequences

- A note that a later change fixed, with no round that answered or raised it, stays listed as open, since later rounds are told not to raise it.
- A note a later round raises again because it got worse, at another line or with no file, can be listed twice.
- The notes do not count toward the ten marked findings a step files, and none pushes a filed finding out of the brief's list.
- The pull request's body and the status comment list what they listed before.
- **By hand in an existing Brewery:** nothing.
