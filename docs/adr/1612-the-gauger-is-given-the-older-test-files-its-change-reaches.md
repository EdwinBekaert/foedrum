# 1612. The Gauger is given the older test files its change reaches

Date: 2026-12-07 · Status: Accepted · Amends [0358](0358-an-older-test-changes-only-in-the-gauger-s-red-commit.md) (the Gauger finds the older tests the order changes: it is now given a list to start from) · Amended by [1749](1749-the-older-tests-list-is-ranked-capped-and-says-when-it-cannot-be-built.md)

## Context
[ADR 0358](0358-an-older-test-changes-only-in-the-gauger-s-red-commit.md) makes an older test the order changes the Gauger's to update, in its red commit, and the tests guard refuses any change the Cellarman makes to such a file.
The Gauger finds them by searching for the messages, values and names the order changes; what the search misses, the Cellarman meets only after writing the code. The guard then sends the batch back to the Gauger ([ADR 0528](0528-a-gauger-round-that-only-updates-tests-is-proven-by-passing-whoever-sent-it-and-the-tests-guard-hands-over-to-the-gauger.md)), through red, the test Taster and the Cellarman again.
In the 16 batches since 2026-12-04 that ran over 8 h, 22 such hand-overs cost 9.7 h.

## Decision
- **A brewer input `older-tests`**: the test files of the attempt's repository, at the base `test-changed` reads from (the base the batch merged last on the line to the attempt's head, else where it started, [ADR 0417](0417-the-gauger-and-the-cellarman-read-the-repository-s-testchanged-line-from-where-the-change-starts.md)), that the change's paths reach, one path per line.
  It reaches the brewer between the nonce tags, `source="the older test files of <repo> at commit <sha>, which the code map reaches"` (`the plan entry reaches` for a sub-order without a map) ([ADR 0041](0041-untrusted-input-in-per-prompt-nonce-tags.md)).
- **The change's paths** are those of the Maltster's map, the path of each `path[:lines] — why` line ([ADR 0395](0395-the-maltster-maps-the-code-an-order-touches-before-the-gauger-on-the-explorer-alias.md)); in a sub-order whose recipe has no map step, the paths its plan entry touches. A batch with neither gets no list.
- **A test file is reached** when it is in a test area of the base's test map (`inline` modules have none), and the map names it, or it imports a path the map names by a relative import, with its extension or without. A repository whose tests do not import its code by relative path gets an empty list, and the input is left out.
  The engine reads no run and follows no import further than the test file itself.
- **Read again each round**: the list is built when the Gauger's attempt is planned, from the latest map's paths and the current base, so a retry, a rewind, a hand-over from the guard and a base merge each read it anew. A list that cannot be read (no test map, git failing) is left out, as an empty one is.
- **The Gauger reads each listed file** and updates the assertions that pin what the order changes, as ADR 0358 says; for a listed file it leaves as it is, it says in its out doc why. The list is a start, not the whole search. The default Gauger is version 23.
- The Cellarman and the guard are as ADR 0358 and ADR 0528 decide; a recipe without a Gauger (Dry-hop, a Nip without test-first) has no guard and is given nothing.

**Brewery migration:** a Brewery that copied the default Gauger gets the input and the sentence by copying it again (the input `{ "name": "olderTests", "from": "older-tests" }` and the sentence of its step 3); one that does not keeps searching without the list, as before.

## Consequences
- The older tests the order's own map and imports name are found before the Gauger writes, so fewer reach the tests guard as a refusal after the code is written.
- A test that reaches the changed code only through another module, or a repository that wires its tests without relative imports, is still the Gauger's search to find.
- The list costs one `ls-tree` and one `cat-file --batch` of the base's test files at each Gauger plan, bounded to 16 MiB and 30 s.
- The effect is counted after the change by rerunning the counting of the long-batch report on the batches that follow; this record does not claim a figure.

## Alternatives considered
- **Name the files through the repository's `testChanged` line.** A command string cannot name test files, and a repository that sets none would have no list.
- **Have the Maltster write a structured list of tests.** ADR 0395 gave the map no schema, and a model's list is what the Gauger's own search already is; reading the imports is mechanical.
- **Follow imports through code files** (a test of a module that imports the changed one). It reaches more, but names files that need not change, and the Gauger's search stays for them.
