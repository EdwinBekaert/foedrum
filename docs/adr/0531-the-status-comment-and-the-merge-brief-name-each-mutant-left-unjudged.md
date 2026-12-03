# 0531. The status comment and the merge brief name each mutant left unjudged

Date: 2026-12-03 · Status: Accepted · Amends [0319](0319-brett-s-survivors-are-listed-where-findings-are-and-a-blocking-brett-step-sends-them-back.md) (the reports list a mutant left unjudged too, not only the survivors and the mutants no test covers) and [0313](0313-the-engine-runs-brett-s-mutants-in-scratch-trees-against-a-fresh-baseline.md) (a `notJudged` record keeps the edit it made)

## Context
A mutant whose run did not end in time, or whose test check did not end, is recorded `notJudged` with why, and the Brett step still passes ([ADR 0313](0313-the-engine-runs-brett-s-mutants-in-scratch-trees-against-a-fresh-baseline.md)).
The status comment and the pull request's step report only counted them (`1 not judged`), and the merge brief did not mention them: a step that passed with mutants left unjudged was seen three times, each noticed only by reading `foedrum replay`.

## Decision
- **An unjudged mutant still blocks nothing**; a reader sees each one.
- **The merge brief's Risk left** lists each mutant of a Brett step left unjudged, after the survivors and the mutants no test covers: `` - `mutants`: not judged: src/a.ts:12 if (n >= 1) → if (n > 1): the step's deadline came before its run ended ``.
- **The status comment** lists the same, as `  - not judged: …` lines under the Brett step's own line, while the batch brews and after.
- **At most ten** are listed in each, then a line `and N more not judged`; a step with none says nothing new.
- **Every text is model or repository text**, told through the filters of a finding's text ([ADR 0088](0088-out-doc-text-that-looks-like-a-secret-is-left-out-of-the-pull-request-and-the-status-comment.md)).
- **A `notJudged` record keeps its edit**, as a survivor's does, so the reports can show it; a record without one says its description in the edit's place.

## Consequences
- The pull request's step report counts them as before and does not list them.
- A record written before this change has no edit and shows its description.

## Alternatives considered
- **Under Findings in the status comment.** It would mix a mutant nobody judged with findings a person must act on.
