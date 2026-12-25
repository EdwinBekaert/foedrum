# 2226d. The Barkeeper changes the counts and gives the Nipper small work

Date: 2026-12-25 · Status: Accepted · Amends [2226a](2226a-the-engineer-hands-the-barkeeper-each-right-by-kind.md) (two more kinds, `settings` and `nipper`; `concurrency` is no longer refused, and an issue with no batch can be ordered with `nip`), [2226b](2226b-the-log-keeps-each-decision-of-the-barkeeper-and-what-a-person-decided-stands.md) (a pause, a wind-down and a rank of a person refuse a nip, and no decision refuses `concurrency`) and [2226c](2226c-foedrum-once-runs-what-the-engineer-asks-and-every-text-says-who-typed-it.md) (`foedrum once` runs a nip on an issue with no batch, so not every order stays refused)

## Context

Two things the engineer does often are no command on a batch: changing how much brews at once, and starting a small fix on an issue they just wrote.
Both reach further than the other kinds.
The counts are written to the file serve follows at every tick, and an order hands an issue's text to brewers, which only the Brewery's `users` may start.

## Decision

- The kind `settings` covers `concurrency`. The right is checked, the file read and written and the old and new counts recorded in one transaction, so a refused command and a failed write leave neither.
- The kind `nipper` covers `recipe <issue> nip` on an issue that never had a batch, in the Brewery and in a target repository. `order`, every other recipe and an ended or cancelled issue stay refused.
- Before anything is claimed or ordered, the issue is read from GitHub and refused unless only `users` opened it, renamed it, edited its body and wrote the comments its brewers would read. What cannot be read refuses it, as does a label of another recipe.
- The order is dated before that read, so a later change of a claimed issue asks the engineer.
- A person's pause, wind-down and rank hold against a nip; `foedrum once` passes them and the right, and nothing else.

## Consequences

- The check reads logins. An issue the Barkeeper or Foedrum filed under the engineer's login passes it, so a command that files issues for the Barkeeper must record each, and `nipper` must refuse those from then on.
- A Brewery issue is not checked again after its order, as for any Brewery order.
- The archive names batches by folder, so a target repository whose alias changed since its batch was archived is not found there.
- An archived batch is known only while its folder is there. Once rack has deleted it, by default when it is more than 180 days old ([ADR 0383](0383-rack-archives-finished-batches-and-deletes-old-archive-folders-and-temporary-files.md)), its issue counts as one that never had a batch, and a nip orders it; who wrote its text is still checked.
- **Migration:** none. No file of a Brewery changes, and an existing log holds neither new kind.

## Alternatives considered

- **A kind for every command:** most of what reaches far, `order`, `brew` and `init` among them, has no shown use.
- **Order through `order` under `nipper`:** it would take any recipe, and an ended issue.
- **Check the opener alone:** an outsider's comment or an edit would reach a brewer on the Barkeeper's order.
