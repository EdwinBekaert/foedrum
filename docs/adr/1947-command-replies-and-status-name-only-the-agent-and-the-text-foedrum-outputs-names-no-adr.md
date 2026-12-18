# 1947. Command replies and status name only the agent, and the text Foedrum outputs names no ADR

Date: 2026-12-18 · Status: Accepted · Amends [1908](1908-serve-s-live-lines-are-columns-and-its-command-lines-name-only-an-as.md) (which places show `by` and `via`) and [1873](1873-as-names-who-typed-a-command-for-the-user-and-by-records-it.md) (what each place that shows `by` says)

## Context
Serve's screen printed only the agent or driver name, but a command's reply (`#392 cancelled: by <person> as foedrum-consultant via terminal`) and `foedrum status` still named the person and the surface, which say nothing in a Brewery that belongs to one person.
Since the code comments were freed of ADR numbers, the strings Foedrum prints, ships to brewers and writes to GitHub still named them, and a reader of that text cannot open a record.

## Decision
- One helper, `byName`, writes the by-line: ` by <name>` for a command typed with `--as <name>`, and nothing otherwise. Serve's lines, a command's reply, and the lines of `foedrum status` (a stop, an approved plan, a cancelled batch, a closed report, the rank text) use it. The events keep recording `by` and `via`, and the event lines of `foedrum replay` still show them; its state lines use the helper like status. A pause keeps naming who paused, and a stopped batch's waiting words name the agent when there is one and the user otherwise: both are a person's own act with no command's reply to match, and they are the only line that says who stopped the batch, where the by-line of a done batch or a stop's reason only repeats what the person typed.
- No text under `src/` (a string, a template or a regular expression) and no text of a `defaults/` file, the Markdown ones included, names an ADR; the guard of `npm run check` refuses it and says to give the why in plain words. Comments were already refused. `scripts/`, `test/` and `docs/` keep their ADR numbers.

## Consequences
- A person who wants to know who typed a command reads the events, not the status line.
- A sentence that leaned on an ADR number says the why itself, so it can drift from the record; the design page that owns the rule is the place to look when it does.
- An existing Brewery changes nothing by hand: the change is in what Foedrum prints.
