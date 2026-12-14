# 1192d. A recorded commit is fetched by its full sha into no ref

Date: 2026-12-10 · Status: Accepted · Extends [0137](0137-the-push-its-lookup-and-the-worktree-fetch-run-in-the-clone-again.md) (the worktree manager's fetches run in the clone, one at a time; the fetch of a recorded commit is one more) · Amended by [1192g](1192g-a-proposed-rule-reaches-a-proof-attempt-s-prompt-before-a-person-accepts-it.md)

## Context
An attempt that starts at a commit the state branch recorded needs that commit in the clone. The clone may lack it: the commit was fetched into another machine's clone, or the ref that held it is gone. The worktree manager's `recreate` throws for a commit it cannot resolve, so a caller cannot tell a commit that is gone from a failure of git.

The sha is read back from the state branch, and a fetch from `origin` runs with the engine's credentials.

## Decision
- **`fromCommit(ref, sha)` of the worktree manager** answers `{ kind: 'made', worktree }` or `{ kind: 'gone' }`. It throws for an attempt id that is no path segment, for a `sha` that is no full commit sha (`isCommitSha`, before git runs), and when the worktree of a commit the clone has cannot be added.
- **`cat-file -e <sha>` decides whether the clone has it**, in the clone with no hook or fsmonitor ([ADR 0137](0137-the-push-its-lookup-and-the-worktree-fetch-run-in-the-clone-again.md)), with `GIT_NO_LAZY_FETCH=1`: a managed clone is a partial clone, and without it the look would bring the commit from `origin` by itself, outside the fetch's chain and deadline. Exit 0 is present and exit 1 is missing (a `^{commit}` suffix would make git peel the name as it reads it, and a missing object then ends with exit 128); any other end (killed by the timeout, not a repository) throws, so a failure of git is never taken for a commit that is gone. A commit it has is made into a worktree with no fetch.
- **A missing commit is fetched by its sha from the manager's remote into no ref**: `fetch --quiet --no-auto-maintenance --no-recurse-submodules --end-of-options <remote> <sha>`, with the fetch's deadline, in the same one-at-a-time chain as the manager's other fetches. It names no destination, so it writes no ref, and it has no `--prune`, which prunes the refs of the remote and has nothing to do with one commit.
- **`gone` is the commit still missing after the fetch**, whatever the fetch answered: a remote that refuses a fetch by sha, a commit it no longer holds and a network failure all leave the commit absent, and the caller starts fresh in each. The fetch's own answer is not read.
- **The sha is checked for its shape before it reaches git**, and `--end-of-options` precedes it as well, so a recorded value cannot pass as an option of the fetch (`docs/trust-boundaries.md`).

## Consequences
- `fromCommit` has no caller yet. When a caller resumes from a recorded commit, it gets `gone` as an answer and not as an error, and can start fresh.
- A fetch of a recorded commit that a remote does not allow by sha (`uploadpack.allowReachableSHA1InWant` off) answers `gone`.
- `recreate` is unchanged and still throws for a commit it cannot resolve.

## Alternatives considered
- **Read the fetch's exit code to decide `gone`.** A fetch that failed but left the commit there (another call brought it) would then answer `gone` for a commit that is present; the second `cat-file` is the fact.
- **Fetch in a git directory of Foedrum's own.** [ADR 0137](0137-the-push-its-lookup-and-the-worktree-fetch-run-in-the-clone-again.md) returned the worktree manager's fetch to the clone, where the user's own remote setup (ssh included) applies.
