# 0688a. Only the named agent's login reaches a brewer

Date: 2026-12-24 · Status: Accepted · Amends [0046](0046-only-the-runners-settings-the-init-check-and-a-line-by-line-stream.md) (a login in the agent's `settings` reaches a brewer, and an API key in the engine's environment does not), [0063](0063-foedrum-serve-its-configuration-and-wiring.md) (the brewer's base environment holds no `ANTHROPIC_*` variable, and the forced variables may hold Claude Code's scrub), [0087](0087-sandboxed-commands-go-through-the-allow-rules-and-never-see-credentials.md) (`brewerBaseEnv` passes no `ANTHROPIC_*` variable to claude, and the scrub is a second layer), [0414](0414-attempt-settings-name-no-login-places-the-agent-s-sandbox-hides-the-person-s-logins.md) (the sandbox hides only the names the agent's `env` sets) and [1597](1597-an-agent-is-named-in-models-jsonc-the-brewery-names-the-one-its-brewers-run-on-and-a-usage-limit-waits-for-the-engineer.md) (no `ANTHROPIC_*` variable of the engine's environment reaches a brewer)

## Context

`brewerBaseEnv` passed every `ANTHROPIC_*` variable of the machine on to claude.
Claude Code's authentication docs (https://code.claude.com/docs/en/authentication) say that in non-interactive mode (`-p`) `ANTHROPIC_API_KEY` is always used when present, ahead of an `apiKeyHelper` and of a subscription's login.
So a key a person exported for their own use paid for every brewer, whatever agent `foedrum.jsonc` names, and nothing said so.

A login that does reach claude, as a variable, is in the environment its commands inherit.
The sandbox hides such a variable by name, and native Windows has no sandbox.

## Decision

- **The brewer's base environment holds no `ANTHROPIC_*` variable**, in any case on Windows.
  It still holds `CLAUDE_CONFIG_DIR` and `CLAUDE_CODE_GIT_BASH_PATH`, so a subscription login works as before.
  This holds for a background attempt, an interactive step and a `foedrum resume` session; check steps and a repository's setup got none before and get none.
- **A brewer's login is its agent's**: the `settings` of the agent in `models.jsonc` that `foedrum.jsonc` names.
  An `apiKeyHelper` is the recommended login: the key is no variable of claude's environment and stands in no file Foedrum writes.
- **A login in the agent's `env`** is any variable it sets but two kinds: `ANTHROPIC_DEFAULT_*_MODEL`, and an `ANTHROPIC_BASE_URL` written as an http or https origin alone, where a lone trailing slash is no path.
  An address with a user, a password, a path, a query or a fragment (a bare `?` or `#` and a backslash among them), one that does not parse and one of another scheme are a login.
  So is every name Foedrum does not know, a harmless one such as `LOG` included: Foedrum cannot tell from a name what its value holds.
  A wrong "login" costs what the scrub changes; a wrong "no login" leaves a key readable by a brewer's commands.
  The rule is `holdsLogin` (`src/schemas/attempt-settings.ts`), and it judges the address as written, since claude's environment holds that text.
- **An agent with a login in its `env` runs with `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1`**, which `serveSetup` adds to the forced variables, so every session of its brewers has it.
  The checks and setups that are given the forced variables have it too; it changes nothing for a command that is not claude.
  An agent's `env` may not set it, as it may set no `CLAUDE_*` name.
- **The sandbox hides exactly the names the agent's `env` sets.**
  `agentKeys` and `isAgentVariable` are gone.
- **`foedrum doctor` says what brewers do not get**: a line names each `ANTHROPIC_*` variable of its environment that is set to something, never its value, and says what a brewer needs of them goes in its agent's `settings` in `models.jsonc`, and, when `ANTHROPIC_MODEL` is one of them, its model in the agent's `models`.
  Its `Model traffic:` line reads `ANTHROPIC_BASE_URL` from the merged settings of the agent in use and names that agent.
  Neither line is a problem or changes the exit code.

### The scrub as a second layer

The sandbox, the owner of what a brewer's commands reach (`docs/trust-boundaries.md`), hides a variable only on the sandboxed level.
The scrub is recorded for what that misses: on native Windows and on the permissions-only level a brewer's commands would inherit a key from the agent's `env`.
That claude strips it is claude's own behaviour, which no test runs.

It clears only the environment.
Without a sandbox a key in `env` stays readable in the attempt's settings file and in `models.jsonc`.
A variable whose name or value claude does not recognise as a credential may stay visible without a sandbox: the docs give no list of what it recognises.

### What else the scrub changes

Documented (https://code.claude.com/docs/en/env-vars, https://code.claude.com/docs/en/settings-reference):

- **Every platform:** it strips credentials, by name or value, from the environment of Bash, most hooks and stdio MCP servers, removes `CLAUDE_CONFIG_DIR` there, and keeps GitHub tokens, `HTTP(S)_PROXY` and `GIT_CONFIG_*`.
  It turns the sandbox's auto-allow off and ignores `sandbox.filesystem.disabled` and `allowNestedUserNamespaces: true`; Foedrum writes `autoAllowBashIfSandboxed: false` already and sets neither of the other two.
- **Linux:** Bash gets a PID namespace of its own, so `ps` and `kill` reach no host process.
- **Linux and WSL2:** it ignores `sandbox.excludedCommands`, which Foedrum does not set, and turns off the default hiding of credential folders; Foedrum blocks reads of the user folders itself (`permissions.blockReadsOutsideWorkingDirectories`).
- **macOS and native Windows:** the docs name nothing of their own, and do not say which hooks are exempt.

Reported by users and not documented (https://github.com/anthropics/claude-code/issues/79813, https://github.com/anthropics/claude-code/issues/51258, https://github.com/Kucze3205/Perpetua/issues/249):

- With the scrub on, sessions start in the default permission mode over `auto` and `bypassPermissions`, in `-p` and interactive runs, while `permissions.allow` still approves tools.
  Nothing was found on `dontAsk`, which a background attempt runs in; the runner's init check ends such an attempt whose mode is another as blocked on the environment.
- On Linux, claude with the scrub on refuses to start without bubblewrap.

## Consequences

- **By hand in an existing Brewery:** a key or a gateway address exported for `serve` moves to the agent's `settings` in `models.jsonc` (an `apiKeyHelper`, or `env`), and the model of an exported `ANTHROPIC_MODEL` to its `models`.
  Until then brewers use what claude's own login gives, and `foedrum doctor` names the variables.
- **Still to do by the engineer**, since no test runs claude:
  1. a run on `claude_sub` with a key exported;
  2. a run on `claude_api` with an `apiKeyHelper`;
  3. a run on an agent with a key in its `env`, which must show that a background attempt starts with the scrub on and keeps the `dontAsk` mode.

### Tests

The tests ADR 0414 names for the agent keys the driver passes now pin the names of the agent's `env`: `test/unit/attempt-settings.test.ts` ("hides from sandboxed commands the login variables of the agent's env"), `test/unit/attempt-plan.test.ts` ("hides from sandboxed commands exactly the names the agent's env sets, none of the driver's base") and `test/unit/resume.test.ts` ("writes the settings again hiding the variables of the agent's env, and none of serve's base").

## Alternatives considered

- **The scrub only for a list of known login names:** a gateway key under a name Foedrum does not know would stay readable by a brewer's commands on native Windows, without a word.
- **The scrub in the attempt's settings file:** the settings schema refuses every `CLAUDE_*` name in `env`, so it would need a second schema; the forced variables reach every session already.
- **Pass the machine's variables when the agent names no login:** which account pays would again follow what a person exported.
