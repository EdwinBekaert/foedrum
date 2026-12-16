# 1906. Serve gives the Brewery a managed clone and each learning branch a worktree of its own

Date: 2026-12-16 · Status: Accepted · Amends [1190f](1190f-repitch-writes-what-a-person-accepted-and-its-status-comment-links-the-pull-requests.md) (its consequence that `serveShell` gives no learning clones) and [1888](1888-a-stocktake-reads-one-repository-at-one-commit-and-reports-what-a-sceptic-leaves-standing.md) (where serve gives no clone the report is the comment alone: it now gives one)

## Context
`ServeShell.learning` (1190f) was a seam only: `serveShell` set none and nothing implemented `LearningWorktree`, so under `foedrum serve` the writeLearnings step and the stocktake's findings file stopped blocked on their environment.
The Brewery has no `ServeRepository`, so nothing gave it a clone, and the user's own clone of a Brewery checkout is the state branch's, never a place to write a rule.

## Decision
- **The Brewery has a managed clone**, `<workRoot>/<owner>.<name>/clone.git` beside the target clones, made from its repository on GitHub when its first learning branch opens and left alone after. Its base is `main`, which no configuration names.
- **A target repository's learning branches go in the clone its attempt worktrees and its push use** (the user's for `local`, the managed one otherwise), so the commit is in the objects the push scans.
- **Each branch has a worktree of its own**, detached, at `<workRoot>/<owner>.<name>/learning/<branch with / as %>`, outside the attempts and the Brewery orders' folders that the cleanups clear. Every open of a branch fetches the clone's `origin` (pruning, one fetch at a time) and builds the branch again, in the same folder, at the tip the remote holds for it, else at the base's tip: a commit a refused push left, or a tip the remote moved, never lingers, and a retried attempt commits on what the first pushed. Opens of one branch that start together share one build. A folder or registration an earlier run left is replaced. Only a branch Foedrum pushes (`foedrum/` of two or more segments) opens.
- **A write stays in the worktree.** The worktree checks each file again as the action does before any is written, since a commit made there is pushed and the stocktake's file is no plan's change. A file below a folder that is a link out of the worktree is refused before any folder is made, and a file that is a link is replaced, never written through. Hooks and fsmonitor are off, as in every call in a clone.
- **The push is the one the attempts use** (`openBranchPush` on the same clone), which scans every commit from its base and never forces. The stocktake's push scans from the remote tip of `foedrum/audits/stocktake`, or the base when it has none; the writeLearnings push scans from the base's tip, a superset that reads again what an earlier attempt pushed.

## Consequences
- The commit uses the git identity configured on the machine, as the state branch's does; a machine with none fails the step with git's own line.
- A learning worktree is not removed when its batch ends: a cleanup of them is future work. The next open of the same branch replaces the folder.
- `serveShell` gives no `files` for the clones, so a plan reads nothing at the base of a clone (1190f: none read where the clone gives none). The plan runs inside the driver's `due` and `ending`, which are synchronous, and git answers only asynchronously, so reading a base needs the plan to become asynchronous first: future work. Until it is done, a new rule is written without the check that its path exists at the base, and a merge, combine, retire or guidance that a person accepted is left out with the reason that its rule or recipe is not found.
- **What an existing Brewery must do:** nothing in its files. The Brewery's default branch must be `main`, which the clone's base names and no configuration changes. Git's credentials on the machine must reach the Brewery's own repository for a clone and a push, as they already reach the target repositories, and a git identity must be configured.
- A clone's fetch for a learning branch is serialised within the learning worktrees of that clone, not with the attempt worktrees' fetches.
