# 2056. The engine gives the design-conformance lens the shared decision records list

Date: 2026-12-20 · Status: Accepted · Amended by [2120b](2120b-a-later-guest-round-s-decision-records-list-starts-at-the-head-reviewed-before.md)

## Context

The design-conformance lens told its Taster to read what the instruction file or the changed code names, "not a tour", and the model chose its records for itself: about two on each of four brewed pull requests measured on 20 December, and two of the eight that applied on the broadest one.
The review skill chooses its records another way, and the maintainer decided that both choose the same way, from one shared core and the same instruction text ([ADR 0844b](0844b-the-adr-list-command-names-the-decision-records-a-change-asks-its-reader-for.md)).
The engine already adds inputs of its own to a step that reviews a diff, the change among them, read with git in the clone.

## Decision

- **A step whose lenses include `diff/design-conformance` is given the list, without naming it.** A Taster of that lens, alone or among several, and a brewer that reads every diff lens, as the Nipper does, get it next to the change input. The text is the core's, as it writes it: the instruction, Must read, the Index, what the caps left out and Could not read. A Stocktaker gets none: it reads the code as it stands and has no change.
- **It is built from the change input's range.** The records are those of `docs/adr/` at the start of the range, with a record the change adds read at its head; the changed paths and the coloured diff are the range's. A retry, a rewind, a later round and a run after a base merge read the list of the whole change, and a rebuild reads it again from the same commits. A brewer with no change input is given the range from where its worktree started to its head.
- **A reader in `src/brewers/` asks git; the core decides.** The folder is about as large as one git call may print, so the records are read in parts that each stay under the runner's output limit. A repository with no `docs/adr/` gets the core's line that says so and the attempt goes on. A read that fails, or a record that is not UTF-8 text, fails the attempt retryably with an error that names the repository. A coloured diff past its limit keeps the lines before the cut.
- **The lens reads the list first.** When a list is among its inputs, the Taster reads every Must read record, opens the Index records the change needs, then reads what the instruction file names as before; a repository without rules goes on as before. `Rules read:` names every record it read, the Must read ones and the Index picks.

## Consequences

The lens no longer depends on which records the model thinks of: the records the change names or reaches are read on every run.
Each design-conformance attempt makes four to six git reads in the clone, and its prompt holds the list, which the core caps at 40 Must read records and 40 Index lines.
An existing Brewery changes nothing in its files; its own copy of the lens keeps its old reading text and still receives the list as an input.
