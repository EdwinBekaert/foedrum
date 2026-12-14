# 1637. Claude's login source is recorded on step.finished and shown by replay and doctor, and a mismatch stops nothing

Date: 2026-12-08 · Status: Accepted · Amends [0116](0116-the-driver-records-each-attempt-s-session-and-claude-s-report-goes-on-step-finished.md) (the `claude` report holds the login source too) and [0046](0046-only-the-runners-settings-the-init-check-and-a-line-by-line-stream.md) (the init event must carry the source) · Amended by [1657](1657-claude-s-login-source-is-optional-and-replay-and-doctor-say-login-not-recorded.md), [1671a](1671a-replay-and-doctor-do-not-show-claude-s-login.md) and [1671c](1671c-a-brewer-attempt-records-its-agent-and-no-login-source.md) · Builds on [1597](1597-an-agent-is-named-in-models-jsonc-the-brewery-names-the-one-its-brewers-run-on-and-a-usage-limit-waits-for-the-engineer.md)

## Context
Since ADR 1597 a Brewery picks its agent (`claude_sub`, `claude_api`), and `claude_api` adds an `apiKeyHelper` to each attempt's settings.
Which login a run really used is visible only in the `apiKeySource` of claude's first stream message (`apiKeyHelper`, `/login managed key`, `ANTHROPIC_API_KEY`, `none`, …).
Foedrum recorded the model and version from that message and not the source, and claude's session file does not hold it, so the first `claude_api` run could be confirmed only from the attempt's settings file and the Console's usage.
Foedrum handles no billing (ADR 1597): what follows is information for the engineer.

## Decision
- **The source goes on `step.finished`**, in the `claude` report beside `version` and `model`, as claude wrote it.
  The report keeps the rule it had: a blank value leaves the whole report out rather than refusing the ending, and a run that ended before the init, or an interactive session, has none.
- **The init must carry it.** `apiKeySource` is a required string of the init event, as the other fields the runner reads are, and an init without it fails the start check like one without `tools`.
  Every captured init holds it (`test/fixtures/claude-stream/`).
- **`foedrum replay` shows it** after each finished attempt that has a report: `#1 finished: succeeded, login apiKeyHelper`.
  `foedrum status` lists no finished attempt, so it shows none.
- **Doctor's `Agent:` line adds the last run's source** when the event log holds a run: `; last run: login <source>`.
- **A source that does not fit the agent is shown as `(mismatch: <agent> expects <source>)`.**
  The fit rule: an agent whose `settings` name an `apiKeyHelper` expects `apiKeyHelper`, any other agent expects `none`.
  It is judged only when `models.jsonc`, merged over Foedrum's defaults, reads and defines the agent; an agent that file does not define, or a `models.jsonc` that does not load or cannot be read, gets the source and no verdict.
- **Claude's text is a line of its own.** The source is passed through the printable and one-line filters in replay and doctor, so a source holding a line break forges no line.
- **A mismatch stops no attempt and is no problem of doctor's.** The order asked whether it should stop the attempt, and the maintainer decided on 2026-12-08 that it is only shown, in `foedrum replay` and on doctor's `Agent:` line.

## Consequences
- The last run's agent is not recorded, so doctor compares the source with the agent `foedrum.jsonc` names now: right after the engineer switches agents and before a new attempt runs, the line can show a mismatch for the agent that did not run.
  Recording the agent on `step.finished` would end it and is not done here.
- A `claude_api` run that reports `/login managed key`, or a `claude_sub` run that reports `apiKeyHelper`, shows in `foedrum doctor` and `foedrum replay` at once.
- An event log written before this change holds `claude` reports without the source, which the event schema refuses: nothing is published yet, so no reader of the older form is kept (ADR 1597 says the same of its removed events).
  `schemas/event.json` is regenerated.
- A Brewery changes nothing by hand.

## Alternatives considered
- **Stop an attempt whose source does not fit its agent.** The maintainer decided against it: Foedrum handles no billing (ADR 1597), so the engineer reads the line and decides.
- **Leave the source optional in the init and the report.** Nothing is published yet, so a new field is required (ADR 1597 removed its old `claude` key the same way), and a report that could not hold the source would drop the model and the version with it.
- **Record it beside `step.started`'s session.** The init comes after the start, so the finish is the first event that can hold it.
