# 1192b. A receipt records tool errors by tool family

Date: 2026-12-10 · Status: Accepted · Amends [0172](0172-an-attempt-s-receipt-from-its-stream.md) (`toolErrors` was a count of the tool results that came back as an error, apart from denied calls: it is now a list per tool family)

## Context
Issue #278 asks that a later reader can tell what an attempt's tool errors were, not only how many.
A receipt names the family and the refused command prefixes of a denied call, and says nothing of where its errors came from: two failed reads and a failed `npm` call are one `3`.

## Decision
- **`Receipt.toolErrors` is a required list of `{ tool, count, prefixes }`,** one entry per tool family, in the order each family first erred, empty when no call erred. It has the shape of `denied`, with `prefixes` where a denial has `refused`.
- **The stream counts each error by its call's family.** The family is read from the call the result answers, its name cut as a denied family's is. An error whose call was never seen is counted under `unnamed`, so the total still adds up. A denied call is a denial and no error, as before.
- **A shell's errors keep its command prefixes,** the first one or two plain words of the command, none that looks like a secret, each once, at most five per family ([ADR 0172](0172-an-attempt-s-receipt-from-its-stream.md)). A file tool keeps none. The schema holds each prefix to one or two plain words, as a denied prefix is.
- **A resumed run's receipt merges both runs' families** in the order each first erred, with the counts added and each prefix once, up to five.
- **A learning list's evidence keeps its wording:** `N tool errors` is the sum of the counts over the families.

## Consequences
- Every writer of a receipt and every stored `step.finished` holds the list; `schemas/event.json` holds its schema.
- The tool name and the command prefix are the model's text, stored and later quoted: the schema's one-or-two-plain-words rule is what holds them.

### Migration
- None until the first publish: a receipt written with a count is no longer read.

## Alternatives considered
- **An optional list beside the count:** a new stored field is required, and a second reading of the old one is kept for data nothing yet holds.
