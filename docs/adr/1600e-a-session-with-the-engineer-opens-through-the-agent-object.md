# 1600e. A session with the engineer opens through the agent object

Date: 2026-12-27 · Status: Accepted · Amends [0116](0116-the-driver-records-each-attempt-s-session-and-claude-s-report-goes-on-step-finished.md) (the agent's object finds a kept session), [0222](0222-a-recipe-s-brewer-step-may-be-interactive.md) (the agent's object opens the session, and every kind of agent is asked whether brew runs inside one) and [0259](0259-a-driver-with-neither-as-nor-a-session-is-terminal.md) (the session's id comes from any kind of agent)

## Context
[ADR 1600a](1600a-each-agent-is-one-object-and-claude-is-the-first.md) put a headless run in the agent's object, and left `foedrum resume` and interactive steps knowing only `claude`: its command line in the interactive runner and in resume, its transcript folder in the CLI, and its `CLAUDE_CODE_*` variables read in resume, brew and the driver's owner. A second agent could run a step, but no person could have a session with it.

## Decision
The agent's object (`AgentProgram`, `src/brewers/agent.ts`) does everything a session with the engineer needs.

- `openSession` takes the worktree, model, effort, rights, rules, first message, session, settings file and environment, in Foedrum's words, and gives the command line, environment, settings file and system prompt file. `foedrum brew`'s interactive steps, `foedrum resume` and the takeover of a running batch all open through it.
- `takesSessionId` refuses an id from the event log before it reaches a path or a command line.
- `hasSession` says whether the agent keeps a session on this machine, from the environment, the platform and the disk it is handed.
- `insideSession` says, from a process's variables, whether it runs inside a session of the agent, whether that session keeps the terminal, and its id. `sessionVariables` names those variables.

What asks whether this process runs inside a session asks every kind of agent Foedrum knows (`src/brewers/agents.ts`), not only the one in use: a person may run Foedrum inside any of them. A new window's environment lacks the session variables of every kind. The id that names a driver is still checked as a path segment, whichever agent gave it.

The lines that say how to leave a session name the program from the object.

## Consequences
- claude's command line, settings file and environment of a new, a continued and a refused session are as before.
- A session's tools come from its rights through the object's `permissions`, not from the attempt plan's call.
- A session's settings are written as its object built them: claude's are held to `AttemptSettings` as they are built.
- Some words still name claude: the reason brew opens no session is still keyed `claude-code`, the refusals and resume's lines still say Claude Code, and the rules appended to a session's system prompt still name claude's tools.
- Nothing picks an object by `kind` yet, as ADR 1600a says.

## Alternatives considered
- **Ask only the agent in use whether this runs inside a session**: brew inside another agent's session would try to take a terminal that session keeps.
- **Keep the session variables in the CLI and add each agent's to that list**: every new agent would change the CLI, and the list could miss one.
