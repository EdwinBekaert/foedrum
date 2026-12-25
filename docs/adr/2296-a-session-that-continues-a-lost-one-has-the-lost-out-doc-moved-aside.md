# 2296. A session that continues a lost one has the lost out doc moved aside

Date: 2026-12-25 · Status: Accepted · Amends [2256a](2256a-a-stopped-brew-records-its-lauter-session-s-end-before-it-closes.md) (a session that continues the lost one no longer keeps the lost out doc where it can end on it) and [0529](0529-an-attempt-lost-because-its-driver-stopped-counts-against-no-attempt-and-the-next-serve-starts-it-again.md) (the out doc a cut-off interactive session left is not kept for the session that continues it)

## Context

A session that continues a lost one runs in the lost one's worktree, with its out doc still there (ADR 2256a).
When that session ended without writing one, what the lost session left was recorded as its answer, perhaps half-written, though nothing said the person agreed to it.

## Decision

- **Before an interactive session that continues a lost one opens, the lost out doc is renamed to `<out doc>.lost-before-<attempt>` beside it**, the attempt being the one that continues.
  So the session is read by what it writes itself: one that writes nothing fails as `the out doc <file> is missing`.
- The same holds for the copy a runner kept and put back into that worktree.
- The line brew prints names the file where it is now.
- Only a file inside the worktree is moved, and a session whose out doc cannot be moved does not open.
  A rename that fails because another program has the file open is tried again first (`replaceFileSync` in `src/platform/replace-file.ts`).
- A new session, in a worktree of its own, leaves the lost out doc where it is and names it, as before.
- **The `panel` and `walk-through` prompts of `pilot-batch`, `stocktake` and `security-stocktake` say Ctrl+D twice**, as the other lines and prompts that say how to leave `claude` do.

## Consequences

- A person who wants what the lost session wrote reads it from the renamed file.
- The renamed file is untracked and is not the step's own out doc, so the cleanup of an ended batch keeps that worktree, unless the repository ignores the file ([ADR 0081](0081-the-cleanup-ignores-the-steps-own-out-doc.md)).
- A headless retry after a stopped driver keeps the out doc the cut-off run left, as before.
- An existing Brewery need do nothing: no event, field, schema or configuration changes.
  A prompt in a recipe of its own stays as it is.
- Code: `setAsideOutDocFile` in `src/brewers/claude-runner.ts`, called by `src/brewers/interactive-runner.ts`.
- Design: [interactive steps](../design/recipes/interactive-steps.md).

## Alternatives considered

- **Removing the lost out doc.** The person may still want what it holds.
