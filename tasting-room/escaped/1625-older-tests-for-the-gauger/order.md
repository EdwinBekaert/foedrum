The Gauger gets the older tests that reach the files an order touches, so the Cellarman stops meeting them
## Today

An older test that pins the rule an order changes is the Gauger's to update, in its red commit (ADR 0358). The Gauger finds such tests by searching for the messages, values and names the order changes (`defaults/brewers/gauger.md`, step 3). What the search misses, the Cellarman meets only after writing the code. The tests guard then refuses any change he makes to that file, and the batch goes back to the Gauger (ADR 0528), then through red, the test Taster and the Cellarman again.

Counted from the replays of the 16 batches since 2026-12-04 that ran over 8 h (`consulting/long-batches-2026-12-07.md` in the research notes): **22 such hand-overs cost 9.7 h**. That is the largest cause after the night pause and machine failures. It includes 4.3 h that #104 waited Stuck on questions about it.

## What to build

- [ ] Before the Gauger writes its tests, it gets the older test files that reach the files the order touches. The source is the Maltster's map (ADR 0395) or the plan entry's paths, read against the repository's test map. Check what Foedrum can know without running anything (the test map's areas, the files that import a changed module), and whether the repository's `testChanged` line (ADR 0417) could name them instead.
- [ ] The Gauger reads each listed file and updates the assertions that pin what the order changes, as step 3 says today, or says in its out doc why a listed file stays as it is. Check whether this belongs in the prompt, a new input, or both.
- [ ] Count the effect: rerun the counting of the long-batch report on the batches after the change, and say whether the hand-overs from implement to gauge went down.
- [ ] A new ADR, its number this issue's.

Side paths to check and decide in the ADR:
- A retry or a rewind to gauge rebuilds the list from the current map.
- After a base merge, the list is read at the base the batch merged last, as `{testChanged}` is (ADR 0417). #215 lost 1.2 h when its gauge round started without main's new test files.
- A sub-order with a plan entry and no map of its own.
- A recipe without a Gauger (dry-hop, nip without test-first) has no tests guard, and gets nothing new.

Not here: the tests guard itself, which stays as ADR 0358 and 0528 decide.

## Size

About 250–400 lines (a guess), plus half again for review rounds. Recipe: deep-brew, since every test-first batch's gauge step reads it.

## Existing Brewery

Nothing by hand, unless the Brewery keeps its own copy of `gauger.md` or of a test-first recipe. Then it adds the new input by hand, as the ADR will say.

