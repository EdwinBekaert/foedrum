# 2091c. The escaped measure blames a lens only when a Taster read it

Date: 2026-12-22 · Status: Accepted · Amends [2046](2046-the-escaped-measure-tastes-through-the-changed-lens-and-also-measures-planted-samples.md) (which lenses get a Taster of their own, which are not measured, and which names a run refuses) · Amended by [2144](2144-the-escaped-measure-asks-per-case-whether-a-lens-was-read.md)

## Context
2046 gives a changed text's run a Taster of its own for every other diff lens its cases name, and leaves out a changed lens that ran in no run of the new text.
The script had such a Taster only for the three diff lenses Foedrum ships and `pint` lacks, so a lens that a change adds was read by none.
A Taster that crashed still counted as a run that read its lens, so a new text could be blamed for a run that never read it.
A planted sample, or another defect of a case, may name a lens that no change edited and no Taster has, so it was never found and the text went back to the Scrivener for nothing.
An escaped case and a sample of one name would share one key and one record.

## Decision
- **A diff lens that the keys name and `pint` lacks gets a Taster of its own** when Foedrum ships it or the text's folder holds its file, since a recipe that names a lens with no file does not load. A plan lens gets none.
- **A lens that no run of the new text read is not measured,** whether the change edited it or only a key names it: its defects are left out and the report says so. When no changed lens was read, nothing is measured.
- **A Taster attempt that ended with no review read no lens:** only one that succeeded or was blocked by its findings counts. Its tokens still count.
- **A name that is both an escaped case and a sample with a key is refused.** A sample with no key beside an escaped case of its name is no clash.

## Consequences
- The old text of a change that adds a lens has no file of it, so no Taster of that run reads it, and its defects are found there only by another Taster's finding on their lines.
- A tasting room that holds a case and a keyed sample of one name renames the sample.
- No Brewery has to change anything by hand.
