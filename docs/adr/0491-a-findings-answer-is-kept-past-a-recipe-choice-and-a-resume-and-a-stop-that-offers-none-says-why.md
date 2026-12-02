# 0491. A findings answer is kept past a recipe choice and a resume, and a stop that offers none says why

Date: 2026-12-02 · Status: Accepted · Amends [0469](0469-a-person-answers-the-open-findings-of-a-findings-stop-with-fix-and-ignore-by-their-numbers.md) (what a recipe choice clears, the step an ignored finding is recorded at, what a stop that lists only some of its findings says to an answer, the caps and the text of what the terminal and the description show, the shape of `batch.resumed`, and the watch board's row) and [0481](0481-a-rewind-note-passes-a-commit-hash-and-follows-a-resume-of-its-round.md) (the round a resume's attempt stands in for may be a fix answer's, not only a rewind's)

## Context
The consultant's read of the pull request that brought [ADR 0469](0469-a-person-answers-the-open-findings-of-a-findings-stop-with-fix-and-ignore-by-their-numbers.md) found what it left:

- **A rewind and a recipe choice treated the answer differently.** A rewind kept the ignored findings and the fix list, and a recipe choice cleared both, though the merge brief keeps the commits of every run on the head.
- **A parallel group's ignored findings were all recorded at the first child**, so the merge brief and the description named the wrong step for a finding another child raised.
- **A stop with more than ten open findings offers no answer**, and `foedrum answer` was refused with "does not offer answer", which says neither why nor what to type.
- **The merge brief's ignored lines had no cap**, and the description listed them after everything else, so a long description cut them first.
- **A finding's text kept its control characters** other than whitespace, such as an escape, on its way to the terminal.
- **`batch.resumed` took `findings` and `note` on an action of any kind**, and a number in both lists.
- **The watch board's row showed no numbered findings**, where the plain status row did.
- **A resume lost the fix round's findings and note.** The attempt `resumeAsScheduled` or `resumeGroup` schedules in place of the fix round's carries no flag, so it starts a round of its own, as [ADR 0481](0481-a-rewind-note-passes-a-commit-hash-and-follows-a-resume-of-its-round.md) found for a rewind's.

## Decision
- **A recipe choice keeps the ignored findings and the fix list**, as a rewind does. It still clears the skips and the marks of the answered stops with them, which belong to the run of the recipe before.
- **An ignored finding is recorded at the step whose attempt recorded it.** The fold matches each open finding against the findings the latest blocked attempt of each step recorded, each recorded finding used once, as a fix round's route input does ([ADR 0469](0469-a-person-answers-the-open-findings-of-a-findings-stop-with-fix-and-ignore-by-their-numbers.md)); a finding no attempt recorded is recorded at the step the stop names. The stop's open list stays as it was: it keeps no step per finding.
- **An answer to a stop that lists only some of its findings is refused with why and what to type.** The decider and the guard before append say that the stop has so many open findings and lists only the first, and name `foedrum skip <n>` and `foedrum rewind <n> <step> <owner/name>=<commit>`. Every other stop that offers no answer is refused as it was. `MOST_OPEN_FINDINGS` stays ten.
- **The merge brief lists the first ten findings ignored at each step and counts the rest**, as it does the open findings. The description lists a step's ignored findings right after its summary line, so a long report is cut from its end, past them.
- **A control character in a finding's text is a space on the terminal's line**, as whitespace is, in `foedrum stuck`, serve's line and the status row.
- **`batch.resumed` takes `findings` and `note` only on an `answer`, and a number in one list only.** The schema refuses the others, at the key.
- **The watch board's row numbers the open findings** and says the line to type, as the status row does.
- **A resume's attempt carries a fix answer's round too.** The `rewound` mark of `step.scheduled` is set when the attempt the resume replaces is in the round the latest rewind or the fix answer scheduled, and `inFixRound` walks back over retries, answers and marked attempts as `inRewindRound` does. The fix round's findings and note reach that attempt; a findings round a later review sends back is another round and gets neither.

## Consequences
- A person's ignore is on the record after a recipe choice, in the Tasters' earlier findings, the merge brief and the description; so is a fix list whose round has not run.
- The merge brief and the description name the child that raised an ignored finding.
- A person at a stop with more than ten findings learns that no answer is offered and has two commands to type.
- The field is still named `rewound`, though it now also marks a fix round: renaming it would change an event for no behaviour.
- **Migration: none until the first publish.** `batch.resumed` refuses what it took before; `schemas/event.json` does not change, as a refinement is not in a JSON schema.

## Alternatives considered
- **Raise `MOST_OPEN_FINDINGS`.** [ADR 0192](0192-a-findings-route-that-runs-out-of-rounds-goes-stuck-with-the-open-findings.md) bounds a stop's size, and [ADR 0469](0469-a-person-answers-the-open-findings-of-a-findings-stop-with-fix-and-ignore-by-their-numbers.md) left it; the refusal now says what to type.
- **Add the step to each open finding.** It changes the stop's reason and `schemas/event.json` for what the attempts' recorded findings already say.
- **A second mark, `fixed`, on `step.scheduled`.** The attempts of a round are walked by one mark already, and a second would be read in the same places.
