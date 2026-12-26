# 1600c. claude's permission rules are made and checked by its own object

Date: 2026-12-26 · Status: Accepted · Amends [1600a](1600a-each-agent-is-one-object-and-claude-is-the-first.md) (the object also has `permissions`), [0046](0046-only-the-runners-settings-the-init-check-and-a-line-by-line-stream.md) (the file `AttemptSettings` is in, and the object's `permissions`, no longer `attemptSettings` itself, adds the always-denied rules), [0062](0062-brewers-never-allow-git-with-no-fixed-subcommand.md), [0082](0082-brewers-never-allow-gh.md) and [0093](0093-brewers-file-tool-rules-are-read-and-edit-rules-scoped-to-the-worktree.md) (the settings file is checked by claude's own rule types, not by those of brewer files), [0151](0151-brewers-write-no-attribution.md) and [0162](0162-sandboxed-commands-read-the-toolchain-folders-of-the-driver-s-path.md) (the file's content, its attribution and toolchain folders included, is built in `src/brewers/claude/settings.ts`), [0087](0087-sandboxed-commands-go-through-the-allow-rules-and-never-see-credentials.md), [0160](0160-sandboxed-commands-read-only-inside-the-working-directories.md) and [0414](0414-attempt-settings-name-no-login-places-the-agent-s-sandbox-hides-the-person-s-logins.md) (the file `AttemptSettings` is in), [0409](0409-a-flight-brews-every-tasting-room-order-on-a-recipe-as-it-ships-or-with-one-brewer-swapped.md) (the scoping of a bare file tool is in `src/brewers/claude/permissions.ts`)

## Context
[ADR 1600a](1600a-each-agent-is-one-object-and-claude-is-the-first.md) made each agent program one object, but claude's permission rules were still built and checked outside it. The check of the settings file, `AttemptSettings` in `src/schemas/attempt-settings.ts`, was built on `BrewerAllowedTool` and `BrewerDeniedTool`, the rule types of brewer files. Those two judge what a person wrote in a brewer file, while the settings file holds what `claude` reads. With one set of types for both, a change to the words of a brewer file's rules would also change what claude's settings file accepts.

## Decision
- **The object makes the rules.** `AgentProgram` gains `permissions(rights)`: from a brewer's allow and deny rules it gives the program's allow rules, deny rules and tool list. `claudeAgent.permissions` scopes each bare file tool to the worktree (ADR 0093), adds the rules every attempt denies, and names the tools the rights name. The settings file of an attempt, the plan's `--tools` and `foedrum resume` take them from it. `src/brewers/claude/settings.ts` builds the file's content around those rules.
- **claude's check is claude's.** The deny rules every attempt has, the scoping of a bare file tool and `AttemptSettings` are in `src/brewers/claude/permissions.ts`. The check judges a rule by types of its own, with its own pattern of a rule and its own table of the tools `claude` consults for a path rule. It imports none of the rule types of brewer files, and a unit test holds it to that.
- **The reading is shared.** Both sides read a rule's tool and specifier, and what a shell rule lets git and `gh` do, through the same functions in `src/schemas/primitives.ts`, so a brewer file and the settings file judge a command alike.

`src/schemas/attempt-settings.ts` keeps what an agent adds to the settings file, as `models.jsonc` wrote it, and which of its `env` names may hold a login.

## Consequences
- The settings file holds the same rules as before and the check refuses the same ones, so a Brewery changes nothing.
- A brewer file and a repository's `tools` are still written in claude's words, and `permissions` takes them as they are.
- The pattern of a rule and the refusal of a path rule `claude` never consults are written twice. A change to what `claude` reads goes in claude's, and one to what a brewer file may say goes in `src/schemas/primitives.ts`.
- The plan, the settings file and `foedrum resume` name `claudeAgent` themselves, so no caller asks another object's `permissions` yet.

## Alternatives considered
- **The check stays in `src/schemas/`, on the brewer files' types:** a change to those types would change what `claude` is given, and a second agent's brewer words would be judged as claude's.
- **A function of claude's beside its object:** a second agent's object would then have no place to make its own rules.
