# 2292. The Barkeeper's rewind names every repository whose work a person's decision held

Date: 2026-12-25 · Status: Accepted · Amends [2226b](2226b-the-log-keeps-each-decision-of-the-barkeeper-and-what-a-person-decided-stands.md) (the Barkeeper's rewind is also refused when it names no commit for a repository that held work)

## Context

A rewind gives the commit of each repository by name, and a batch can work in several.
The Barkeeper's rewind was checked only for the commits it gave, so it could leave out a repository whose work a person's decision had held.
An attempt that then started there failed, since the rewind named no commit of that repository.
No work was lost.

## Decision

- **A rewind of the Barkeeper names each repository that held work** at the latest decision of a person that refuses going back, and one that leaves such a repository out is refused, naming it and who decided.
- A repository that held no work then may be left out, and a person's rewind may leave out any.

## Consequences

- A batch under way needs no change, and a Brewery changes nothing by hand: the rule reads the work already folded from the log.
- Still open: a rewind that leaves out a repository with no held work is accepted, and an attempt that starts there from the rewind's commits still fails (`taskTreeStart`, `src/engine/task-tree.ts`).
- Code: `commitLacking` in `src/cli/rewind-commits.ts`.
- Design: [what stands](../design/humans/commands.md#what-stands).

## Alternatives considered

- **Refuse any rewind that leaves out a repository the batch ran in.** Where no work was held, no decision of a person is undone, and what stands guards only those.
