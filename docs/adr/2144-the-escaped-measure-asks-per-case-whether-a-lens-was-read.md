# 2144. The escaped measure asks per case whether a lens was read

Date: 2026-12-22 · Status: Accepted · Amends [2091c](2091c-the-escaped-measure-blames-a-lens-only-when-a-taster-read-it.md) (which defects are left out as not measured) and [2046](2046-the-escaped-measure-tastes-through-the-changed-lens-and-also-measures-planted-samples.md) (a changed lens's defects are also left out of a case no run read it in, though it ran on another)

## Context
2091c leaves out a lens that no run of the new text read, and asked that over all cases together.
A lens whose Taster crashed in all three runs of one case and read another was therefore measured on both: the first case was reported as missed, and the text went back to the Scrivener for a run that never read it.

## Decision
- **Whether a lens was read is asked per case.** A case's defects of a lens are left out when no run of the new text of that case read it, whether the change edited the lens or only a key names it. What reads a lens stays as in 2091c.
- **Both versions are scored over the same defects,** those the runs of the new text leave in.
- **The report says what was left out.** A lens read in no run of any case is named once; any other lens is named with the cases whose runs did not read it.
- **Nothing is measured** when no changed lens was read in any case, or when no defect is left, and the batch does not go back.

## Consequences
- A case left with no defect is not among the measured cases and cannot send the text back.
- A lens that one run of a case read keeps its defects there, though the case's other runs did not read it.
- A comparison that left no record of the new text leaves nothing out, so its cases are reported as missed.
- No Brewery has to change anything by hand.
- Code: `measureText` in `src/checks/text-measure.ts`.
