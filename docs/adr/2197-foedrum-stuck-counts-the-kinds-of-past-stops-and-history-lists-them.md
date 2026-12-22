# 2197. `foedrum stuck` counts the kinds of past stops, and `--history` lists them

Date: 2026-12-22 · Status: Accepted · Amends [1308d](1308d-foedrum-stuck-ends-with-the-counts-of-stops-by-fingerprint.md) (the block of counts ends `foedrum stuck --history` only; without the flag one line counts the fingerprints)

## Context

The block of ADR 1308d was printed on every run of `foedrum stuck`, and it grows with the stops the store holds.
On one machine with nothing Stuck it was 851 lines and 28,210 characters: 80 kinds of stop and 769 lines that name an order.

## Decision

- **`foedrum stuck` prints the Stuck batches and the marked ones, then one line**: `N kinds of past stops: foedrum stuck --history`, `1 kind` for one.
  A kind is one fingerprint, and the line is absent when the store holds no stop.
- **`foedrum stuck --history` prints the block of ADR 1308d** in that line's place, after the same batches.
- **The recommendation of a Stuck batch keeps reading the stop history**, with or without the flag.

## Consequences

- An existing Brewery need change nothing by hand: no configuration or stored event changes its form.
- A person or a script that reads the counts block passes `--history`.
