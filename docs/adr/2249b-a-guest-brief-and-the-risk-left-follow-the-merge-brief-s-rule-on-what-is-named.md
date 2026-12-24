# 2249b. A guest brief and the risk left follow the merge brief's rule on what is named

Date: 2026-12-24 · Status: Accepted · Amends [0214](0214-a-taster-s-out-doc-says-what-risk-is-left.md) and [0225](0225-a-ready-pull-request-gets-a-merge-brief.md) (which items of the risk left the merge brief lists), [1208c](1208c-a-guest-tasting-ends-at-its-brief-and-a-person-says-whether-it-is-posted-on-the-pull-request.md) and [1209](1209-a-later-round-of-a-guest-tasting-judges-the-earlier-findings-and-reads-the-new-commits.md) (which findings a guest brief lists)

## Context

What a merge brief names of a finding has one rule ([ADR 2214](2214-a-merged-batch-s-leftovers-go-into-one-issue-per-target-repository.md)).
The guest brief and the risk left had none of their own.

## Decision

- **A guest brief lists a finding only where a merge brief would**, by the same function, and an earlier round's finding by the same test.
- **Both briefs list an item of the risk left by its lens.**
  An item of the security lens is left to the status comment in the Brewery.
  A step of several lenses starts each item with its lens, and an item that starts with none of them is left out when the step runs the security lens.
- **A section that leaves out all it has says `None is named here.`**, as the merge brief's findings do.

## Consequences

- A finding the change under review introduced is listed as before, whatever its lens: it is what the review is for.
- The status comment in the Brewery lists findings and risk left whatever their lens, so the person who answers the guest brief can read there what the brief leaves out.
- **By hand in an existing Brewery:** nothing.

## Alternatives considered

- **Leave out every item of the risk left of a step that runs the security lens among others:** the risk left of deep-brew's last Taster and of every guest tasting would be empty.
