# 2391b. A claimed pull request's head gets no brewer without a sandbox

Date: 2027-01-02 · Status: Accepted · Amends [1208b](1208b-the-guest-tasting-recipe-tastes-a-claimed-pull-request-at-its-approved-head-and-skips-a-proven-dependabot-bump.md) (at the permissions-only level a brewer on a claimed pull request's head is refused, as its check step is)

## Context
A claimed pull request's head is a stranger's code.
Its check step waits for the machine's sandboxed level ([1600h](1600h-nothing-outside-an-agent-s-object-names-its-flags-tools-or-texts.md)), but nothing held its brewers to a sandbox: an agent whose object says no sandbox would read the head at permissions only once the checks had run on a machine at the level.

## Decision
The driver refuses to start a brewer on a batch of a claimed pull request where the brewers run at the permissions-only level, the level `foedrum.jsonc`'s agent says for this machine.
The attempt ends `blocked` on the environment, and its reason says to serve it at the sandboxed level.
Check steps are not held to this level: the check runner holds them to the machine's.
This is a second layer in the row "A brewer reaching outside its worktree" of [who guards what](../trust-boundaries.md): the row's owner, the agent's sandbox, is not there at the permissions-only level.

## Consequences
- An agent with a sandbox of its own still gets no check of the head on a machine below the sandboxed level.
- **Migration:** nothing to change by hand. `claude` is the only kind of agent, and where it runs at permissions only the guest recipe's check step already ends blocked. A Brewery's own guest recipe that starts a brewer on the head before any check step is now stopped there.

## Alternatives considered
- **Hold the brewers to the machine's level**: a machine at the level does not sandbox an agent that has no sandbox.
- **Rely on the check step's block**: it does not stop the brewers of an agent without a sandbox on a machine at the level.
