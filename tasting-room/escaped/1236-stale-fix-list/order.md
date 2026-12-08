A person answers each finding left after the last round: fix or ignore

## Today

A findings route that runs out of rounds (deep-brew's and nip's `taste` → `implement`, `maxRounds: 2`) makes the batch Stuck with the open findings recorded on its reason (`roundsOut` in `batch.stuck`, `src/engine/decide.ts:1577`), even when the Taster approved and only minor findings are left. `foedrum stuck` lists them (`openLines`, `src/cli/stuck.ts`, ADR 0192); the status line and serve show only the Taster's summary. A person's options are `retry` (the Tasters again on the same code), `skip` (the findings go unfixed and unrecorded), a fix by hand and a `rewind`, or `recipe`/`cancel`. `foedrum answer` takes only a brewer's questions, a changed order's and a refused push's (`answer`, `src/engine/decide.ts:1291`).

Seen on 2026-11-27: #37 (foedrum#1204) merged as #1219 with three minor findings never fixed (now #1225); #34 (foedrum#1175) and #40 (foedrum#1198) needed a hand commit and a rewind for one minor finding each.

## What to build

- **One answer for all open findings, by their numbers:** `foedrum answer <n> fix 1,3,6 ignore 2,5,7`, the numbers as `foedrum stuck` and the stop list them. Every open finding is in exactly one of the two lists; a number missing, given twice or not listed is refused with the line to type. Either list may be left out when it is empty (`foedrum answer <n> fix 1,2`). An optional `--note "<text>"` goes with the fix round, through the person's-note input #1237 builds for `foedrum rewind`, not an input of its own.
- **`fix` sends the batch back along the step's findings route** with only the findings marked `fix` and the person's notes as its route input, whatever rounds the route has used: a person's send-back is never held by `maxRounds`. A finding on a test the batch's Gauger wrote goes on to the Gauger as the Cellarman's findings route does today.
- **`ignore` records the finding as ignored by that person**: the batch goes on to its next step once every finding is answered and none is `fix`. The pull request description and the merge brief list each ignored finding at its file and line with who ignored it.
- **What the stop says:** each open finding numbered at its file and line with its why, and the answer line, on the status line, serve's line and the status comment (beside #1233, which decides the words).
- Docs and a new ADR amending ADR 0192 and ADR 0354.

ADR: 0469.

Size from `src/engine/decide.ts` (`answer`, `roundsOut`, `schedule`), `src/cli/stuck.ts` and the route input read: about 200 lines of code, 400 of tests, 60 of docs; about 1,000 with review rounds, with #1237's note input reused (2026-11-28). Recipe: deep-brew, since it changes how every batch Stuck on findings goes on.

Blocked by #1237: it builds the person's note as a brewer input, which the fix round reuses (decided with the maintainer on 2026-11-28).
