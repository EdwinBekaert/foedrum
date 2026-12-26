# 1600d. A brewer's rules are written in Foedrum's own words

Date: 2026-12-26 · Status: Accepted · Amends [1600c](1600c-claude-s-permission-rules-are-made-and-checked-by-its-own-object.md) (a brewer file and a repository's `tools` are no longer written in claude's words, and `permissions` translates them), [0026](0026-how-a-permission-ceiling-covers-a-rule.md), [0062](0062-brewers-never-allow-git-with-no-fixed-subcommand.md), [0082](0082-brewers-never-allow-gh.md), [0093](0093-brewers-file-tool-rules-are-read-and-edit-rules-scoped-to-the-worktree.md) and [0165](0165-a-brewer-s-tool-rules-read-a-package-manager-s-runner-as-a-wrapper.md) (the rules they speak of are written with these words)

## Context
[ADR 1600c](1600c-claude-s-permission-rules-are-made-and-checked-by-its-own-object.md) gave claude's permission rules to its own object, but a person still wrote them in claude's tool names. A second agent has other tools, so a brewer file in claude's names would hold for claude alone.

## Decision
- **The words.** A rule of a brewer file's `tools.allow` and `tools.deny`, of a repository's `tools` and of `permissionCeiling` is one of `read`, `search`, `find`, `edit`, `write`, `run`, `powershell`, `web-search`, `web-fetch` and `helpers`, optionally with a specifier in brackets that holds what claude's tool takes there.
- **Anything else is refused** when the file loads, with the words it may use. An allow list still says why `Skill` and an MCP tool are never given.
- **claude's object translates.** `claudeAgent.permissions` turns each word into its tool before it scopes the bare file tools and adds the rules every attempt denies:

| claude's tool | Foedrum's word |
|---|---|
| `Read` | `read` |
| `Grep` | `search` |
| `Glob` | `find` |
| `Edit` | `edit` |
| `Write` | `write` |
| `Bash` | `run` |
| `PowerShell` | `powershell` |
| `Task` | `helpers` |
| `WebSearch` | `web-search` |
| `WebFetch` | `web-fetch` |

- **The judgements keep their reach.** A shell rule that reaches git with no fixed subcommand, a push or `gh` is refused as before, `run` read as Bash and `powershell` as PowerShell. A `read` or `edit` path rule is held by the ceiling as `Read` and `Edit` were, and a `write` or `find` path rule is refused with the `edit` or `read` rule to write instead.
- **The system prompt** takes the names of the writing tools from the agent's object.

## What an existing Brewery rewrites
In `foedrum.jsonc`, the ceiling and each repository's `tools`:

```jsonc
// old
"permissionCeiling": ["Bash(npm *)"],
"tools": ["Bash(npm test)", "PowerShell(npm test)"],
// new
"permissionCeiling": ["run(npm *)"],
"tools": ["run(npm test)", "powershell(npm test)"],
```

In each brewer file of its own, `brewers/<name>.md`, the two lists of `tools`:

```jsonc
// old
"allow": ["Read", "Grep", "Glob", "Edit(plan.md)", "Write", "Task", "Bash(git diff*)"],
"deny": ["WebFetch", "WebSearch", "Bash(git push*)", "AskUserQuestion"]
// new
"allow": ["read", "search", "find", "edit(plan.md)", "write", "helpers", "run(git diff*)"],
"deny": ["web-fetch", "web-search", "run(git push*)"]
```

`AskUserQuestion`, `Skill`, an MCP tool, `MultiEdit` and `NotebookEdit` have no word: a line of either list that names one drops it. `AskUserQuestion` is always denied, a session gets no skill and no MCP server, and no brewer file can give its session `MultiEdit` or `NotebookEdit`.

## Consequences
- claude gets the same settings, command and environment from the default brewers as before.
- A Brewery with a brewer file or a `foedrum.jsonc` in claude's words does not load until it is rewritten. There is no second spelling.
- claude's own check of its settings file still reads claude's words, so the reading of a shell rule in `src/schemas/primitives.ts` knows both names of each shell.
- A new word needs its claude tool: the compiler asks for it in claude's table.

## Alternatives considered
- **Both spellings for a while:** nothing old has to keep working before the first publish, and two spellings of one rule would each have to be judged.
- **The words translated where the file loads:** every step after would hold claude's names, and a second agent could not give the words its own tools.
