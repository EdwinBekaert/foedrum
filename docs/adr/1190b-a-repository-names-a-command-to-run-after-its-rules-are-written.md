# 1190b. A repository names a command to run after its rules are written

Date: 2026-12-10 · Status: Accepted · Extends [0158](0158-a-repository-s-setup-runs-in-the-check-sandbox-with-the-network-kept.md) (a repository's command line runs in the check sandbox with the network kept; `afterRules` is a second such line)

## Context
A repository's rules (its guidance and house-yeast files) are written from text a person accepted. A repository may keep a file that must follow them, such as a generated index, and only its own tool can write it. The engine cannot know that tool, so the repository has to name it.

## Decision
- **`afterRules` is an optional field of a repository in `foedrum.jsonc`**, written as `setup` is: `{ "command", "timeout" }`, the command a line or one per platform, the timeout a duration of at most an hour. A repository without it runs nothing.
- **`runAfterRules(through, afterRules, run)`** (`src/checks/setup.ts`) starts the line in the worktree `run.cwd` it is given, through the platform shell in a Job Object, as `runSetup` does: killed at its own timeout, or ten seconds before the deadline when that is sooner, or when the engine stops. It answers how the line ended, with `unsandboxed` true on native Windows, where no check sandbox holds it.
- **The sandbox is setup's**: the check sandbox with the network kept, on Linux and macOS ([ADR 0158](0158-a-repository-s-setup-runs-in-the-check-sandbox-with-the-network-kept.md)). The line is the repository's own text, and the worktree it runs in holds files from a model's accepted text, so what the line changes is the repository's to review in the pull request before it merges.
- **No caller starts it yet.** What a failing line does to a batch is not decided here.

## Consequences
- An existing Brewery needs nothing: the field is optional. To use it, a Brewery sets `afterRules` by hand in its `foedrum.jsonc`, beside `setup`, and `schemas/foedrum.json` (from `npm run schemas`) lets an editor complete it.
- The line is a shell command from `foedrum.jsonc`, in the same trust row as `setup`: whoever writes the file chooses what runs.

## Alternatives considered
- **A brewer step that runs the command.** A model would run the line with the repository's tools, and could write another command.
- **Reuse `setup` for it.** `setup` runs before a brewer and a check step, and a repository may want a different line after its rules, so the two stay apart.
