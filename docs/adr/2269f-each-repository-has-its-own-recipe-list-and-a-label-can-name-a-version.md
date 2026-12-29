# 2269f. Each repository has its own recipe list, a label can name a version, and a limit counts per version

Date: 2026-12-29 · Status: Accepted · Amends [0217](0217-a-recipe-s-concurrency-and-the-open-order-limit-hold-what-the-intake-starts.md) (a recipe's `concurrency` counts the batches on one version of its file, and the intake's pass reads a repository's base to tell which), [0232](0232-foedrum-mash-routes-an-issue-to-the-innkeeper-whose-question-the-answer-chooses-the-recipe-by.md) (the Innkeeper's question says where each option comes from), [0365](0365-a-recipe-has-a-type-mash-or-brew.md) (a sub-order's recipe is one of its own repository's list), [0375](0375-every-recipe-offered-as-a-choice-carries-guidance-the-models-that-choose-read.md) (each recipe offered also says where it, its brewers and its lenses come from, listed per repository for a plan over several), [1758](1758-limits-hold-answers-and-continued-stuck-orders-held-pushes-retry-ci-step-named-counts-live.md) (an answer is held at the limit of the version it chooses), [2269b](2269b-one-object-answers-for-recipes-brewers-and-lenses.md) (the object is also asked for one version of a recipe file, and for the list of a repository) and [2269e](2269e-a-repository-s-own-files-count-for-its-orders-at-the-commit-its-batch-records.md) (a label can name the version of the recipe file it takes, and a planner reads the files of other repositories too)

## Context

ADR 2269e made a repository's own files count for its orders, so one recipe name can now stand for up to three files: the project's, the Brewery's and Foedrum's default.
The closest one always won, so an order could not ask for another.
A step that plans for several repositories was given one list, the one of the batch that asked, though each sub-order runs with the files of its own repository.
A recipe's `concurrency` counted batches by name, so a repository's own recipe and the Brewery's of the same name held each other.

## Decision

- **A label can name a version.** `recipe:<name>` takes the closest version, as before.
  `recipe:project/<name>`, `recipe:brewery/<name>` and `recipe:default/<name>` take exactly that version of the recipe file, with the closest version of each brewer and lens it names.
  A version that is not there leaves the order unrouted, naming the versions there are, and no other version stands in.
  It gets past no broken project file and no turned-off name, that of a brewer or lens the version needs included: the load checks the needs of the closest versions alone, so a named version is checked when it is chosen.
- **What is kept by a recipe's name ignores the version:** a stocktake's findings, the learning run a schedule asked for, the attempt a rule of the recipe is proved on, and the Innkeeper's answers a `foedrum mash` override leaves out.
- **Each repository has its own list.** In a Brewery of several repositories, a step that names recipes for orders, the plan lenses that review a plan included, is given the recipes of type `brew` of each repository apart.
  A plan, a stocktake's walk-through and a pilot's panel hold each order to the list of the repository it names.
  A repository whose files are broken is listed as broken, and no order can be planned for it; the others go on.
  A step that chooses the recipe of its own batch, and a held step, are given one list.
- **Each list says where its files come from**, for the recipe, its brewers and its lenses, and the Innkeeper's question says where each option comes from.
- **One commit per list.** The batch's own repository is read at the commit the batch recorded.
  Another is read at the commit of the attempt's checkout of it; for an attempt in one repository's worktree the driver reads its base as the attempt starts and records it on `step.started`, as `bases`.
  A resumed session keeps the commits of the attempt it continues, and a plan lens takes its planner's, so the plan is checked and reviewed against what its planner was given.
  A repository with no commit recorded is listed with the Brewery's and the default recipes.
- **A limit counts per version.** The `concurrency` that holds is that of the version an order takes.
  A project's version counts the batches of its repository on it; the Brewery's and the default version count the batches on them in every repository.

## Consequences

- The description and guidance of one repository's recipes, and the names of its brewers and lenses, reach the prompt that plans for the others ([security](../design/security.md)).
- An attempt whose other base cannot be read fails retryably and does not start.
- The intake's pass reads the base of each repository whose files count and that has a sub-order or an Ordered batch with a recipe label in it.
- `foedrum status` reads no repository's files, so its limit line for a project's version is judged by the Brewery's or default recipe of the name, or left out.
- An existing Brewery need change nothing by hand, unless it relied on a Brewery or default recipe's `concurrency` to hold a repository's own recipe of the same name: that limit no longer holds it, so it sets `concurrency` in the repository's recipe file.

## Alternatives considered

- **Read each other repository's base when the list is built:** nothing would record the commit, so a base that moved would check the plan against a list its planner never had.
- **One list for all repositories:** a sub-order could name a recipe its own repository does not have, or lack one it has.
- **A limit per name, as before:** a repository's own recipe would be held by batches of other files.
