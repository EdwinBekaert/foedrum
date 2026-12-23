# 1970. Serve's lines about a batch show its recipe in a column after the batch

Date: 2026-12-18 · Status: Accepted · Amends [0434](0434-foedrum-serve-prints-a-lasting-line-for-what-a-person-must-know.md) (the lasting lines about a batch lead with its recipe) and [1908](1908-serve-s-live-lines-are-columns-and-its-command-lines-name-only-an-as.md) (the live line has a recipe cell) · Amended by [2005](2005-serve-s-command-lines-lead-as-step-lines-do-and-the-screen-groups-a-batch-s-lines.md)

## Context
A line such as `#396 (foedrum#1955) implement #1 failed (…)` does not say which recipe batch #396 brews. Only the routing line, printed once, named a recipe, so a person reading serve's screen or its log had to look the batch up (#1970).

## Decision
- **The recipe is a column of its own after the batch.** An ended attempt, a stuck batch, an opened, merged or closed pull request, a cleanup and a routed batch each lead with the batch and its recipe.
- **Both cells are padded to the widest of the batches in the state the line is made from**, each followed by two spaces, so the text after them starts in one place on the lines of one tick.
- **A batch with no recipe chosen yet shows `-`.**
- **The recipe is the folded batch's recipe when the line is made.** After `foedrum recipe` or a rewind that changes it, later lines show the new one; lines already printed stay as they were.
- **The live line has the recipe as its own cell after the issue cells**, `-` before one is chosen.
- **The serve log holds the column**, since it writes the printed line.
- **Command lines keep their text.** The order lists step lines only.

## Consequences
- A line tells its recipe without a lookup, on the screen and in the log.
- Widths come from the batches of one state, so they may differ from one tick to the next.
- The routing line says `routed` after the cells and no longer repeats the recipe in words.

## Alternatives considered
- **The recipe the attempt was scheduled under.** It stays old after a recipe change, so a later line would show a recipe the batch no longer brews.
- **Widths kept across ticks.** They would align lines of different ticks, at the cost of state kept in serve for a screen detail.
