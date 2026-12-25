# 2244e. An attempt's inputs and limits take named options, one reader reads blobs in parts, and no schema runs engine or brewer code

Date: 2026-12-25 · Status: Accepted

## Context

`inputsOf` took 27 parameters by position and `attemptLimits` 14.
`inputsOf` decided which kinds of input to leave out, and then decided each kind again to build it.
`attemptLimits` picked the out doc's schema with a ternary nested once for each schema name.
The decision records list and the older tests list each parsed `git ls-tree` and split its blobs into parts for `git cat-file`.
Files in `src/schemas/` ran code of the engine and of the brewer layer, and files in `src/engine/` took the helpers of the input texts from the brewer layer.

## Decision

- `inputsOf` takes one object of named options, `InputsOptions`, and decides in one place what each kind of input gives: nothing, when there is no value for it, or the planned inputs.
- `attemptLimits` takes one object of named options, `LimitsOptions`, and `outDocSchemaOf` picks the out doc's schema in a `switch` on its name.
- `filesListed` and `readBlobs` in `src/workspace/git-blobs.ts` are the listing's parser and the reading in parts that both lists use, and git itself is the caller's.
  A caller says how much one part may print and how one part is printed.
  A part whose caller answers that git was stopped for printing too much is read again in halves, and a blob that is too big even alone is left out.
  The decision records list reads in parts of 3 MiB, gives no such answer, so any failure of git fails it, and it fails on a blob that is not text.
  The older tests list reads in parts of 16 MiB, gives that answer, and leaves out a blob that is not text.
- The limits and filters of the input texts are in `src/formats/input-text.ts`.
- No file in `src/schemas/` runs code of `src/engine/` or `src/brewers/`:
  - `learningListOutDocOf` is in `src/engine/learning-list-doc.ts` and builds on `Listed`, which `src/schemas/learning-list.ts` exports.
  - `neverGiven` and the two flags it names are in `src/schemas/primitives.ts`, and `src/brewers/claude-command.ts` imports the flags from there.
  - The names the runner sets on a brewer, `brewerForcedEnv` and `isRunnerSetName` are in `src/schemas/runner-env.ts`, and `brewerBaseEnv` reads its names from there.
- No old path exports a moved name again.

## Consequences

- Every attempt gets the same inputs, limits and out doc schema, and brewer files, agent settings and learning lists are accepted and refused as before, so an existing Brewery has nothing to change by hand.
- A call of `inputsOf` or `attemptLimits` names what it sets and leaves the rest out.
- The house-yeast rules are still read with one `git cat-file` call under the limit of an input, and share only the parser of its output.
- The engine still imports other code of the brewer layer, which this decision leaves where it is.
- Older records that place a moved function are not edited: `brewerForcedEnv` ([0109](0109-a-brewer-s-git-holds-no-push-credential.md), [0177](0177-brewers-run-without-claude-s-auto-updater-and-nonessential-traffic.md)) is in `src/schemas/runner-env.ts`.

## Alternatives considered

- **Keep the parameters by position:** a call that sets a late one writes `undefined` or a default for each one before it.
- **Move `learningQuestion` and `leftOutLine` into the schemas:** the schemas would hold the text of the question the engine asks a person.
- **Copy the runner-set names into the schemas and keep the layers in the engine:** a variable added to a layer and not to the copy would pass an agent's `env`.
