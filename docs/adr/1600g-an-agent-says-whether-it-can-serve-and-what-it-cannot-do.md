# 1600g. An agent says whether it can serve and what it cannot do

Date: 2026-12-27 · Status: Accepted · Amends [0397](0397-recipe-steps-name-a-model-level-and-an-effort-of-foedrum-s-own-which-models-jsonc-translates-for-the-agent.md) (the effort words are each kind's), [0688a](0688a-only-the-named-agent-s-login-reaches-a-brewer.md) (`loginNames` is claude's, in `src/brewers/claude/kind.ts`), [1597](1597-an-agent-is-named-in-models-jsonc-the-brewery-names-the-one-its-brewers-run-on-and-a-usage-limit-waits-for-the-engineer.md) (the settings shape is each kind's; a limit or a refused key an attempt recorded is told at doctor and serve's start, and refuses neither), [1600a](1600a-each-agent-is-one-object-and-claude-is-the-first.md) and [1600e](1600e-a-session-with-the-engineer-opens-through-the-agent-object.md) (the object answers `canServe` and `cannot` too, and doctor and serve's setup pick it by `kind`)

## Context
Doctor knew only that `claude --version` ran. A claude that was logged out, or an agent that had hit a limit its attempts recorded, was found by the first batch that met it. Which agent runs is meant to stay inside the agent's object, so doctor cannot name claude's commands itself.

## Decision
The agent object (`AgentProgram`, `src/brewers/agent.ts`) has `canServe(model, facts)`, which answers yes or no with a reason, `cannot()`, what the program cannot do, and the optional `modelNote(model)`. Doctor and serve's setup take the object of the block's `kind` and ask `canServe` for each level in use: the recipes' brewer steps and the Barkeeper's, unless it is turned off or runs on another agent. Serve's setup is also `brew`'s, `mash`'s, `lauter`'s, `resume`'s and, for their effects, `recipe`'s and `merged`'s.

- claude says no when it is not installed, when its version did not print, when `claude auth status` exited 1, and when a remembered reason holds for the model. A login that could not be checked, or an agent with an `apiKeyHelper` or a login variable of its own, is no reason: a wrong no stops every batch.
- `claude auth status` runs in the brewers' base environment (`brewerBaseEnv`), within 10 seconds. Only its exit code is read. Nothing it printed reaches doctor's report, serve's log or an event, since it names the account.
- Not installed and exit 1 are required problems and refuse serve's setup with the agent's name and the fix. A check past its deadline, one that cannot start and any other exit give an optional problem, "the login of the agent <name> could not be checked", and serve starts and says it.
- What an attempt recorded is read from the event log by agent name (`rememberedByAgent`): an `outOfTokens` limit and a `refusedKey`. A limit of one model family holds for the levels on that family. It goes once a later attempt of the agent records output tokens: for a family limit, one on a model of that family; for any other, any model. A version and a model are recorded before any reply and clear nothing. It is told with its date and the reset as the agent wrote it, kept on one line, and refuses nothing.
- Doctor lists what the agent cannot do. claude cannot list a login's models, tell the tokens left, be woken by a message, see a 5-hour limit, nor check the model in a session with the engineer or of a helper agent. An entry marked as a right a brewer cannot be held to gives the note `<name> is more open: it cannot <entry>`, which is no problem.
- Doctor names two levels that run on one model and says a Fable model may be billed to usage credits without a question when a step in use runs on it.
- models.jsonc takes each kind's effort words and settings on its own blocks. `claude` is the only kind: the schema of a second one beside it (`modelsConfigWith`) has no caller but a test yet. No kind's settings may set a GitHub token. `loginNames` and `ClaudeEffort` moved to claude's object.

## Consequences
- Doctor and serve's setup run one more command, `claude auth status`, and serve's setup reads the event log read-only.
- An existing Brewery changes nothing in its files. On a machine where claude is not logged in and the agent in use has no login of its own, `serve`, `brew`, `mash`, `lauter` and `resume` no longer start: run `claude auth login`, or give the agent's `settings` its login. `foedrum doctor` names it.
- A running serve keeps what its start was answered: a switch of agent asks no login again and says nothing of what the new agent's attempts recorded.
- The version command and the login check doctor runs are still claude's, whatever the block's `kind`.
- The brewers' sandbox level is still the platform's, whichever agent runs: a second agent with no sandbox is not yet shown as more open than it is.
- The `env` warning of doctor says a key, not a login, since doctor's other lines about a login mean claude's own.

## Alternatives considered
- **A failed login check refuses serve's start**: a slow or broken `claude auth status` would stop every batch for a login that works.
- **Read the 5-hour limit**: [ADR 2118](2118-foedrum-looks-only-for-weekly-usage-windows.md) decided against it, so it is listed under what claude cannot do.
- **Clear a remembered reason by the version and model an attempt recorded**: they come from claude's init, before any reply.
