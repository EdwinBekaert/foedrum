# 2333c. The engine cuts the environment an agent reports

Date: 2026-12-27 · Status: Accepted · Amends [1600b](1600b-a-step-whose-model-differs-from-the-one-asked-for-stops.md) (the environment is one of the agent's texts the engine reads for a secret and cuts) and [0047](0047-the-claude-brewer-runner-its-stream-endings-and-progress.md) (the whole environment text is cut, so less than 200 characters of a refused start's last stderr line are shown)

## Context

What an agent says about a session that was not set up reached the Stuck summary at any length: `settleAttempt` only replaced its line breaks.
The cut and the reading for a secret were left to each agent's reader.
claude's reader did both for most of these texts and neither for a mismatched init, and another agent's reader may do neither.

## Decision

- **`settleAttempt` passes the environment through `agentText`** (`src/engine/brewer-runner.ts`), as it does the agent's other texts: one line, replaced whole when it looks like a secret, and then cut at 200 characters.
- **The text is cut as a whole**, the words an agent's reader puts before what the program said included.

## Consequences

- Any agent's environment is bounded in the summary and the event, whatever its reader does.
- claude's reasons show less than before: the words before what claude said count toward the 200 characters.
- A mismatched init that lists many tools, servers, skills or commands is cut, so the summary may not name every difference.
- An existing Brewery need do nothing.
- Design: [how a brewer runs](../design/recipes/how-a-brewer-runs.md).

## Alternatives considered

- **Cut at each place claude's reader writes the text:** every other agent's reader would have to remember to do the same.
