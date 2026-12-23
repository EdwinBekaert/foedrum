# 1190f. Repitch writes what a person accepted and its status comment links the pull requests

Date: 2026-12-11 · Status: Accepted; amends [ADR 1190e](1190e-an-engine-action-pushes-the-accepted-changes-and-opens-their-pull-requests.md), whose action it wires · Amended by [1906](1906-serve-gives-the-brewery-a-managed-clone-and-each-learning-branch-a-worktree-of-its-own.md)

## Context
The `writeLearnings` action (ADR 1190e) and the planner (ADR 1190d) exist but no recipe has the step, the driver routes no attempt to the action, and nothing hands it a clone to write to.
A batch of repitch ends on tap with no pull request to follow, so its status comment says there is none, though the action opened one for each destination.

## Decision
- **Repitch ends with the step `{ "action": "writeLearnings" }`, after the cropper's.** It runs no brewer; the batch goes on tap after it with no pull request to follow, as rack's does.
- **The shell gives the clones, and `learningDestinations` makes the destinations.** `ServeShell.learning`, absent where the machine has no such clones, gives the Brewery's clone and each target repository's, each with its own worktrees and its own push, which carries git's credentials. A destination gets only the push of its own clone: the Brewery's is named by the Brewery, a repository's has its base from `origin/<base>`, as its worktrees start, and its `afterRules` from its configuration. Where the shell has none, no action is wired and a writeLearnings step ends having written nothing.
- **`learningPlan` plans over the batch's latest answered list.** It takes the lessons and the accepted numbers of the latest list the batch was taught, the clock's day, and the files each clone holds at its base through the optional `files` the shell's clone gives (none read where it gives none); a batch with no answered list is refused with its name. An attempt is planned once, over the bases and the day as they were at its first plan, since the action plans it at every pass and at its ending, and a base that holds a pushed rule by then would drop that pull request from the ending; a restart of serve plans it again. A repository keeps its rules where its configuration says (`houseYeast`, default in the repository).
- **`withLearning` routes the action beside the others.** An attempt of a `writeLearnings` step goes to the learning action; an effect goes to it when its name is `commit:`, `push:` or `pull_request:` and a repository, which no other action's effect has. Every other attempt and effect goes where it went. `afterRules` runs through the shell's setup runner, which keeps the network ([ADR 1190b](1190b-a-repository-names-a-command-to-run-after-its-rules-are-written.md)), in the checks' environment, without a token variable; on native Windows it has no OS sandbox, as a setup has none, and `foedrum serve` says so at its start for each repository with `afterRules`.
- **The status comment links every pull request the write step opened.** A batch on tap with none to follow lists, under **Pull requests**, each URL its steps' output names in `pullRequests`, and its Done line says the learnings are written, not that there is no pull request; one that opened none still says there is none.

## Consequences
- The shell Foedrum runs on (`serveShell`) gives no learning clones yet, so a real repitch batch writes nothing until a later change opens the worktrees of a clone, writes and commits in them, and reads the files at its base. That is a mechanism of its own, git's clones and credentials, which this change leaves to the seam `ServeShell.learning`.
- A push the secret scan refuses ends the write step blocked on the environment with no `refused` commit and findings, so the answer `allow` of ADR 0420 is not offered and a retry makes the same commit and is refused again: cancel is the only way out. Offering the allow path as an openPullRequest action's refused push does is future work of the action (`src/engine/learning-pull-requests.ts`).
- A Brewery that keeps its own copy of the `repitch` recipe has no write step after its cropper's until it adds `{ "action": "writeLearnings" }` there by hand; a Brewery that uses the default recipe need do nothing.
- A step output with a `pullRequests` list of pull request URLs is read as the learning action's, whatever step wrote it.

## Alternatives considered
- **The learning action routed inside `withRack`:** rack's routing is made for two actions; `withLearning` leaves it as it is.
- **Reading the pull requests of the status comment from the ledger's `pull_request:<repo>` effects:** the renderer reads the folded batch alone, with no ledger, and the step's output holds the same URLs.
