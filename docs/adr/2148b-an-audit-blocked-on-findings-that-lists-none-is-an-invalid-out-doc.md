# 2148b. An audit blocked on findings that lists none is an invalid out doc

Date: 2026-12-22 · Status: Accepted · Amends [2124](2124-a-fix-round-holds-the-blocked-round-s-commits-and-may-ask-for-the-base.md) (an audit blocked on findings must list them)

## Context
ADR 2124 has the `audit` out doc list its findings, so a round that dismisses every one, each with a reason, ends `done` with no commit.
The schema still took an audit blocked on `findings` with no list, or an empty one.
Nothing was recorded for a dismissal to match, so the round that rightly dismissed them all had no commit and the batch went Stuck.

## Decision
- An `audit` out doc that is `blocked` with `"blockerKind": "findings"` lists at least one finding, else it is invalid: the attempt fails, retryably, and the audit runs again.
- An audit that is `done`, or `blocked` on anything else, needs no list.

## Consequences
- The refusal follows the out doc schema, not the brewer's name, so it holds for a Brewery's own brewer that writes the `audit` out doc.
- By hand in an existing Brewery: a Brewery that keeps its own `tallyman.md`, or another brewer of its own with the `audit` schema, whose prompt does not ask for `findings` in the frontmatter, takes those lines from `defaults/brewers/tallyman.md`, or its blocked audits fail.
- Code: `AuditOutDoc` in `src/schemas/out-doc.ts`.
- Design: [the out doc](../design/recipes/out-doc.md).
