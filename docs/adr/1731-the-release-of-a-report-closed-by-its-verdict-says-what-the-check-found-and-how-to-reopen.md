# 1731. The release of a report closed by its verdict says what the check found and how to reopen it

Date: 2026-12-14 · Status: Accepted · Amends [1730](1730-a-check-of-a-bug-report-that-says-no-stops-with-its-evidence-and-a-person-closes-the-report-or-brews-it-anyway.md) (the release comment and the status line of a close)

## Context
ADR 1730 closes a report by the verdict of its check, and its release comment shows the verdict as a code span and the evidence lines.
A reader of the report sees a word such as `not_reproducible`, not what it means, and nothing says how to undo a close they think wrong.
The evidence is a model's text on a public issue: `plainWithin` shows Markdown, HTML and mentions as text, but leaves a closing keyword before a link to an issue as it is, and the schema's ten lines are no cap for an event that holds none.
Decided with the maintainer on 10 December: the answer `close` comments on the report with the evidence and closes it.

## Decision
- **The comment says it in plain words**, one sentence per verdict ("This looks like a duplicate."), then the evidence lines as the person read them, then "If this is wrong, reopen the issue and say why." as its last line. The verdict stays in the first sentence as a code span.
- **The evidence is cleaned as before and one step more:** a closing keyword before an issue reference (a number, `owner/repo#n`, `GH-n` or a link) is removed from each line before `plainWithin` escapes it, since the escaped `#` would hide a number from the filter but not a link. `unlinked` is not used whole: it removes the `@` of a mention and the `&` of a reference, which `plainWithin` already shows as text, and it skips code spans, which `plainWithin` escapes.
- **At most ten lines of evidence are shown**, the number the check's schema gives, so the comment stays far under GitHub's limit whatever `batch.resumed` recorded.
- **No new release kind.** The release stays `no_pull_request` with `closed` as its overlay: the effects, their keys and their order (comment, Brewery issue, report, ref last, each once through the ledger) are those of ADR 1730, so a serve stopped between them finishes the rest, a report a person reopened is not closed again, and a deleted issue (410) is recorded as gone.
- **The Brewery issue's status line** says the batch closed the report: "closed the report by its verdict `<verdict>`, answered by `<login>` (`<via>`)", with the GitHub login of who answered (ADR 0497). `foedrum status` reads the same.

## Consequences
- The closing-keyword pattern moves to `plain-within.ts`, so `unlinked` and the release read the same one.
