# 2017. An interactive session reads its prompt through one added folder

Date: 2026-12-19 · Status: Accepted · Amends [0222](0222-a-recipe-s-brewer-step-may-be-interactive.md) (where the prompt file sits and how the settings let the session read it: a folder added to the session, not a `Read(//<path>)` rule)

## Context
[ADR 0222](0222-a-recipe-s-brewer-step-may-be-interactive.md) has the runner write an interactive step's whole prompt to `<attempt>.prompt.md` beside the attempt's settings file, outside the worktree, and allow Read of that one file with `Read(//<path>)`.
On a sandboxed level (macOS, Linux, WSL2) the settings also set `permissions.blockReadsOutsideWorkingDirectories` ([ADR 0160](0160-sandboxed-commands-read-only-inside-the-working-directories.md)), and that block refuses a file-tool read outside the working directories whatever the allow rules say: ADR 0160's table has the row, an allow rule for a file outside refused.
So on 19 December the first `foedrum brew <n> --take` session on a live Brewery on Linux could not read its prompt, and the person could not open the folder either: Foedrum starts claude with `--disable-slash-commands`, so `/add-dir` does not exist there.

Measured with claude 2.1.352 and the settings of a real walk-through attempt, the prompt file holding one word to reply with:

| Variant | Result |
|---|---|
| The `Read(//<path>)` rule, as before | refused by the block |
| `--add-dir <the prompt's folder>` | read |
| `permissions.additionalDirectories: [<the prompt's folder>]` in the settings | read |
| The same, with the Read rule removed | read |
| `additionalDirectories` naming the file, not its folder | refused |

Neither route needs the folder in `sandbox.filesystem.allowRead`.

## Decision
- **The prompt sits in a folder of its own**: `<workRoot>/attempt-settings/<batch>/<step>/<attempt>.prompt/prompt.md`, beside the settings file, the system prompt file and the out doc copy, never among them.
  The folder holds nothing but the prompt, since an added folder is also a working directory for sandboxed commands.
- **The settings add that one folder**: `permissions.additionalDirectories: ["<the folder>"]`, written only for an interactive attempt.
  The strict schema allows at most one entry, an absolute path (POSIX, or a drive letter on native Windows, which has no sandbox and needs the folder all the same), and no other folder.
  The step's settings folder is never added: it holds the settings and every other attempt's files.
- **The read block and the sandbox stay as they are**: a read of any other file outside the worktree, the step's settings file included, is still refused.
- **The `Read(//<path>)` rule is dropped, on every platform**: the folder opens the file, so nothing keeps the rule, and its helper goes with it.
  The tools the session gets are unchanged: they come from the brewer's `tools.allow`, as for a headless attempt.
- **The plan makes the folder** when it makes the settings folder, so it exists before the runner writes the prompt in it.
- **A resumed session after a refused out doc** gets the same folder: its settings are written from the same plan, and its first message names the same file.
  `foedrum resume` opens a session with no first message, so it reads no prompt file and its rewritten settings add no folder.
- The headless runs are unchanged: they get their prompt on stdin and add no folder.

## Consequences
- An interactive session reads its prompt with no step from the person, and a Read of any other file outside the worktree is refused.
- The prompt file's path changes; a batch's older settings folder is removed with the batch's settings, as before.

## Alternatives considered
- **`--add-dir` on the command line**: read as well, but the folder would be on the command line of a new and of a resumed session alike, and not in the settings file the schema checks.
- **Add the step's settings folder**: it holds the settings, the system prompt and the out doc copies of every attempt of the step.
- **Keep the Read rule for native Windows**: the folder works there too, so two ways to the same file would stay.
- **Copy the prompt into the worktree**: the session's own tools could change it, and a git-ignored path is the worktree's, not the engine's.
- **Answer Claude Code's workspace-trust question for the person**: it would mean writing Claude Code's own trust record, and the question protects the person ([interactive steps](../design/recipes/interactive-steps.md)).
