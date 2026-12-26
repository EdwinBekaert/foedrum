# 1600a. Each agent program is one object, and claude's is the first

Date: 2026-12-26 · Status: Accepted · Amends [0046](0046-only-the-runners-settings-the-init-check-and-a-line-by-line-stream.md) and [1597](1597-an-agent-is-named-in-models-jsonc-the-brewery-names-the-one-its-brewers-run-on-and-a-usage-limit-waits-for-the-engineer.md) (the headless runner's settings, an agent's login values among them, are validated as they are built, and not again as they are written)

## Context
The headless brewer runner held everything it knew about `claude`: its command line, its settings file, its login, the words of a refusal to start and its stream. Another agent program would have needed a second runner, with its own copy of the setup, the retry, the commit count, the secret scan, the quick checks and the lockfile refresh. [ADR 1597](1597-an-agent-is-named-in-models-jsonc-the-brewery-names-the-one-its-brewers-run-on-and-a-usage-limit-waits-for-the-engineer.md) already names an agent in `models.jsonc`, and each block there has a `kind`.

## Decision
An agent is two layers.

- **The program is code.** Each kind of agent has one object (`AgentProgram`, `src/brewers/agent.ts`): its name, the variables its login needs, which refusals on stderr are lasting, `runTask` and `continueTask`, which each give a run's arguments, environment, stdin, settings file and system prompt file, and `read`, which turns a run's output into Foedrum's facts, receipt and progress.
- **The named agent is data.** A block of `models.jsonc` says which kind it is and what the Brewery chose for it: its models, its efforts, its login settings. It holds no command and no code.

One runner drives any object (`src/brewers/runner.ts`). Setup, the retry after a passing failure, the commit count, the secret scan, the checks before the end and the lockfile refresh are the runner's, so no object can leave one out. A retry that resumes and a send-back are both `continueTask`. `claude` is the first object (`src/brewers/claude/agent.ts`).

## Consequences
- A second agent is a new object and a new `kind`, with no second runner.
- Nothing picks an object by `kind` yet: `claude` is the only kind, and the headless runner is always given its object.
- The plan an attempt is given still holds `claude`'s call (model, effort word, tools, session), and `foedrum resume`, interactive steps and `foedrum doctor` still know only `claude`.
- A run's settings are written as its object built them. The runner holds them to no shape, so an object validates its own: `claude`'s are still held to `AttemptSettings` as they are built.
- A send-back writes the settings and system prompt files again before it starts.
- A check's and a setup's environment leave out the variables of `claude`'s login only.

## Alternatives considered
- **A runner per agent**: each would repeat the checks around a run, and one could forget the secret scan.
- **A command template in `models.jsonc`**: a Brewery's file would then decide the command line and its guards, and reading an output format needs code anyway.
