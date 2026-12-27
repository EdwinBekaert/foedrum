# 2360. The Barkeeper's session has a status line Foedrum writes

Date: 2026-12-27 · Status: Accepted · Amends [1211a](1211a-foedrum-barkeeper-opens-a-session-that-runs-only-foedrum-s-commands.md) (the settings Foedrum writes for the session set a status line)

## Context

The session `foedrum barkeeper` opens loads no user, project or local settings file, so it had no status line and looked like any other Claude Code session.

## Decision

- The session's settings name a status line: a script of Foedrum's, beside the module that writes them, run by the node that runs Foedrum.
- The line starts with `barkeeper session`, then holds the model and effort, the context used, the cache hit with the time until the cache expires, and the 7-day window used with the time until it resets. A second line holds the folder, the lines added and removed, and claude's version.
- It is made from claude's status line input alone, with no network call and no tool of the engineer's.
- A field claude gives no value for is left out.

[The session's page](../design/humans/barkeeper.md#its-status-line) shows the line and what each field counts.

## Consequences

- The line shows no newer version: claude's input is taken to give none.
- The input's field names are written by hand, not captured from a running claude. A field named otherwise there does not show, and a value of another type than the script reads leaves `barkeeper session` alone.
- **Migration:** none. Foedrum writes the settings for each session, so an existing Brewery need do nothing.

## Alternatives considered

- **The engineer's own status line:** the session loads none of their settings, and their script can need tools of theirs.
- **Ask the network for a newer version:** the line needs no network call.
