# 1599a. A brewer step may name its agent, which wins over the Brewery's

Date: 2027-01-01 · Status: Accepted · Amends [1597](1597-an-agent-is-named-in-models-jsonc-the-brewery-names-the-one-its-brewers-run-on-and-a-usage-limit-waits-for-the-engineer.md) (`foedrum.jsonc`'s `agent` is the default, not the agent of every brewer step, and doctor's tasted list is each step's agent's), [0419](0419-doctor-lists-the-untasted-models-in-use-and-the-cheaper-levels-a-tasting-could-try.md) (doctor holds each step against the tasted list of its own agent), [0688a](0688a-only-the-named-agent-s-login-reaches-a-brewer.md) (a brewer's login is that of its step's agent, and doctor's login and model traffic lines cover each agent in use), [1671c](1671c-a-brewer-attempt-records-its-agent-and-no-login-source.md) (`step.started` records the step's agent, not always the setup's), [1671d](1671d-replay-and-doctor-name-the-agent-of-an-attempt.md) (doctor's `Agent:` line no longer says every brewer step runs on that agent when a step names another), [1600a](1600a-each-agent-is-one-object-and-claude-is-the-first.md) (a runner picks the agent object by the plan's kind), [1600g](1600g-an-agent-says-whether-it-can-serve-and-what-it-cannot-do.md) (doctor and serve's start ask each agent in use) and [2269c](2269c-a-repository-s-own-folder-is-a-third-place-for-recipes-brewers-and-lenses.md) (a project's recipe may choose which of the Brewery's agent logins its steps run on)

## Context
`models.jsonc` names any number of agents, each with its own models, efforts, login `settings` and tasted list, and `foedrum.jsonc` names one of them for every brewer step (ADR 1597).
An engineer who wants one step on another login or other models has to move all of them.
ADR 1597 left an agent per step out.

## Decision

### The step names it
- **A brewer step takes an optional `agent`**, a name of `models.jsonc`.
  It wins over `foedrum.jsonc`'s `agent`, which stays what a step that names none runs on.
  The field is optional by design: most steps follow the Brewery's switch.
- **The name sits on the recipe step, beside `model` and `effort`**, not in the brewer file, since those two are translated by that agent (ADR 0397).
- **What is no recipe step stays on the Brewery's agent:** a review session, a small fix and the sanitizer.
  A small fix takes the level and effort of its brewer's first step that runs on that agent, else `standard` and `moderate`, since that agent need not translate another agent's.
  The Barkeeper keeps its own `agent` key.

### The agent is picked at each attempt
- The setup holds every agent of the merged `models.jsonc`.
  An attempt's plan takes the step's agent from the recipe as the setup in force has it, so a changed agent counts from the step's next attempt in a running serve (ADR 2235).
- `step.started` records that agent as the session's, and `foedrum resume` opens a session with its models and login settings.
- **It never falls back.** A named agent that `models.jsonc` lacks fails the plan, or `foedrum resume`, and no other login is used in its place.
- A runner picks the agent object by the plan's `kind` at each start.
  `claude` is still the only kind, and `foedrum resume` is still given its object.

### Checked before an attempt starts
- Serve, brew, resume and doctor refuse, one line for each reason, a step of the Brewery's or a default recipe whose agent is not defined or has no model or effort for the step's level or effort.
  The line names the recipe's file, the step, the brewer and the agent.
- A repository's own recipe that names such an agent makes that repository's files broken (ADR 2269g), and serve starts.
  A batch that runs already is not broken by it: its attempt fails with the reason.
- The agents in use are `foedrum.jsonc`'s and those the steps of the Brewery's and default recipes name.
  Doctor and serve's start ask each whether it can serve its levels, and claude's own login when one of them relies on it.

### A repository's recipe may name any agent
Whoever merges into a repository writes its recipes, and they may name any agent of `models.jsonc`, with that agent's login settings.
This is wider than ADR 2269c's promise that a project's recipe reaches no further than a pull request for its own order: a shared login is spent for it.
The name having to exist is the only limit.
An engineer who does not accept that sets `projectFiles` to `false` on the repository's entry, or keeps such an agent out of `models.jsonc`.

### Doctor
- Doctor lists each brewer step of the Brewery's and default recipes with its agent, the model of its level, and whether the default or the recipe named the agent.
- The `Tasting:` line holds each attempt's model against the tasted list of the agent its step names today, else the Brewery's.
- The `Agent:` line names the Brewery's agent, and says that a step which names none runs on it when a step names another.
- Doctor warns of a login in the `env`, and says where the model traffic goes, for each agent in use.

## Consequences
- An existing Brewery need do nothing: a step that names no agent runs as before.
- Switching `foedrum.jsonc`'s `agent` no longer moves a step that names its own.
  A batch Stuck on such a step's usage limit is moved by changing the recipe's step, though the blocked summary only says to switch the agent or wait.
- An agent that only a repository's own recipe names is not among the agents in use: doctor and serve's start neither list its steps nor ask whether it can serve.
- A running serve keeps what it asked of the machine at its start, so a step given a new agent asks no login again.

## Alternatives considered
- **The agent in the brewer file.** The brewer names neither model level nor effort, which the agent translates, and a recipe could then not run one brewer on two agents.
- **A list in `foedrum.jsonc` of agents a repository's recipe may name.** It would hold the wider reach above; the plan allowed any defined agent.
- **A fallback to the Brewery's agent for an undefined name.** It would start an attempt under a login nobody chose.
