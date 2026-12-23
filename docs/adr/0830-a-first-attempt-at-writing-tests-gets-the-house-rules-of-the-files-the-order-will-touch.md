# 0830. A first attempt at writing tests gets the house rules of the files the order will touch

Date: 2026-12-23 · Status: Accepted · Amends [0169](0169-house-yeast-rules-reach-a-batch-s-brewers-by-scope-and-lens.md) (a step that writes the tests and has changed nothing yet gets more than the rules that name no file) and [0268](0268-the-brewers-that-write-a-change-get-the-house-yeast-rules-of-every-lens.md) (before the batch changed a file, the files such a step's rules are chosen for are those the order is expected to touch, not the change so far)

## Context
House-yeast rules are chosen for the files the batch changed so far (ADR 0169, ADR 0268).
On a batch's first writing attempt nothing has changed, so it got only the rules that name neither files nor a language, and ADR 0268 left that gap open.
The first brewer to write tests therefore started without the test rules, and reviews found the same mistakes again.
On the Brewery's records from 10 to 23 December, none of 192 first attempts at writing tests was given any of the 22 test-design rules, and 59 of the 162 findings in those batches' first test reviews named one of them (#830).
The files the order touches are known before anything changes: the Maltster's map lists them, or a sub-order's plan entry does, and the list of older tests already reads them.

## Decision
- A step that writes the tests is one whose brewer's out doc schema is `gauge` or `nip`, whatever the brewer is called.
- While git lists no change from the start of the batch's change to the attempt's worktree's start, such a step's rules are chosen for the files the order is expected to touch.
- Those hold the paths the Maltster's map names, for a step that reads the map, even when it names none; else the paths of the batch's plan entry. They are the paths the list of older tests is made from.
- They also hold the test files the base has in the test areas of its test map, in the modules those paths fall in by their code or test area, or in every module when they fall in none, as when there is no path.
- With no readable test map, or no test file at the base, the paths alone choose, and the attempt runs.
- Once git lists a change, the changed files choose, also when the change only deletes files: a deleted file matches no rule, so the step then gets only the rules of every file.
- A step set to `"everywhere"`, a Taster, a plan step, a step in a folder of checkouts and every other brewer get what they got.
- The rules are read at the commit the change starts at, have no token budget on a writing step and are recorded on `step.finished`, as before.
- A prove attempt chooses its source's rules the same way, from the map or plan entry its source read.
- The default Gauger, Nipper, Cellarman and Microbiologist's reproduce brewer say that the rules are lessons to respect while they work, not the task and not a list of what to do, and that the order says what to do, all of which they do also where no rule speaks. All but the Cellarman also say that before any file has changed, the rules are chosen for the files the order is expected to touch.

## Consequences
- A first attempt at writing tests gets the test rules even when the map names no test file.
- It can get rules for files the change ends up not touching, and miss those for files the map and the plan entry did not name.
- Its prompt grows by those rules, with no budget.
- With a test map, such an attempt lists the base's files with one more git call in the clone; git is stopped past 16 MiB of listing, which refuses the plan.
- The test files of a test map's kinds are in no test area, so they choose no rule.
- A Brewery need do nothing: the choice is the engine's, for its own brewers of either schema with `"houseYeast": true` too.
  A Brewery that keeps its own file of one of the four brewers keeps its wording, and can copy the new sentences.
- Whether the rules bring the findings down is to be counted again over the batches brewed with this.

## Alternatives considered
- **Only the paths of the map or the plan entry:** they often name no test file, so the rules scoped to the tests would stay out.
- **The plan entry alone, as ADR 0268 suggested:** a batch with no plan has none.
- **Knowing the step by its brewer's name:** a Brewery's own brewer that writes tests would not get the rules.
- **Taking the expected files whenever no changed file is left to match:** a change that only deletes files has begun, and its own files should choose.
