# 2349. `foedrum barkeeper` opens no session on a claude older than 2.1.295

Date: 2026-12-26 · Status: Accepted · Amends [1211a](1211a-foedrum-barkeeper-opens-a-session-that-runs-only-foedrum-s-commands.md) (the session no longer opens on a claude whose failing hook lets a call go on to the rules)

## Context

The session of `foedrum barkeeper` holds its shell to one `foedrum` command by a hook, and `onFailure: block` makes claude refuse a call when that hook does not start, crashes or passes claude's limit.
`onFailure` needs Claude Code 2.1.295.
On an older one, a command the hook fails on goes on to the permission rules, which let claude's read-only shell commands run without asking, while issue, repository and web text can steer the session.
[1211a](1211a-foedrum-barkeeper-opens-a-session-that-runs-only-foedrum-s-commands.md) named that hole, and nothing checked the version.

## Decision

- Before it opens the session, `foedrum barkeeper` runs `claude --version` on the claude it found, in the session's environment, with ten seconds.
- On a version older than 2.1.295 it says which it found and which it needs, opens nothing and exits 1.
- It refuses the same way where the call does not exit 0, is stopped at its limit, or prints no dotted version number on standard output: an unknown version is not taken for a new one.
- Versions compare as numbers part by part, so 2.1.1000 is later than 2.1.295.

This check belongs to the "Untrusted text steering a model" row of [trust boundaries](../trust-boundaries.md), whose owner for this session is the hook: the check makes the hook's refusal hold, and no other layer read the version.

## Consequences

- The hole 1211a left for an older claude is closed for the session `foedrum barkeeper` opens.
- Each start runs claude once more.
- A release of claude that changes what `--version` prints stops the session until Foedrum reads the new form.
- **Migration:** an engineer whose claude is older than 2.1.295 updates Claude Code. `foedrum doctor` does not name it; `foedrum barkeeper` does when it starts.

## Alternatives considered

- **Leave it documented:** the person who runs an older claude has no sign that the hook may not hold.
- **Open with a warning:** the line scrolls away once claude takes the terminal, and the session runs without its limit all the same.
- **Have `foedrum doctor` name an older claude too:** not as a check for claude alone. When #1600 and #2052 come, the Barkeeper will run on other agents as well, so checking an agent's version belongs in what doctor asks each agent.
