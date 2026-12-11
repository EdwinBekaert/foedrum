# 1749. The older-tests list is ranked, capped, and says when it cannot be built

Date: 2026-12-11 · Status: Accepted · Amends [1612](1612-the-gauger-is-given-the-older-test-files-its-change-reaches.md) (the list the Gauger is given is ranked and capped, is read in parts, and says why when it cannot be built)

## Context
[ADR 1612](1612-the-gauger-is-given-the-older-test-files-its-change-reaches.md) gives the Gauger every test file the change reaches, sorted by path, and tells it to read each.
On Foedrum's own archived maps the list held a median of 362 files, about 6.4 MB, per Gauger plan: a hub file such as `src/schemas/events.ts` is imported by about 350 test files, so a map that names it lists most of the suite.
The map reader dropped about a tenth of real map paths (`x.ts:158, 258 — why`, `a.ts and b.ts — why`, `x.ts (new) — why`) with no message.
The reader printed every test file with one `git cat-file --batch` capped at 16 MiB; past the cap it returned an empty list, which reads the same as "no test reached".

## Decision
- **The list is ranked**: first the test files the map names; then files that import a touched file that no more than a tenth of the base's test files import; then files that reach the change only through a hub, a touched file that more than that share import. By path within a rank.
- **The list is capped** at 30 files. When more are reached, a last line says how many more are not listed and that a Grep for the touched files finds them.
- **The test files are read in parts** that each stay under the 16 MiB cap, sized from `ls-tree -l`. The runner counts git's output decoded as UTF-8, where each byte of a file that is not text becomes three, so a part git is killed on is read again in halves, and a file too big to print even alone is left out.
- **A list that cannot be built says so**: when the repository has no test map, the map cannot be read, git fails or prints something else, or a part fails, the input is one line, `the list of older test files could not be built: <reason>`, instead of being left out. Serve says it once for a repository and a reason.
- **The map reader reads every path of a line**: `path[:lines]` with spaces after a comma in the lines, several places joined by a comma or `and`, and a note in brackets after a place, whatever the note holds. A line with a place that is no path (a sentence) names none.
- **The default Gauger is version 26**: step 3 says to read the listed files in their order, to Grep beyond them, and what to do with a list that could not be built.

**Brewery migration:** a Brewery that copied the default Gauger at an earlier version still says "read each listed file", and so reads a list of 30 lines, a last line that says how many more are not listed, or one line that says the list could not be built, as a list of files; it gets the new behaviour by copying the default Gauger again, or by changing the sentence of its step 3 to the one of version 26.

## Consequences
- The Gauger reads at most 30 files first, the likeliest ones; the rest is its own search, which the last line points to.
- A repository of any size gets its list: the reader makes one `cat-file` call per 16 MiB part, each bounded to 30 s, so a very large test area costs more calls at each Gauger plan.
- A test file too big to print is not listed, and the list says nothing of it.
- The change's effect on the archived maps is counted in the pull request.

## Alternatives considered
- **Raise the 16 MiB cap.** The test files grow about 0.2 MB a day, so any cap is passed in time.
- **Read only the files that may be reached.** It needs the imports of every test file, which are in the files' text.
- **Leave the list out when it cannot be built.** The Gauger cannot tell that from "no test reached", and serve is silent.
