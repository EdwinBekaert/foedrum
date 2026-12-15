# 1814. A scratch tree's setup runs at normal priority

Date: 2026-12-12 · Status: Accepted · Amends [0413](0413-brett-s-scratch-tree-runs-start-below-normal-priority.md) (which runs of a scratch tree start below normal) · Amended by [1890](1890-no-process-foedrum-starts-lowers-its-priority.md)

## Context
A scratch tree's test run (Brett's mutants) ran the repository's setup and its test line below normal priority (ADR 0413), so a Brewery's other brewers and a person's terminal keep their share.
Measured on 12 December with the engine's own functions on one mutant run of batch 337-1: the setup (`npm ci`) took 177.6 s below normal on a busy laptop, 11.7 s at normal priority and 5.5 s on a quiet one; the test line took 18.3 s, 32.9 s and 8.1 s.
npm ci writes many small files; below normal, it waits behind every other run, and each mutant and each step's baseline runs one.

## Decision
- **A scratch tree's setup runs at normal priority; its test line still starts below normal.**

## Consequences
- A mutant run under load costs about its tests' time, not minutes of install.
- The setup is a short burst at normal priority; the long part, the tests, still yields to a person's terminal.
- Existing Brewery: nothing to change; serve's next start runs it.
