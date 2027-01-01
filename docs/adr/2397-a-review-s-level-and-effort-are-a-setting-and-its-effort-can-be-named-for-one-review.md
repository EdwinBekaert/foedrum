# 2397. A review's level and effort are a setting, and its effort can be named for one review

Date: 2027-01-01 · Status: Accepted · Amends [2400b](2400b-a-review-session-takes-the-agent-setup-and-tools-in-force-as-it-starts.md) (a review session takes the `review` key as it starts too)

## Context

A review ran on the first of the levels `strong`, `standard` and `light` that the Brewery's agent names, at effort `moderate` or else `small`.
Changing that meant changing the levels of `models.jsonc`, which also changes every brewer that uses them.
The Barkeeper's session already has its own key in `foedrum.jsonc`.

## Decision

- **One key, `review`, in `foedrum.jsonc`** names an optional model level and effort. What it leaves out is chosen as before.
- **`foedrum review --effort <effort>`** sets the effort of that one review, over the key's.
- **A level or effort the agent does not have is never replaced by another**: doctor and serve's start name one the key names that the Brewery's agent or a backup of it lacks, and the command refuses one `--effort` names that the Brewery's agent lacks. As a review starts, an agent of the chain that lacks the level or the effort named is passed over, and the review fails when none is left.
- **The record of a finished review names the level and effort it ran at**, and `--show` prints them.
- **No rule raises the effort of a large or security-related pull request**: nothing shows yet that today's reviews miss problems on those.

## Consequences

- An engineer changes what reviews cost without changing what any brewer runs on.
- A failed review's record names no level or effort.

## Alternatives considered

- **A level and effort chosen by the size or risk of the pull request**: left until reviews are seen to miss problems there.
