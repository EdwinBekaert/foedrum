# 1957. A brewer that takes the testChanged input has its shell allowed exactly that line

Date: 2026-12-18 · Status: Accepted · Amends [0417](0417-the-gauger-and-the-cellarman-read-the-repository-s-testchanged-line-from-where-the-change-starts.md) (the brewers told to run the line may run it), [0026](0026-how-a-permission-ceiling-covers-a-rule.md) (the ceiling covers the `testChanged` line too) and [0242](0242-a-repository-can-name-a-fast-local-test-and-its-pull-request-checks-are-the-full-gate.md) (a `testChanged` line outside the ceiling no longer loads)

## Context
Four default brewers take the `test-changed` input and are told to run it, but their shell allowed only the brewer's own rules and the repository's `tools`, so a line such as `node scripts/test-changed.ts --base {base} --merged {merged}` was refused.
Once it ran inside Claude Code's sandbox, it also reached tests the change does not: the sandbox covers a protected name the checkout lacks (`.mcp.json`, `.bashrc`, `.claude/…`) with a character device, which git lists as untracked, and an untracked path counts as changed.

## Decision
- **One exact rule.** An attempt of a brewer that takes the `test-changed` input is allowed `Bash(<the input's text>)`: the line as the brewer reads it, `{base}` and `{merged}` replaced, never a star and never a wider `node` rule. The session rules list it among the shell commands.
  A resumed attempt reads no inputs again, so its plan makes the line again from the attempt that began its session, the way that attempt's input was made.
  A brewer that does not take the input and a repository with no `testChanged` get no such rule.
- **The line stays within the ceiling.** A `testChanged` line outside `permissionCeiling` is refused at load, on the path of `checks.testChanged`. Each platform's line is checked with a sample commit id for `{base}` and `{merged}`, since a ceiling star never stands for `{` or `}` ([ADR 0026](0026-how-a-permission-ceiling-covers-a-rule.md)).
- **A placeholder is no change.** `affectedByChange` leaves out an untracked path that `lstat` says is a character device, through the `isCharacterDevice` seam of `ChangeOptions`. A tracked path is never asked about.

**Brewery migration:** a Brewery whose `testChanged` is not covered by its `permissionCeiling` must add a rule for it, such as `Bash(node scripts/test-changed.ts *)`, before serve loads this change.

## Consequences
- A brewer is never told to run a line its shell refuses, and the line answers inside the sandbox as by hand.
- A resumed attempt runs the line its session was told too, since its settings carry the rule. The base of a merge that landed between the two attempts could make the line it is allowed differ from the one the session holds; the shell then refuses the old line.
- `foedrum resume`, which a person runs to open a session, writes its settings without the rule today.

## Alternatives considered
- **A `node *` rule, or a star over the script's arguments.** Not taken: it would let the shell run any script.
- **Dropping the input and running the line only before the end.** Not taken: every untested line would cost a send-back round.
