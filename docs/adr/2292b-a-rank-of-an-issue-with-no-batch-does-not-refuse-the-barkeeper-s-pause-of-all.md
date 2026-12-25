# 2292b. A rank of an issue with no batch does not refuse the Barkeeper's pause of all

Date: 2026-12-25 · Status: Accepted · Amends [2226b](2226b-the-log-keeps-each-decision-of-the-barkeeper-and-what-a-person-decided-stands.md) (a rank of an order with no batch stands, but refuses no `pause --all` until the order has one)

## Context

A person can rank an issue that never brews.
What stands on an order is cleared only by an event of one of its batches, so that rank stood for good.
A pause of every order read every such rank, so the Barkeeper's `pause --all` was refused for good.

## Decision

- **The Barkeeper's `pause --all` reads what stands on an order only when the log holds a batch of it.**
- The rank still stands, and refuses once the order has a batch.

## Consequences

- A Brewery changes nothing by hand: a rank already in the log refuses no `pause --all` while its order has no batch.
- A `pause` of such an order by name is still refused, as any pause of an order with no batch is.
- An order whose batches rack archived reads as one with no batch, so a rank still standing on it refuses no `pause --all` either.
- Code: `orderWide` in `src/engine/barkeeper.ts`.
- Design: [what stands](../design/humans/commands.md#what-stands).

## Alternatives considered

- **Keep no rank of an issue with no batch.** A rank made before its order is taken in has to stand once the batch is there.
