# 2124c. Only the step the red proof proves starts at a blocked round's commits

Date: 2026-12-22 · Status: Accepted · Amends [2124](2124-a-fix-round-holds-the-blocked-round-s-commits-and-may-ask-for-the-base.md) (which step starts at a blocked round's commits)

## Context
The first bullet of [2124](2124-a-fix-round-holds-the-blocked-round-s-commits-and-may-ask-for-the-base.md)'s decision says that a blocked round's commits are the start of the step its findings go to.
That is wider than what was built: `attemptStart` in `src/engine/task-tree.ts` reads a blocked round's tip only for the step the recipe's first red proof proves, the Gauger's in the default recipes, as [1798d](1798d-a-gauger-round-starts-at-the-latest-code-a-blocked-cellarman-s-tip-included.md) decided.
Every other step a findings route goes to starts at the task tree, which follows only attempts that succeeded, and a rewind.

## Decision
- **Only an attempt at the step the recipe's first red proof proves** starts at the tip of a later round that ended blocked on findings, in every fix round, a batch an open pull request sent back included.
- **An attempt at any other step** that a blocked round's findings go to starts at the task tree, without that round's commits.
- The rest of 2124 stands.

## Consequences
- A recipe whose `findings` route leads to another step than the proven one does not hand that step the blocked round's commits.
- No code changes, and an existing Brewery changes nothing.
- Design: [the red proof](../design/checks/red-proof.md) and [worktrees](../design/engine/worktrees.md).
