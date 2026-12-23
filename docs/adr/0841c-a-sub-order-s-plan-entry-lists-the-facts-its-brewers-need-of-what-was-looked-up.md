# 0841c. A sub-order's plan entry lists the facts its brewers need of what was looked up

Date: 2026-12-23 · Status: Accepted · Extends [0290](0290-a-sub-order-s-brewers-read-its-plan-entry-from-the-parent-s-recorded-plan.md) (the entry holds facts about the outside world)

## Context

The Hop scout's answers reach the Brewmaster of the order's batch ([ADR 0841](0841-a-hop-scout-looks-up-an-order-s-outside-questions-before-deep-mash-s-plan.md)).
The brewers that build a sub-order run in a batch of their own and read its plan entry, not those answers, so what was found would stop at the plan.

## Decision

- **A sub-order may list `facts`**, at most 10, each `{ "fact", "sources" }`: one line of at most 300 characters, and at most 5 addresses of at most 300 characters, or none. The field is optional, since most sub-orders need none.
- **The Brewmaster puts there what that sub-order needs** of the answers, and says in a fact with no address that it is from memory.
- **The person who approves the plan sees them.** The plan comment shows each fact with its addresses in the sub-order's section, as one escaped line, and the sub-order's brewers read the same line in their `plan-entry`. A fact or an address that looks like a secret is left out of both.

## Consequences

- A brewer of the sub-order reads a fact as part of its plan entry, an untrusted input, with no web access of its own.
- Nothing checks that a fact's address is one the Hop scout gave, or that it says what the fact says.
- The sub-issue's body does not list the facts.
