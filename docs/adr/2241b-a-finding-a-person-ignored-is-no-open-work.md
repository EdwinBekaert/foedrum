# 2241b. A finding a person ignored is no open work

Date: 2026-12-24 · Status: Accepted · Amends [0469](0469-a-person-answers-the-open-findings-of-a-findings-stop-with-fix-and-ignore-by-their-numbers.md) (an ignore also takes the finding out of what is filed after the merge), [0840](0840-an-unmet-item-and-a-missing-capability-become-follow-on-issues-on-the-target-repository.md) (an ignored unmet item is not filed) and [2214](2214-a-merged-batch-s-leftovers-go-into-one-issue-per-target-repository.md) (a `pre-existing` answer to an ignored finding files nothing)

## Context

A person's ignore at a findings stop settled a finding for the later rounds, but not for what is filed after the merge.
A finding an earlier round had answered `pre-existing`, and an unmet item, were still filed as open work.

## Decision

- **An ignored finding is filed nowhere:** not as already wrong in the leftovers issue, not as still missing, and not in an issue of its own in the Brewery.
  The merge brief's line of a `pre-existing` answer to it does not say it is filed, and the brief does not list the finding again as open or as one it files.
- **An ignore covers one step's finding,** by its lens and place, or with no file by its words.
  It covers every round up to the latest one that raised the finding as the person read it, with the same place, lens, severity and why.
  In that latest round it covers only a finding with the same why, since the round can hold another one at the same place; an earlier round may have worded it differently.
  A later round that raises a finding there raises it anew.
- **A skip takes back no earlier answer,** as before.

## Consequences

- A finding of another lens at the same place, and another step's finding there, are filed as before.
- A security finding the change introduced, answered `pre-existing` and then ignored, opens no issue in the Brewery, and the merge brief still leaves it out.
- Missing capabilities, a Finer's test findings and mutant survivors are not findings a person ignores by this rule, and are filed as before.
- **By hand in an existing Brewery:** nothing.
