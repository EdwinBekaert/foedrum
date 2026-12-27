# 2349b. Turning off the brewer `barkeeper` stops its session

Date: 2026-12-26 · Status: Accepted · Amends [1211a](1211a-foedrum-barkeeper-opens-a-session-that-runs-only-foedrum-s-commands.md) (`turnedOff` with the brewer `barkeeper` stops the session, in place of taking nothing away)

## Context

`turnedOff` of `foedrum.jsonc` takes the name of the brewer `barkeeper` ([2269a](2269a-a-brewery-can-turn-off-a-recipe-brewer-or-lens-in-foedrum-jsonc.md)).
[1211a](1211a-foedrum-barkeeper-opens-a-session-that-runs-only-foedrum-s-commands.md) had the session open with that brewer's file all the same, so the name was neither refused nor honoured: a Brewery that turned the Barkeeper off still got its session.

## Decision

- Where `turnedOff` names the brewer `barkeeper`, `foedrum barkeeper` opens nothing, says that `turnedOff` does and how to take it back, and exits 1, before it makes any checkout.
- The load still accepts the name, so `foedrum serve`, `brew` and `doctor` go on as before, and `foedrum barkeeper --json` still prints the overview.

## Consequences

- `turnedOff` means the same for the Barkeeper as for another brewer: what it names does not start.
- **Migration:** none until the first publish. A Brewery that lists `barkeeper` under `turnedOff` and still wants the session takes the name out.

## Alternatives considered

- **Refuse the name at load:** it would stop serve over a choice that says only that the Brewery wants no such session.
