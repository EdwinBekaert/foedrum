# 1190e. An engine action pushes the accepted changes and opens their pull requests

Date: 2026-12-10 · Status: Accepted

## Context
`planLearningChanges` (ADR 1190d) turns the accepted proposals of a learning list into the files and pull request body of each repository and of the Brewery, and `afterRules` (ADR 1190b) names the command a repository runs over files its rules changed.
Nothing yet writes those files, runs the command, pushes a branch or opens a pull request, and the files are made from a model's accepted text.

## Decision
- **`writeLearnings` is an action the engine runs itself,** as `openPullRequest` and rack's are: a step `{ "action": "writeLearnings" }`, named `write-learnings`, with no `olderThan`. Its code is `learningPullRequestActions` in `src/engine/learning-pull-requests.ts`; it reads the changes through a `plan` function it is given, so the answered list is read in one place.
- **Three effects per destination, found by their key.** The destination is each target repository the changes name, and the Brewery for the change of `brewery`. The effects are the attempt's own, `["<batch>","<step>",<attempt>,"commit:<owner/name>"]`, `push:…` and `pull_request:…`, each due once the one before it is in the ledger. `commit` opens the worktree of the destination's branch at its base, writes the files, runs the repository's `afterRules` in it, and commits everything, the files `afterRules` made too; its result is the commit's sha. `push` and `pull_request` are found on the remote and the code host, as `openPullRequest`'s are: the remote branch at that commit, an open pull request of the branch by the Brewery's own login or one that ended at that commit. A kill between the steps, or a retried attempt whose ledger is empty, never pushes twice or opens two pull requests: the worktree of a branch the remote holds is made at the remote's tip, so the retry commits nothing new and its commit is the one pushed.
- **One branch and one pull request per destination,** the branch named as the other actions name a bottle branch, from the Brewery, the batch and the destination. The push is never by force, and scans the commit from the base's tip for secrets before it pushes (ADR 0079); a finding or a refusal by the remote is recorded as the push's result and the attempt ends blocked on the environment, opening nothing for that destination. A destination whose commit the base holds already (an accepted change equal to what the base has) is recorded as an empty push, as `openPullRequest` does: it pushes nothing and opens nothing, and the ending lists no pull request for it, since the code host refuses a pull request with no commits.
- **A change that leaves its worktree is refused whole.** Before any effect is due, every file path of every change is checked: an empty path, one with a NUL or a colon (a drive letter, an NTFS stream name), an absolute path, one with a `..` part, and one with a part that Windows reads as `.git` (also with trailing dots or spaces, and as its short name `git~1`) refuse every change of the attempt, and the attempt ends failed, not retryable, its reason naming the path; so does a change that names a repository the Brewery lists no destination for. Nothing is written, pushed or opened.
- **A failing `afterRules` pushes nothing.** The `commit` effect throws when the command ends with any other exit code than 0, so the driver tries it again on its next pass, within the attempt's deadline.
- **The ending carries the pull requests.** An attempt ends succeeded with `output.pullRequests`, the URLs the code host answered, an empty list when the list has no change to write.
- **The recipe schema and the loader take the action.** A recipe step of `writeLearnings` loads as a step the engine runs, with no `olderThan`, as rack's actions do.

## Consequences
- The action is not yet reached from the driver's wiring: `defaults/recipes` has no step of it, and `withRack` routes by the effect names of rack's actions only, so a Brewery recipe that names the step loads and its attempt ends succeeded having written nothing. A later change wires the destinations and the worktrees to this code.
- A destination whose `afterRules` fails every pass keeps the pass from reaching the destinations after it, since the driver stops a pass at the first effect that fails; the attempt's deadline ends it.
- The action takes the planner as its `plan` option, so `planLearningChanges` still has no caller in the engine's wiring until that change.

## Alternatives considered
- **One effect that writes, commits, pushes and opens:** a kill between the push and the pull request could not be told from one before the push, and `afterRules` would run again on every retry.
- **A brewer step writes the files:** a model's second copy of what the person accepted could drift from it (ADR 1190d).
- **Record a failing `afterRules` as the effect's result:** the ledger would keep a failure for good, so a later attempt could not run the command again; an exit code is a thrown error as any other effect's failure is.
