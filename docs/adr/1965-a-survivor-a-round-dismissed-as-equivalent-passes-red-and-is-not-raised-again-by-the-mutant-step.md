# 1965. A survivor a round dismissed as equivalent passes red and is not raised again by the mutant step

Date: 2026-12-18 · Status: Accepted · Amends [1897](1897-a-gauger-round-a-mutant-step-sent-back-that-adds-a-test-is-proven-by-a-test-killing-a-survivor.md) (a round a mutant step sent back is proven by a kill: a round that dismisses every survivor needs none) and [1810](1810-a-survivor-finding-is-answered-by-naming-the-test-file-that-catches-the-mutant.md) (a later Brett attempt keeps only the survivors a round killed: it now keeps the dismissed ones too) · Amended by [1992](1992-a-dismissal-counts-from-the-latest-round-that-dismisses-at-its-place-and-the-brief-names-it-from-the-dismissal.md)

## Context
A mutant that changes no behaviour cannot be killed by any test. The round the mutant step sent back for it can only answer with a `dismissed` disposition and its reason, and commits nothing. In batch #399 the red proof refused such a round for failing no test, so the batch went Stuck; and the next Brett attempt, which tests the whole change afresh after a round its own route sent, proposed the same mutant again and spent the route's last round.

## Decision
- **A round the mutant step's findings route sent back that dismisses every survivor passes red.** Its out doc, or that of a round red refused before it in the same chain, has a `dismissed` disposition for each survivor at its file and line, with no step named or the mutant step's; two survivors on one line need two dispositions. It owes no kill and no failing test, whether or not it added a test; a round that dismisses only some survivors, or at another place, or with another disposition, is proven as before.
- **The next Brett attempt does not raise a dismissed survivor again.** A mutant it proposes at the place of a survivor an earlier round dismissed (the same file, line, original and replacement) is recorded `invalid`, naming the dismissal's reason, and runs no test, so it never blocks. A dismissal made in a round the red step's failure sent back after such a round counts the same, as red reads it; the dispositions at a place go to the survivors there in turn, and a place with fewer dispositions than survivors answers none. A line that changed is another edit, and is tested.
- **No new event.** The dismissal is read from the round's out doc, which the event log already keeps.

## Consequences
- A dismissal is a claim the Gauger makes alone: red does not check that the mutant is equivalent. The round's reason is kept on the mutant's record, and the merge brief's Risk left and the pull request's "What the review left" show it, where a person can read it; no Taster is given it.
- A round that dismisses every survivor and adds a test is not required to kill with it, so red no longer proves that test.

## Alternatives considered
- **Skip red for a round that commits no test:** red would then also pass a round that answered nothing; the dismissal at each survivor's place is what tells the two apart.
- **Start the next Brett attempt from the one before, as after a Taster's round:** its kept verdicts would carry the survivor, which still blocks; only the dismissal ends it.
