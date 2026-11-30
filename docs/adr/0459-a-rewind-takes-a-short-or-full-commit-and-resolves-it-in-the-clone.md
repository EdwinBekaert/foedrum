# 0459. A rewind takes a short or full commit and resolves it in the clone

Date: 2026-11-30 · Status: Accepted · Amends [0025](0025-batch-lifecycle-stuck-reminders-and-rewind.md) (what `foedrum rewind` takes as a commit) and [0254](0254-foedrum-supports-sha-1-repositories.md) (where a rewind's commit is checked against git)

## Context
`foedrum rewind <issue> <step> owner/name=<commit>` took only a full 40-character sha. The commit a person rewinds to comes from a Stuck reason (`the brewer made no commit since b3c7031`), `git log --oneline` or a pull request page, which all show a short hash, so the person first looked the full sha up in the Brewery's clone. A full sha that was mistyped was recorded all the same, and failed only when the task tree was made from it.

## Decision
- A rewind's commit is at least 7 and at most 40 lowercase hex characters; the schema refuses anything else as a command line error.
- Before the rewind is recorded, `resolveRewindCommits` (`src/cli/rewind-commits.ts`) resolves each commit, a full sha too, in its repository's clone with `git rev-parse --verify --end-of-options <commit>^{commit}`, as `foedrum doctor` resolves a base. The clone is the one `serve` finds.
- `batch.rewound` keeps the full sha git answered, so `CommitSha` stays the one check of what an event holds (ADR 0254).
- A commit git does not resolve (unknown or ambiguous), a git that was stopped, and a repository with no clone refuse the rewind: with the repository, the commit and git's first line of reason, or, when the Brewery's files do not name the repository or its clone is not there yet, with the repository and which of the two it is. Nothing is recorded: the commits are resolved before the store opens.

## Consequences
- A short hash from a Stuck reason or a log is typed as it is shown.
- A mistyped commit is refused at the command, not when the task tree is made.
- A rewind needs the clone of each repository it names, which serve has made by then.
- **Migration:** none.

## Alternatives considered
- **Resolve in the decider:** it runs no git and decides against the log, so a git call there would hold the writable store open.
- **Loosen `CommitSha` to take a short sha:** events would then hold a hash that can become ambiguous later.
