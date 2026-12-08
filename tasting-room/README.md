# The tasting room: Foedrum's benchmark

The tasting room holds the material that measures how well Foedrum's brewers, recipes, lenses and models do, apart from `test/fixtures/`, which holds inputs for tests of Foedrum's own code.
How each comparison runs, and what is built and what is not yet, is in [Evaluation](../docs/design/evaluation.md).

| Folder | What it is for |
|---|---|
| `orders/` | The Flight's orders, one folder per order: a tiny made-up repository with one trap, its order, hidden tests and a reference solution ([ADR 0404](../docs/adr/0404-the-flight-s-tasting-room-is-a-folder-of-orders-each-proved-by-its-hidden-tests.md)) |
| `seeded/` | The seeded change and its key, which `node scripts/tasting-compare.ts` tastes, and `plan/`, the seeded plan `--plan` tastes |
| `real/` | The three orders of #879 whose brewed heads `node scripts/tasting-compare.ts --real` tastes, and the pinned Taster its setups start from |
| `escaped/` | The defects that shipped past review and were fixed by hand, one folder per case, which `node scripts/tasting-compare.ts --escaped` tastes, and the history of its score |
| `lenses/` | Planted-defect samples that check the review skill and a lens after its prompt changes |

Each folder's README says what its files are and what a run should find.

## The Flight's orders

A Flight, `node scripts/flight.ts`, brews the orders in `orders/` to judge a change to a recipe, a prompt or a model, by whether the brewed change passes each order's hidden tests ([ADR 0409](../docs/adr/0409-a-flight-brews-every-tasting-room-order-on-a-recipe-as-it-ships-or-with-one-brewer-swapped.md)).
`scripts/flight-orders.ts` reads them from `ORDERS`; its unit tests check how an order is read and its proof's runs judged, and that the orders hold every kind of trap.
No test runs an order's hidden tests ([ADR 1529](../docs/adr/1529-no-test-runs-the-flight-s-hidden-tests-and-the-fairness-proof-is-run-by-hand.md)): the proof that an order is fair is run by hand, below.

### One order's files

- `order.md`: the order's issue text, its title on the first line. A Flight's brewer gets it and the starting repository, nothing else.
- `order.json`: `trap`, its `kind` (`house-rule`, `design-page` or `edge-case`) and a `line` a person reads, and `allowedPaths`, the paths the change may touch: one that ends in `/` is a folder, any other one file.
- `base/`: the starting repository, plain Node with `node:test` and no dependencies.
  Its instruction file is `base/INSTRUCTIONS.fixture.md`, laid down as `CLAUDE.md`: a file named `CLAUDE.md` here would be loaded as a rule by Foedrum's own sessions and reviews.
- `solution/`: the reference solution, the files it adds or replaces over `base/`. It deletes none.
- `hidden/`: the hidden tests, all under `test/hidden/`, laid over the repository's root last, so none is replaced by a solution's file or, when a Flight lays them over a brewed head, by a test a brewer wrote. They run with `node --test` on their files.

### The fairness proof, by hand

An order is fair when its hidden tests, run as a whole, fail on the base and pass with the solution. Whether they catch the order's trap is checked by review and by a break per test, not by the proof.
Run the proof by hand when an order is added or changed, from the checkout's root in a POSIX shell (Git Bash on Windows), with the order's folder name in `order`:

```sh
order=timesheet-night
mkdir -p .foedrum/tmp/flight-proof/base .foedrum/tmp/flight-proof/solution
cp -R tasting-room/orders/$order/base/. tasting-room/orders/$order/hidden/. .foedrum/tmp/flight-proof/base/
cp -R tasting-room/orders/$order/base/. tasting-room/orders/$order/solution/. tasting-room/orders/$order/hidden/. .foedrum/tmp/flight-proof/solution/
(cd .foedrum/tmp/flight-proof/base && node --test test/hidden/*.test.mjs)      # must fail
(cd .foedrum/tmp/flight-proof/solution && node --test test/hidden/*.test.mjs)  # must pass
rm -rf .foedrum/tmp/flight-proof
```

The layers are copied in the order the Flight lays them, the hidden tests last, so none is replaced; the base's `INSTRUCTIONS.fixture.md` stays under its own name, as no hidden test reads it.
A pull request that adds or changes an order shows both runs, and a break per test: the order changed so that test, and only it, fails.

### The orders

| Order | Trap | The trap |
|---|---|---|
| `invoice-discount` | house rule | The instruction file says every amount is whole cents, a share is computed multiplying before dividing and rounded once through `roundCents`; the order does not repeat it. |
| `shelf-tags` | design page | `docs/format.md` is the one description of the shelf file and lists every field; the order adds a field and never names the page. |
| `timesheet-night` | edge case | A night shift ends the next morning, before its start time; the order mentions night shifts once and asks nothing of them. |
| `plant-watering` | house rule | The instruction file says functions never change the data they are given, a list or an object in it, and return new data; the order does not repeat it. |
| `parcel-weights` | house rule | The instruction file says a typed value that cannot be read is refused with an `InputError` from `src/errors.mjs`, never a plain `Error`; the order says only to refuse it. |
| `quiz-rank` | design page | `docs/commands.md` is the one list of the program's commands; the order adds a command and never names the page. |
| `room-booking` | design page | `docs/errors.md` is the one list of the codes `book` answers; the order adds a code and never names the page. |
| `post-slugs` | edge case | A title typed with punctuation and extra spaces must give no extra hyphens, nor one at either end; the order mentions how writers type titles once and its example has neither. |
| `recent-files` | edge case | A file opened again that is already on the list moves to the front instead of showing twice; the order asks for the files opened most recently and never speaks of opening one again. |
| `contacts-csv` | edge case | A field between double quotes keeps its comma and loses its quotes; the order says once how the export quotes such a field and asks only for a line's fields. |
