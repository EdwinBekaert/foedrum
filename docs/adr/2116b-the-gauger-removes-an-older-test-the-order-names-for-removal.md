# 2116b. The Gauger removes an older test the order names for removal

Date: 2026-12-22 · Status: Accepted · Amends [2025b](2025b-the-gauger-keeps-one-test-a-behaviour-and-the-taster-of-its-tests-flags-a-duplicate.md) (no test from before the batch is removed)

## Context
The Gauger's rules said that no test that was there before the batch is removed, even when the order itself asks to remove or replace a test.
With [2116](2116-a-plan-aims-at-the-brewery-s-sub-order-size-and-keeps-an-order-whole-up-to-its-most.md), an order that moves or replaces tests along with its change is built whole rather than planned apart, so its Gauger meets such an order.
Only the Gauger may change a test file that existed before the batch, so a test the order asks to drop could go nowhere else.

## Decision
- **The Gauger may remove an older test that the order, or its plan entry, names for removal or replacement**, in its commit.
- **It names each older test it removed, and why, in its out doc's body.**
- **Every other older test stays**, as before.

## Consequences
- The rule is in the Gauger's prompt only; no guard changes, and no guard refused the Gauger's removal of an older test before.
- The Gauger's file is version 34.
  A Brewery with its own `gauger.md` keeps its own text, and keeps every older test, until it adds the rule by hand.

## Alternatives considered
- **Leave the removal to a dry-hop order of its own.** That costs a second batch for a line the order already asks for, which is the cost [2116](2116-a-plan-aims-at-the-brewery-s-sub-order-size-and-keeps-an-order-whole-up-to-its-most.md) removes.
