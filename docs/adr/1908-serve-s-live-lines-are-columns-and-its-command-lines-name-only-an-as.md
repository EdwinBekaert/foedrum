# 1908. Serve's live lines are columns, and its command lines name only an `--as`

Date: 2026-12-18 · Status: Accepted · Amends [1667](1667-foedrum-serve-keeps-one-live-line-for-each-batch-on-a-terminal.md) (what each live line of serve shows) and [1873](1873-as-names-who-typed-a-command-for-the-user-and-by-records-it.md) (what `by` says on serve's lines) · Amended by [1947](1947-command-replies-and-status-name-only-the-agent-and-the-text-foedrum-outputs-names-no-adr.md) and [1970](1970-serve-s-lines-about-a-batch-show-its-recipe-in-a-column-after-the-batch.md)

## Context
`foedrum serve` drew each batch's live line as `brew` draws its one line: `#362 brewed 4h 12m / fine #9 / 3m 10s / turn 12 / Edit …`.
To learn which issue or pull request a line was about, or what the batch had cost, the maintainer ran `foedrum status` in another terminal, and the parts of each line started at a different column, so the lines could not be read down.
Its lasting line for each command a person typed ended `by <user> as <name> via <surface>`, though a Brewery belongs to one person, so the user and the surface said nothing.

## Decision
- Each of serve's live lines shows, in this order, the Brewery issue, the issue it brews as `foedrum status` names it, its open pull request, the batch total as `foedrum status --watch`'s board gives it (attempts, wall, turns, tokens, denied), the step it is on, and last what that attempt does now; `brewed <time>` goes, and the wall is the time shown.
- The lines are laid out in columns, each as wide as its widest value on the lines drawn, an amount right-aligned so the units line up, a value a batch lacks left blank, and a column no line has left out.
- A line short of room drops its parts from the end: what the attempt does now, then the step, the total, and the pull request and the issue last.
- The total is `totalParts` as `foedrum status` reads it, never a second count: it counts the attempts that ended, so a running attempt's turns show once it ends, and only the wall runs while one runs.
- `foedrum brew`'s one line keeps its form: columns line up only across lines, and it draws one.
- Serve's command lines end with `by <name>` when the command was typed with `--as <name>`, and with nothing when it was not; the events keep recording `by` and `via`, and `foedrum status`, `foedrum stuck` and `foedrum replay` still show them.

## Consequences
- A batch whose first attempt still runs shows no total and no time but its attempt's own; it gets them when that attempt ends.
- The rules are [foedrum brew and the plugin](../design/humans/brew.md)'s and, for the command lines, [one command layer](../design/humans/commands.md)'s.
- An existing Brewery changes nothing by hand: the change is in what serve prints.
