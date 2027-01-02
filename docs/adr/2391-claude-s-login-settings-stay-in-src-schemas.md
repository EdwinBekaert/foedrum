# 2391. Claude's login settings stay in src/schemas

Date: 2027-01-02 · Status: Accepted · Amends [1600g](1600g-an-agent-says-whether-it-can-serve-and-what-it-cannot-do.md) (`AgentSettings` and `agentEnv` do not move to claude's object)

## Context
1600g moved `loginNames` and `ClaudeEffort` to claude's object and did not say where `AgentSettings`, the shape of the login settings, and `agentEnv` went.

## Decision
`AgentSettings` and `agentEnv` stay in `src/schemas/attempt-settings.ts`. Claude's object takes `AgentSettings` as its `settings`, and the code outside the object that reads an agent's `env`, the brewer runner, doctor and the Barkeeper's session, reads it from the schema and not from one kind's folder.

## Consequences
- **Migration:** none.
- A second kind of agent whose settings have another shape needs these readers to ask the agent's object.

## Alternatives considered
- **Move both into `src/brewers/claude/`**: the readers outside the object would then import one kind's folder.
