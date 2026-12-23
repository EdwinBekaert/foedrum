# 2194b. A pilot finding names a point of the approved scope

Date: 2026-12-22 · Status: Accepted · Extends [1981d](1981d-the-pilot-batch-recipe-researches-an-approved-scope-read-only.md) (the trial's out doc is held to the points of the scope it reads)

## Context

A pilot's findings were held to points 1 to 20 only, so a trial could report on a point the scope does not have, and the findings file printed it under a heading of its own.

## Decision

- A finding whose point is not in the approved scope fails the attempt retryably, and the reason names the point.
- The approved scope is the one the person's approval names, so a scope written before a retry counts for nothing.
- A batch with no approved scope holds its findings to the out doc's own schema only.

## Consequences

- The trial's retry gets the reason and writes its findings for the points that were signed off.
- A Brewery changes nothing by hand: the engine holds the out doc to the scope the batch recorded, and no brewer file or recipe changes.
