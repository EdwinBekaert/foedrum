# 0841d. A Hop scout's session runs in a folder of its own outside every repository

Date: 2026-12-23 · Status: Accepted · Amends [0029](0029-attempt-worktrees-layout-claims-and-repair.md) (a resumed Hop scout does not run in the worktree of the attempt whose session it continues), [0059](0059-attempt-plans-from-the-brewer-of-the-step.md) and [0465](0465-a-step-input-reads-the-state-branchs-copy-of-an-out-doc-once-its-worktree-is-cleaned.md) (a `step:<id>` input of a Hop scout reads its session's folder in place of a worktree), [0117](0117-a-retry-resumes-the-session-of-the-attempt-before-it-in-that-attempt-s-worktree.md) (a resumed Hop scout runs in that folder) and [0126](0126-foedrum-resume-opens-a-finished-attempt-s-session-in-its-worktree.md) (`foedrum resume` opens a Hop scout's session in that folder)

## Context

A brewer's session runs in its attempt's worktree.
claude tells a session its working folder and what git says there, so a session in a worktree knows the repository, its branch and its commits.
The Hop scout reads web pages, and a page could get it to send on what it was told ([ADR 0841b](0841b-only-the-hop-scout-reaches-the-web-and-it-is-given-the-outside-questions-alone.md)).

## Decision

- **A Hop scout's session runs in `foedrum-scout-<session id>` in the system's temporary folder**, never in a repository's worktree. Its attempt still gets a worktree, recorded in `step.started` as any attempt's is.
- **The folder is named from the session alone**, so a resumed attempt of that session runs there again, and `foedrum resume` makes it again and recreates no worktree.
- **The scout's out doc is written and read there.** A `step:<id>` input of the scout step, or a `group:<group step id>` input, reads it in that folder, and the state branch's copy when the folder no longer holds it.

## Consequences

- claude still tells the session the signed-in account's email ([a session on another machine](../design/recipes/sessions-elsewhere.md)).
- Foedrum does not remove the folder, which holds the scout's out doc.
- Foedrum does not check that the system's temporary folder lies outside every repository.
- An existing Brewery changes nothing by hand.

## Alternatives considered

- **The attempt's worktree, as for every other brewer.** claude would tell a session that reads web pages the repository's branch and commits.
