# 0817. A Taster finding carries a confidence, measured over planted hits, real others and noise

Date: 2026-12-09 · Status: Accepted

## Context
A Taster finding has a severity and whether the change introduced it, and nothing says how sure the Taster is of it.
A weak `major` finding still costs a whole fix round, and a weak `minor` one adds noise for a person to read.
pr-agent runs a second call that scores each suggestion and drops those under a threshold; this tries the cheaper form first, a Taster that scores its own findings with no second call.
Decided on #817: the field is required now, with no bar and no filtering until the measurement is in, and the findings outside the planted defects are marked real or noise by the blind scorer of [ADR 0403](0403-a-skill-tastes-the-settings-a-person-names-and-a-script-unblinds-a-blind-scorer-s-marks.md), not by a person.

## Decision
- **Every finding a Taster writes has a `confidence`:** a number from 0 to 1, both ends allowed, required in `TastingFinding`. 1 is certain, such as a failure the Taster traced to the line; 0 is a guess; 0.9 is "I traced it and it breaks" and 0.3 is "this looks off". The Taster's prompt and the pinned Taster that the measured setups start from ([ADR 0352](0352-nip-s-correctness-acceptance-and-security-tasters-run-at-high-effort-without-the-rules-read.md)) say so, and the `today` setup's pinned text, written before the field, gets the same ask added when the comparison reads it.
- **It moves nothing.** The verdict still follows from severity and `introduced` alone, the fix rounds and what the pull request lists stay as they were, and no bar hides a finding.
- **The engine records none, and reads a stored out doc with or without one.** A finding the engine records in an event (a Stuck reason's open findings, the findings a blocked `step.finished` records) and shows in a comment or pull request has no confidence: the engine drops it when it records the finding, so the event schema and `schemas/event.json` stay as they were. A succeeded Taster's `step.finished` keeps its out doc as it is, confidence included; only the out doc a Taster writes must give one, and the engine's read of a stored out doc takes a finding without one, so a Taster's output stored before this change reads as it did.
- **The engine's own finding has the confidence 1.** A survivor of a blocking Brett step has no model behind it: the tests ran and the mutant lived.
- **Tasting-compare records it** in each attempt's findings, so it reaches `results.jsonl`. A succeeded Taster's findings have it from the step's output. The engine's record of a Taster blocked by its findings has none, so the comparison reads it from the Taster's out doc in its session's transcript, matching each recorded finding by its line, severity, file and text as the engine cuts them; a finding it cannot match keeps none.
- **`tasting-score.ts` reports its spread** when given `--records` (the real comparison's `results.jsonl`, whose codes' seed is the folder's `seed.txt`), `--seeded` (the seeded comparison's) and `--seeded-key` (its `key.json`), all three or none: after the scored table, a row for each of three groups with how many findings, and their lowest, mean and highest confidence.
  - **planted found:** the findings of a seeded run that are on a planted defect of its setup's lenses.
  - **real other:** the findings the scorer marked `true` outside the key.
  - **noise:** the findings the scorer marked `false` outside the key.
- **The scorer marks the real comparison's others only.** The blind scorer reads the blinded lists of the real comparison, which has a key of its own items; the seeded comparison writes no such lists, so its other findings are not marked, and the planted group is the seeded comparison's, the real and noise groups the real comparison's.
- **A scorer's mark names a finding by the start of its line in the blinded list.** A mark that names no finding of its run, or two, is refused with every such mark named; the scorer never sees a confidence.

## Consequences
- A Taster out doc without a confidence, or with one outside 0 to 1, is invalid, so a Taster that does not follow the prompt fails its attempt.
- **Migration: an existing Brewery changes nothing by hand.** No recorded finding has a confidence, and the engine's read of a stored Taster out doc takes a finding without one, so its event store reads as before and an out doc stored before this change keeps its verdict and findings; a batch in flight at the upgrade goes on as it was. A finding in a comparison's `results.jsonl` that has no confidence (one from before the field, or one of a Taster blocked by its findings whose transcript is gone or does not hold it) is counted as a finding as before and left out of the spread.
- The seeded comparison is run by hand after the merge, by the maintainer or the consultant, who reads whether confidence separates planted hits and real others from noise. The numbers, and whether the field stays, are added here after that run.
- If it does not separate them, the field is removed again in one commit. A bar that shows or routes only findings above a score is a later issue, filed only if the numbers support it.

## Alternatives considered
- **A second call that scores each finding, as pr-agent does:** costs a call per review; tried only if the cheaper form fails.
- **A confidence that is optional:** a Taster that left it out would leave the measurement with gaps.
- **A confidence kept in the events:** every stored finding would need it, and a Brewery's event log cannot be repaired by hand; the measurement reads it from the out doc and the records.
- **A scale of three words:** a number gives the spread a mean and a range to read.
