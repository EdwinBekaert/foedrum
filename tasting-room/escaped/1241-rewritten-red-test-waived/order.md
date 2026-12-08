The red proof passes a Gauger round that only updates older tests the Cellarman sent back
## Today

When the Cellarman finds that an older test must change, it ends blocked with findings and the recipe's `onBlocked` route sends the batch back to the Gauger (ADR 0358; deep-brew's and nip's `implement` → `gauge`). That Gauger round starts at its own latest success, without the code (ADR 0358, `attemptStart`), and the red proof then runs on it. The red proof proves a step only when a test fails in a test file the step changed (`judgeMapped`, `src/checks/red-proof.ts:139`); otherwise it refuses with `no test fails, so none shows the behaviour missing` (`:174`).

A Gauger round that only updates older tests has nothing new to make fail: the behaviour it guards is the order's, already pinned by the first round's red tests. So it can never pass red, and the batch is Stuck.

Seen on #1204 (Brewery #37, 2026-11-27, friction 17): green found 12 older tests whose fake git did not answer `merge-base`; the Cellarman sent them to the Gauger; the Gauger fixed the fakes (`7dc71a31`), and red refused it, since nothing was missing.

## What to build

- **A Gauger round the Cellarman's findings route sent back, which changed only test files the batch's base already held and added no test, is proven by passing**: the red proof checks that the run did not bail out and shows no load error, that the step changed a file in a test area, that no test fails and that no skip lies in a line the step added. The first round's red tests, still failing on the tree without the code, are the ones that show the behaviour missing, and the proof names them as such.
- **Any other Gauger round** (the first, one that adds a test, one a mutant route sent back) is proven red as today.
- The Cellarman starts from the red proof's tip as today (ADR 0358).
- Docs (docs/design/checks/red-proof.md) and a new ADR amending ADR 0274 and ADR 0358.

ADR: 0474.

Size from `src/checks/red-proof.ts` (`judgeMapped`), the route the attempt records and ADR 0358 read: about 50 lines of code, 120 of tests, 30 of docs; about 300 with review rounds. Recipe: deep-brew, since it changes the red proof of every batch.
