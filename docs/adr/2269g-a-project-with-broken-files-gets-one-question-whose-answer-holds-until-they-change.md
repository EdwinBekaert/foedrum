# 2269g. A project with broken files gets one question, whose answer holds until they change

Date: 2026-12-29 · Status: Accepted · Amends [0032](0032-routing-deadline-for-ordered-batches.md) (an answer also sends a batch back to Ordered with a routing deadline, and gives one to each batch that waited), [0383](0383-rack-archives-finished-batches-and-deletes-old-archive-folders-and-temporary-files.md) (rack keeps the finished batch whose answer a repository still holds, with its group), [1308a](1308a-a-stop-s-fingerprint-is-its-structure-worked-out-on-read-and-the-fold-keeps-each-batch-s-stops.md) (the fingerprint of broken files is `broken_project:<repo>`, with no step), [2226a](2226a-the-engineer-hands-the-barkeeper-each-right-by-kind.md) (`other-version` joins what cannot be handed over), [2226b](2226b-the-log-keeps-each-decision-of-the-barkeeper-and-what-a-person-decided-stands.md) (the table of what stands covers `answer again` and `answer cancel`), [2226c](2226c-foedrum-once-runs-what-the-engineer-asks-and-every-text-says-who-typed-it.md) (`foedrum once` may also answer `replace`), [2269e](2269e-a-repository-s-own-files-count-for-its-orders-at-the-commit-its-batch-records.md) (a repository whose files are broken no longer only holds its new orders: one of them asks, and an answer can put other versions in place of the broken files) and [2269d](2269d-a-recipe-s-choice-records-the-base-and-a-repository-s-own-file-holds-its-batch.md) (`batch.recipe_chosen` also records the files it replaced)

## Context

ADR 2269e holds the new orders of a repository whose own files do not load, with a line that names the file and its problem.
Each held order then ran into its routing deadline and went Stuck by itself, and the engineer had no way to go on but to merge a fix or to turn every file of the repository off.

## Decision

- **One order asks.** When the routing of a new order reads broken files at the base, that batch goes Stuck with `broken_project`, which names the repository, every broken file, what is wrong with each and the version there is in its place.
  While it waits, the repository's other new orders are not routed, do not run into their routing deadline and name the asking order.
  Running batches of the repository and the orders of every other repository go on.
- **Three answers.** `again` reads the base again, `replace` runs the Brewery's or default version of each broken file, and `cancel` ends the asking order.
  `replace` is offered only when each broken file has another version and nothing is wrong that no file of the list holds.
  It replaces those files and no other.
- **The answer is kept per repository**, with a digest of all its own files.
  A later order runs on it with no question while that digest is the same, whatever else the base gained, and any change of those files asks again.
  Each choice records the files it replaced, so a running batch keeps them after a restart and its status comment says so.
  It holds for `foedrum recipe`, `foedrum brew` and a planner's recipe lists too; a planner's out doc is held to the lists with the answers as they were when its attempt recorded their commits.
  The answer is folded from the events of the batch that gave it, so rack does not archive that batch, nor its group, while the answer is the repository's latest one that replaced files.
- **No answer picks a version by itself**, also not at a reminder.
- **A reply answers too.** A comment on the Brewery issue that is `/foedrum answer <word>` alone, of a login in `users`, unedited and made after the question, is taken once.
  No other text of a comment is read.
- **`replace` is the engineer's.** It sets aside a repository's own rules, so no right of the Barkeeper covers it; `foedrum once` runs it on the engineer's word.
  `again` takes the right `retry` and `cancel` the right `cancel`.

## Consequences

- The text of a broken file reaches a comment of the Brewery only as the problem lines, escaped, with each line that looks like a secret left out, and cut at 500 characters each and 50 files.
- A reply is dated by GitHub and the question by the engine's machine, so a reply made within the difference of their clocks after the question is not taken.
- While one question is open, the repository's later orders wait also when the files were fixed in the meantime, until someone answers.
- An existing Brewery need change nothing by hand: no setting or file of it changes.
  A repository whose files are broken now gets the question in place of orders that each go Stuck on routing, and a Barkeeper that holds `retry` or `cancel` may give `again` or `cancel` with no new grant.

## Alternatives considered

- **A question for each order.** The answer is about the repository's files, so the engineer would give it once for each order.
- **Replacing without asking.** An order would be brewed by rules other than its repository's, silently.
- **A version picked for each file.** More to answer, for a case a fix of the file answers better.
