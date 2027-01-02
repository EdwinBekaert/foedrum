# 2399b. A small fix takes the agent, setup and tools in force as a try starts

Date: 2027-01-02 · Status: Accepted · Amends [2235](2235-serve-takes-over-changed-brewery-files-while-it-runs.md) (a small fix takes over a changed agent, `models.jsonc`, `setup` and `tools`) and [2400b](2400b-a-review-session-takes-the-agent-setup-and-tools-in-force-as-it-starts.md) (a small fix's session is no longer built from the settings serve started with alone)

## Context

A running serve takes changed Brewery files over, and its review sessions read them as they start (ADR 2400b).
A small fix's session was still built from the settings serve started with, so a changed agent, `models.jsonc`, or `setup` or `tools` of a repository reached fixes only after a restart, with no line that asked for one.

## Decision

- **Each try reads them as it starts**: serve hands the fix request the settings in force then (`settings`, `src/engine/fix-runs.ts`), and the session takes its agent's models and `settings`, and the repository's `setup` and `tools`, from them (`src/cli/serve-fix.ts`).
- **A running try keeps what it started with.**
- **The rest stays bound at start**: where a repository lives, and the fix's brewer file, level, effort and `testChanged` line.

## Consequences

- An engineer changes a fix's model, setup or tools with no restart.
- A changed brewer file, recipe level or repository check still reaches fixes only after a restart.

## Alternatives considered

- **Say that a restart is needed**: a restart stops every running step, which taking the settings over avoids.
