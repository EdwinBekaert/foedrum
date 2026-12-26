# 2301a. `nip` refuses a closed or marked issue, and a draft marked ready after an empty push is recorded

Date: 2026-12-26 · Status: Accepted · Amends [2226d](2226d-the-barkeeper-changes-the-counts-and-gives-the-nipper-small-work.md) (`nipper` also refuses a closed issue and one with a Foedrum marker, which takes the place of recording each issue Foedrum files), [2292c](2292c-a-person-s-hold-ends-whatever-the-latest-push-of-its-pull-request-did.md) (a draft Foedrum made itself is read too after a push that pushed nothing) and [0350](0350-a-brewed-pull-request-is-a-draft-until-its-merge-brief-and-the-next-line-follows-the-brief.md) (the `Next:` line of a pull request the log knows is ready says nothing of marking it ready)

## Context

`nip` hands an issue's text to brewers on the Barkeeper's order, and it judged who wrote that text by logins alone.
An issue Foedrum files opens under the login gh uses, so a brewer's text in it passed the check.
A closed issue was ordered too.

After a push that pushed nothing no brief comes, so only a person marks a draft ready.
The intake did not read a draft Foedrum made itself, so surfaces went on saying to mark it ready after a person had.

## Decision

- **`nip` refuses a closed issue.**
- **`nip` refuses an issue whose body has a line that is a Foedrum marker and nothing else**, spaces and the line ending aside, whichever login in `users` opened it.
  This takes the place of reading the order marker of an archived batch at the end of a body.
- **Each intake pass of `foedrum serve` also reads a draft Foedrum made itself** while the latest push pushed nothing and the pull request is still its batch's own, and records the ready mark once it is ready.
  For a pull request that never had a brief the mark is of brief 0.
- **The `Next:` line of a pull request Foedrum follows no more, which the ledger opened, whose marks say it is ready and which waits for nothing else, says to review and merge it without a merge brief.**
  One the ledger did not open keeps `or mark it ready yourself`.

## Consequences

- The marker does not catch an issue a schedule or rack opens, which carries none, nor one the Barkeeper files through `gh` itself.
  A command that files issues for the Barkeeper, where one is built, must mark each.
- A comment a colleague's Foedrum posted still counts as the colleague's, so its text can reach brewers: only the marked comments of gh's own login are left out.
- An issue a person wrote that has a marker on a line of its own, such as one copied from an issue Foedrum filed, is refused too.
- A later push of a pull request that had a brief turns it back into a draft after such a ready mark; one that never had a brief gets no draft mark before its first.
- **Migration:** none. No file of a Brewery changes and no event changes its shape.
  The first pass records each draft that was marked ready already.

## Alternatives considered

- **Record each issue Foedrum files in the event log, and have `nipper` read that record:** rack's archive forgets a batch's events, and a colleague's log is not this one's, while the marker stays in the issue's body.
- **Give the issues of a schedule and of rack a marker too:** no brewer writes their text.
- **Also refuse an issue with a marked comment by another login in `users`:** the same comments reach brewers on every order, so a fix in `nipper` alone would cover one way in.
