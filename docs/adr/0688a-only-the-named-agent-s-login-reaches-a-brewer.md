# 0688a. Only the named agent's login reaches a brewer

Date: 2026-12-24 · Status: Accepted · Amends [0046](0046-only-the-runners-settings-the-init-check-and-a-line-by-line-stream.md) (a login in the agent's `settings` reaches a brewer, and an API key in the engine's environment does not), [0063](0063-foedrum-serve-its-configuration-and-wiring.md) (the brewer's base environment holds no `ANTHROPIC_*` variable), [0087](0087-sandboxed-commands-go-through-the-allow-rules-and-never-see-credentials.md) (`brewerBaseEnv` passes no `ANTHROPIC_*` variable to claude), [0414](0414-attempt-settings-name-no-login-places-the-agent-s-sandbox-hides-the-person-s-logins.md) (the sandbox hides only the names the agent's `env` sets) and [1597](1597-an-agent-is-named-in-models-jsonc-the-brewery-names-the-one-its-brewers-run-on-and-a-usage-limit-waits-for-the-engineer.md) (no `ANTHROPIC_*` variable of the engine's environment reaches a brewer)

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
  A wrong "login" costs one optional line of doctor's; a wrong "no login" leaves a readable key without a word.
  The rule is `loginNames` (`src/schemas/attempt-settings.ts`), and it judges the address as written, since claude's environment holds that text.
- **A login in the agent's `env` stays readable by its brewers' commands** where no sandbox runs, on native Windows and on the permissions-only level: in their environment, in the attempt's settings file and in `models.jsonc`.
  Foedrum does not strip it, and does not set Claude Code's `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` (see the alternatives).
- **`foedrum doctor` warns of it**: an optional problem names the agent in use and each name of its `env` that counts as a login, never a value, and points to an `apiKeyHelper`, not just to `settings`, since a key written in `models.jsonc` is committed with the Brewery.
  It warns on every isolation level, since the committed key does not depend on the level.
- **The sandbox hides exactly the names the agent's `env` sets.**
  `agentKeys` and `isAgentVariable` are gone.
- **`foedrum doctor` says what brewers do not get**: a line names each `ANTHROPIC_*` variable of its environment that is set to something, never its value, and says a login goes in an `apiKeyHelper` in the agent's `settings` in `models.jsonc`, anything else a brewer needs of them in the `env` there, and, when `ANTHROPIC_MODEL` is one of them, its model in the agent's `models`.
  Its `Model traffic:` line reads `ANTHROPIC_BASE_URL` from the merged settings of the agent in use and names that agent.
  Neither line is a problem, and none of the three changes the exit code.

## Consequences

- **By hand in an existing Brewery:** a key or a gateway address exported for `serve` moves to the agent's `settings` in `models.jsonc` (a key through an `apiKeyHelper`, an address in `env`), and the model of an exported `ANTHROPIC_MODEL` to its `models`.
  Until then brewers use what claude's own login gives, and `foedrum doctor` names the variables.
  An agent with a key in its `env` keeps working; `foedrum doctor` names it until the key moves to an `apiKeyHelper`.
- A harmless variable in `env`, or a gateway address with a path, keeps doctor's optional problem.
- **Still to do by the engineer**, since no test runs claude:
  1. a run on `claude_sub` with a key exported;
  2. a run on `claude_api` with an `apiKeyHelper`.

### Tests

The tests ADR 0414 names for the agent keys the driver passes now pin the names of the agent's `env`: `test/unit/attempt-settings.test.ts` ("hides from sandboxed commands the login variables of the agent's env"), `test/unit/attempt-plan.test.ts` ("hides from sandboxed commands exactly the names the agent's env sets, none of the driver's base") and `test/unit/resume.test.ts` ("writes the settings again hiding the variables of the agent's env, and none of serve's base").

## Alternatives considered

- **Claude Code's scrub, `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1`, for an agent with a login in its `env`:** it strips credentials from the environment of claude's commands (https://code.claude.com/docs/en/env-vars).
  A real run with claude 2.1.357 showed that claude then forces the permission mode `default` instead of `dontAsk`, also with `--allowedTools`, so the runner's init check would end every background step blocked on the environment.
  The same run left empty files in the home folder, such as a `.bash_profile`.
  It would also have cleared only the environment, not the settings file or `models.jsonc`.
- **Doctor's line only for a list of known login names:** a gateway key under a name Foedrum does not know would stay readable without a word.
- **Pass the machine's variables when the agent names no login:** which account pays would again follow what a person exported.
