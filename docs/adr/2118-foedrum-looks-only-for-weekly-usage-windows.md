# 2118. Foedrum looks only for weekly usage windows

Date: 2026-12-22 · Status: Accepted · Amends [0091](0091-a-run-out-usage-window-blocks-on-the-environment.md) (the 5-hour window is no longer read), [0206](0206-a-run-out-usage-window-holds-every-brewer-attempt-until-it-reopens.md) (of the documented messages, only the weekly, Opus and Sonnet ones are a usage limit) and [1597](1597-an-agent-is-named-in-models-jsonc-the-brewery-names-the-one-its-brewers-run-on-and-a-usage-limit-waits-for-the-engineer.md) (only a weekly, Opus or Sonnet limit makes the batch Stuck at once)

## Context
ADR 0091 reads four documented messages as a run-out usage window: `session` (the 5-hour window), `weekly`, `Opus` and `Sonnet`.
Claude Code 2.1.312 renamed the 5-hour window's message to "5-hour limit", which the pattern does not match.
The maintainer decided that Foedrum looks only for weekly usage windows.

## Decision
- The runner reads `weekly`, `Opus` and `Sonnet` as a usage limit. `session` leaves the pattern and the `UsageLimit` type, and no "5-hour" form is added.
- A 5-hour hit, by either name, is an ordinary error: the attempt fails, may be retried, and the step's retries apply.
- Spend limits and a too-low credit balance stay as ADR 0129 has them.

## Consequences
- A 5-hour window that stays closed can use up a step's retries, and the batch then goes Stuck with its attempts used up. A person retries it after the reset.
- No stored event holds the limit: an ending's `usageLimit` is not written to the store, so old events read and replay unchanged.
- An existing Brewery changes nothing by hand. A batch already Stuck on a session limit keeps its summary and takes `foedrum retry` as before.
