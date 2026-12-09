# 1710. answer and rewind say which lines of a note the brewer will not see

Date: 2026-12-09 · Status: Accepted

## Context
A person's note (`foedrum rewind --note`, `foedrum answer … --note`) is read for secrets line by line before a brewer gets it: a line that looks like a secret, such as a long hexadecimal string, is left out whole ([ADR 0187](0187-a-committing-brewer-s-attempt-is-scanned-for-secrets-when-it-ends-done.md)), and the text is cut at the route input's limit.
The command said nothing about it.
On 2026-12-09 a rewind note for Brewery #262 quoted a 32-character hexadecimal test value; its only line was left out, the Gauger got an empty note, found nothing to do and the batch stopped again.

## Decision
- **The note is recorded as typed.** The command records the same event as before; only its output changes.
- **The command prints a warning after the line that says where the batch is and before the line that says nothing runs it, once it succeeded.** A refused command prints none, as it records nothing. The warning is for `answer` at every stop that takes a note (questions, findings, proposals) and for `rewind`.
- **The warning comes from the reading the brewer gets.** `readNote` (`src/brewers/attempt-plan.ts`) reads a note for its prompt and for the warning, so the two never differ; `noteWarning` (`src/brewers/note-warning.ts`) words what it finds.
- **What it says:** how many lines were left out and that each looks like a secret, and that the brewer will not see them; that the brewer gets no note at all, and to reword it, when no line with words is kept; that the note is too long and was cut, and that the brewer will not see the rest. A note the brewer sees whole prints nothing.
- **It never repeats a line it leaves out,** so the warning does not print the value the filter dropped.

## Consequences
- A person who quotes a value that looks like a secret learns at once that the brewer will not see it, and rewords, instead of finding out from a stopped batch.
- The warning counts lines, not matches in them, and says nothing for a 40-character commit hash, which the reading keeps.
- No event, schema or command option changes. Existing Brewery: nothing by hand.

## Alternatives considered
- **Refuse a note with a line left out.** The order asks that the command still records the note.
- **Filter the note when recording it.** The record would no longer say what the person typed, and the brewer's reading is made at prompt time.
- **Print the left-out line to show what was dropped.** It would repeat the value the filter exists to keep off the output.
