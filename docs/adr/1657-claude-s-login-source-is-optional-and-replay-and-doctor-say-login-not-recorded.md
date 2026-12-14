# 1657. Claude's login source is optional, and replay and doctor say "login not recorded" without it

Date: 2026-12-08 · Status: Accepted · Amends [1637](1637-claude-s-login-source-is-recorded-on-step-finished-and-shown-by-replay-and-doctor-and-a-mismatch-stops-nothing.md) (the `claude` report's `apiKeySource` is optional) · Amended by [1671a](1671a-replay-and-doctor-do-not-show-claude-s-login.md) and [1671c](1671c-a-brewer-attempt-records-its-agent-and-no-login-source.md)

## Context
ADR 1637 made `apiKeySource` a required field of the `claude` report on `step.finished`, and said an event log written before it would be refused, since nothing is published yet.
The maintainer's own Brewery holds such an event log: its `step.finished` events carry `claude` reports with no `apiKeySource`, and `foedrum serve` stopped at start with `Stored event 44 is invalid ... apiKeySource`.
An event log is never rewritten (ADR 0383 forgets whole batches only), so a Brewery cannot repair it by hand.

## Decision
- **`apiKeySource` is optional in the `claude` report.** A report without it loads; an empty one is still refused.
  The init event still must carry the source (ADR 1637), so every report recorded from now on holds it.
- **`foedrum replay` shows `, login not recorded`** after a finished attempt whose report has no source.
- **Doctor's `Agent:` line ends `; last run: login not recorded`** when the last run's report has no source, and judges no mismatch on it.
- The maintainer decided this on 2026-12-08: it is the one exception, for this field, to CLAUDE.md's rule that no optional field is kept for data written before a change.

## Consequences
- An existing Brewery changes nothing by hand: `foedrum serve` loads its event log again.
- `schemas/event.json` is regenerated.
- A report with no source tells nothing of the login, so doctor's line shows no mismatch until a new run records one.

## Alternatives considered
- **Keep the field required and have the Brewery start a new event log.** It would drop the Brewery's history and its open batches.
- **Fill in a placeholder such as `unknown` when loading.** It would be a second reading of stored events that looks like a source claude named.
