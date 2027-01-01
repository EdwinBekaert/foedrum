# 2400b. A review session takes the agent, setup and tools in force as it starts

Date: 2027-01-01 · Status: Accepted · Amends [2235](2235-serve-takes-over-changed-brewery-files-while-it-runs.md) (a review session takes over a changed agent, `models.jsonc`, `setup` and `tools`)

## Context

A running serve takes changed Brewery files over, but its review sessions were built from the settings it started with.
A changed agent, `models.jsonc`, or `setup` or `tools` of a repository reached reviews only after a restart, and serve said no line that asked for one.

## Decision

- **A review reads them as it starts**: serve hands each review request the settings in force then (`settings`, `src/engine/review-runs.ts`), and the session takes its agent's models and `settings`, and the repository's `setup` and `tools`, from them (`src/cli/serve-review.ts`).
- **A running review keeps what it started with**, as an attempt does.
- **Where a repository lives stays bound at start**, as ADR 2235 says of its `source`, `base`, `alias` and clone.

## Consequences

- An engineer changes the review's model, setup or tools with no restart.
- A small fix's session is still built from the settings serve started with.

## Alternatives considered

- **Say that a restart is needed**: a restart stops every running step, which taking the settings over avoids.
