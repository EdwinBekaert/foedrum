# 2376a. A session id in the event log is one path segment

Date: 2026-12-27 · Status: Accepted · Amends [1600f](1600f-an-agent-that-picks-its-own-session-id-gets-it-recorded-after-the-start.md) (an id is recorded or passed on only when the agent takes it and the event log accepts it)

## Context

A session id an agent gives reaches the event log, names a Hop scout's folder and stands on the command line that resumes the session.
The event log took any string that was not blank, so only each agent's own `takesSessionId` kept a path or an option out.

## Decision

The `id` and `resumes` of `step.started` and the `sessionId` of `attempt.session` are one path segment (`SessionId`, `src/schemas/ids.ts`): 1 to 64 letters, digits, `.`, `_` or `-`, in either case, starting and ending with a letter or digit.
`schemas/event.json` carries the same pattern.

An id an agent gives is used only when the agent takes it and the event log accepts it (`usableSessionId`, `src/brewers/runner.ts`).
Any other is neither recorded nor passed on, and ends as an id the agent refuses does:

- A headless run that gives one is stopped and ends `blocked` on its environment.
- A session with the engineer passes over it and goes on, the runner keeps asking, and its out doc counts.

## Consequences

- claude's UUIDs fit, in either case.
- An agent whose own ids fall outside the rule cannot have them recorded.
- A log or a state branch that holds another id is refused as invalid when it is read.
  Only an edit by hand could make one, since the driver chooses claude's ids and claude is the only agent a setup names.
- An existing Brewery changes nothing by hand.

## Alternatives considered

- **Take the batch and step ids' `PathSafeId`:** it is lower case only, so it refuses an upper-case UUID that claude's check takes.
  Its refusal of Windows device names is not needed, since the folder's name carries a prefix.
- **Take only UUIDs:** an agent that picks its own ids may give another form, and claude's object already holds its own ids to a UUID.
