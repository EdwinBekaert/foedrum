# 2194e. A house-yeast glob of two stars is every file

Date: 2026-12-22 · Status: Accepted · Amends [0845](0845-a-step-can-take-only-the-house-yeast-rules-of-every-file.md) (a rule of every file may also have the glob `**`, not only `**/*`)

## Context

A rule is one of every file when it has no globs and no language, or only the glob `**/*`.
The glob `**` matches the same files, yet a rule scoped to it was not taken by a step set to `"everywhere"`.

## Decision

- A rule with no language whose globs are each `**/*` or `**` is a rule of every file.
- `*` matches the top folder only, so it is not every file.

## Consequences

- A rule scoped to `**` now reaches a step set to `"everywhere"`, within that step's cap, and matches an attempt that changed nothing, as one scoped to `**/*` does.
- It also matches a change that lies only in a folder that starts with a dot.
- An existing Brewery need change nothing; a rule scoped to `**` that should not reach those steps needs narrower globs.

## Alternatives considered

- **Refuse `**` in a rule's globs:** a rule that says what it means would be listed as invalid.
