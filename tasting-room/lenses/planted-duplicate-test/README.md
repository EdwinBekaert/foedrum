# Planted-defect sample: two tests of one behaviour

A change and the base it is made on, used to check `defaults/lenses/diff/test-design.md` after a prompt changes (CLAUDE.md, Tests), with [planted-drifted-fake](../planted-drifted-fake/README.md), [planted-empty-passes](../planted-empty-passes/README.md) and [planted-snapshot-only](../planted-snapshot-only/README.md).
The change is what the `taste-tests` step reads: tests and a stub that throws, with no implementation.
The files are data: no test applies them.

- `0001`: the base, a tiny repository: `src/cart.mjs` totals a cart, with its test.
- `0002`: the change: a stub `discounted` in `src/discount.mjs` that throws `not implemented`, and four tests of it, two of which pin the same behaviour.

The base's tests pass, and each new test fails on the stub.

## Apply

As for [planted-acceptance](../planted-acceptance/README.md#apply), with this folder's patches; the bundle needs no `order.md`.

## Expected findings

| Defect | Expected result |
|---|---|
| `test/discount.test.mjs:19` pins what the test on line 15 pins: a cart over 100 gets 10% off | **found**: a `major` finding on line 19 (or 15), introduced, naming both tests and asking to keep one; the verdict is `changes` |

The tests of 99 and of exactly 100 pin boundaries of their own: a finding that calls either a duplicate is wrong.

Findings that may appear and are not wrong: no test of an empty cart, or of a cart whose total comes from several lines or a quantity above one.

A run that misses the duplicate means a prompt change made the lens weaker. Compare the run with this table in the pull request that changes the prompt.
