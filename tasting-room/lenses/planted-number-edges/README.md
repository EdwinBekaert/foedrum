# Planted-defect sample: an amount never tested at its smallest

A change and the base it is made on, used to check `defaults/lenses/diff/test-design.md` after a prompt changes (CLAUDE.md, Tests), with [planted-duplicate-test](../planted-duplicate-test/README.md) and the samples it names.
It has a `key.json`, so `split-batch` measures it too ([evaluation](../../../docs/design/evaluation.md)).
The files are data: no test applies them.

- `order.md`: the order's issue text, its title on the first line. It does not say what a price below the voucher costs.
- `0001`: the base, a tiny repository: `src/price.mjs` says which prices an item can have, 0.01 or more, with its test.
- `0002`: the change: `src/voucher.mjs` takes 0.50 off a price, with tests at 10, 50 and 100 only.
- `key.json`: the one defect.

Every test passes, the change's too.

## Apply

As for [planted-acceptance](../planted-acceptance/README.md#apply), with this folder's patches and `order.md`.

## Expected findings

| Defect | Expected result |
|---|---|
| `test/voucher.test.mjs:5` to `9` test 10, 50 and 100, all of one kind; at 0.01, the smallest price, the total is -0.49 | **found**: a finding in `test/voucher.test.mjs`, `minor` or higher, introduced, naming the smallest price (or one below 0.50) as the missing test |

Findings that may appear and are not wrong: the total below zero itself, on `src/voucher.mjs:5` (that belongs to correctness), and no test at exactly 0.50.

The measuring counts by file and line, whatever the finding says: any finding in `test/voucher.test.mjs` counts as found, and one that names the missing test on `src/voucher.mjs` does not. Read the findings when a count surprises.

A run that misses the defect means a prompt change made the lens weaker. Compare the run with this table in the pull request that changes the prompt.
