The text of a claimed issue is scanned for secrets before any attempt reads it

## Today

The brewers read the text of a claimed issue: its title and body by its opener, and each comment by its author. Nothing scans that text for a secret before an attempt reads it and a model repeats it into a prompt, an event or a GitHub comment.

## What to build

- Before every attempt that reads the issue starts (the Innkeeper's included), the engine scans the parts of the text not yet scanned at their last change, with no model, whoever wrote them.
- A part is scanned once per change, and the scan is recorded per target issue.
- What looks like a secret stops the batch on `sanitize`, showing who wrote it, the line and the kind, never the secret's text; the person answers `continue`, `keep` or `stop`. A read error fails closed.
- No secret text reaches an event, the stuck reason, the status comment, serve's line or the state branch.
- `foedrum --help` and the answer hint list the answers `continue|keep|stop`.
- Tests: a held step after a rewind or a manual retry, and a batch held before its first step (the Innkeeper's).
- A decision record says what the scan covers, and the design pages list the labels a held batch gets.
