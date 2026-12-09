# 1688. An option of a learning list shows the first five sources of a proposal, once each

Date: 2026-12-09 · Status: Accepted · Amends [0908f](0908f-an-option-of-a-learning-list-quotes-the-evidence-of-its-sources.md) (an option quoted the evidence of every source its proposal cites: it now quotes the first five distinct ones, each handover line cut) and [0088](0088-out-doc-text-that-looks-like-a-secret-is-left-out-of-the-pull-request-and-the-status-comment.md) (the status comment reads up to 4,800 characters of an option for secrets, not 1,000)

## Context
A proposal may cite up to 50 sources, so an option that quotes them all reaches about 50,000 characters on `foedrum stuck`.
The status comment cut each option at 200 characters, and a proposal's text and scope can each be 300, so a person saw the evidence least where they needed it.
A proposal that cites one source twice quoted its evidence twice.

## Decision
- `learningQuestion` builds the bound once, so `foedrum stuck`, `foedrum brew` and the status comment show the same option: the proposal's text and scope whole, then the evidence of its first five distinct sources, in the order the proposal cites them, then `and <k> more sources` when there are more.
- A source is the same when its batch, step and attempt are equal; a repeat is shown once, where it is first cited, and counted once.
- Each handover line of a source's evidence is cut at 160 characters, ending in `…`, as a finding's line is, and then quoted, so the quotes close and no escape is split; the receipt counts follow whole. A proposal's text and scope (300 characters each) and five sources of three lines each make one option of about 3,400 characters at most, before escaping.
- `<k>` is the distinct sources the proposal cites minus the sources shown, so a source with no finished attempt, or that the store does not hold, is counted; one more reads `and 1 more source`.
- The status comment cuts an option at 4,000 characters after escaping, not 200, and reads 4,800 characters of it for secrets (0088). The options shown of all its questions share 30,000 characters, so ten options of the largest size are cut at 3,000 each and lose their count; a person reads the rest with `foedrum stuck`.
- Serve's line and the watch board show only the count of questions and `(foedrum stuck)`, as before: they hold none of the evidence.

## Consequences
- The stored option strings, and so the `learnings` input a later list reads, hold the bounded evidence.
- A person who wants the evidence of a sixth source reads the batch it cites.

## Alternatives considered
- **Bound each surface on its own:** the same option would read differently on the terminal and in the comment, and the stored option would stay unbounded.
- **Cap the sources a proposal may cite at five:** a proposal's weight is how many batches cite it (0908e), so the count must stay whole.
