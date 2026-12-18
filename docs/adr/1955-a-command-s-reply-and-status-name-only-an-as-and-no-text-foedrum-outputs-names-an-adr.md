# 1955. A command's reply and `foedrum status` name only an `--as`, and no text Foedrum outputs names an ADR

Date: 2026-12-18 · Status: Accepted · Amends [1908](1908-serve-s-live-lines-are-columns-and-its-command-lines-name-only-an-as.md) (where the name-only line is used) and [1873](1873-as-names-who-typed-a-command-for-the-user-and-by-records-it.md) (what `by` says where it is shown)

## Context
Serve's screen ends the line of a command with `by <name>` when it was typed with `--as <name>`, and with nothing when it was not ([ADR 1908](1908-serve-s-live-lines-are-columns-and-its-command-lines-name-only-an-as.md)).
The reply of `cancel`, `retry`, `answer`, `skip` and `rewind`, and the lines of `foedrum status`, still said `by <user> as <name> via terminal`: a Brewery belongs to one person, so the user and the surface said nothing there too.
Since the comments of the code name no ADR, the strings still did: serve's lines, stuck reasons, check failures, `foedrum doctor`, the refusals of a recipe and of the configuration, the descriptions of the schemas, the prompts of the brewers, and the commits, pull requests and issues Foedrum writes.
A reader of that text has no record at hand, and the number says nothing of why.

## Decision
- One helper, `who` in `src/cli/status.ts`, writes the by-line, and serve's lines, a command's reply and `foedrum status` all use it: ` by <name>` for a `by` that reads `<user> as <name>`, and nothing for a `by` with no ` as `.
  So a reply reads `#392 cancelled: by foedrum-consultant`, and `foedrum status` reads `cancelled by foedrum-consultant`; a command typed with no `--as` reads `#392 cancelled`.
  The same helper writes the stop of a batch, an approved plan, a closed report and a rank.
- The events keep recording `by` and `via`, and `foedrum replay` shows each event as recorded; a pause says `by <by>` as `foedrum status` did, with no surface.
- No string, template or regular expression of `src/`, and no text of a file of `defaults/` (Markdown included), names an ADR; where the sentence leaned on the number it says the why in plain words.
  `scripts/check-adr-comments.ts` refuses such a line as it refuses a comment, and its refusal says to give the why in plain words.
  The `adr` field of the choice a step makes is gone with its number.
- `scripts/`, `test/` and the Markdown of `docs/` and the ADR files may still name an ADR.

## Consequences
- A line of a person's screen names the one agent that typed for them, or nobody.
- A recorded answer of git that holds a commit message Foedrum wrote changes with that message.
- The reason the sandbox gives for a check that could not start still ends with its record's number, which is built at run time and not found by the check.
