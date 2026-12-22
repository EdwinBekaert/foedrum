# 2120b. A later guest round's decision records list starts at the head reviewed before

Date: 2026-12-22 · Status: Accepted · Amends [2056](2056-the-engine-gives-the-design-conformance-lens-the-shared-decision-records-list.md) (which rounds read the list of the whole change)

## Context
[2056](2056-the-engine-gives-the-design-conformance-lens-the-shared-decision-records-list.md) builds the decision records list from the change input's range, and says that a later round reads the list of the whole change.
That holds for a later round of a batch.
A later round of a guest tasting is a batch of its own, whose change input holds only the commits since the head a Taster read before ([1209](1209-a-later-round-of-a-guest-tasting-judges-the-earlier-findings-and-reads-the-new-commits.md)), and its list has followed that range since it was built.

## Decision
- **The list always follows the change input's range**; a round has no rule of its own for it.
- **In a batch**, a retry, a rewind, a later round and a run after a base merge read the list of the whole change, as 2056 says.
- **In a later round of a guest tasting**, the list is that of the commits since the head reviewed before. Where 1209 has the Taster read the whole change instead, such as after a merge of the base, the list is that of the whole change too.

## Consequences
- A record only the commits reviewed before name or reach is not listed again in a later guest round.
- No code changes, and an existing Brewery changes nothing.

## Alternatives considered
- **Give a later guest round the list of the whole change.** The Taster would read records for commits it is told not to look at for new findings.
