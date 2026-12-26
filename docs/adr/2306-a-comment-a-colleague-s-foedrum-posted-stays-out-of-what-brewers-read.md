# 2306. A comment a colleague's Foedrum posted stays out of what brewers read

Date: 2026-12-26 · Status: Accepted · Amends [0333](0333-a-brewer-s-order-holds-the-maintainers-comments.md) (a marked comment of a login in `users` is Foedrum's own in what brewers read too, and the allow-list plays that part), [0373](0373-a-label-approved-order-s-brewers-read-every-comment-made-before-its-approval.md) (the same comments are left out of what the approval approved) and [2301a](2301a-nip-refuses-a-closed-or-marked-issue-and-a-draft-marked-ready-after-an-empty-push-is-recorded.md) (a colleague's Foedrum comment no longer reaches brewers when their login is in `users`)

## Context

Brewers read the comments on their order's issues without Foedrum's own: the marked comments of the login gh uses.
A team adds its colleagues to `users`, and a colleague's Foedrum posts on the same issues under the colleague's login.
Its comments, brewers' text included, reached brewers as the colleague's own words.

## Decision

- **A marked comment is left out of what brewers read when its author is the login gh uses or a login in `users`** (`githubOrderComments` in `src/github/order-text.ts`).
- **Both conditions still hold:** a marked comment of any other login is judged as any comment, and a comment with no marker is judged as any comment, whoever in `users` wrote it.

## Consequences

- A comment a person in `users` wrote or pasted that ends in a marker line is hidden from brewers too.
- A colleague whose login is not in `users` still has their Foedrum's comments read as their own words.
- Only what brewers read changes.
  The question about an issue changed after its approval and the secret scan of a claimed issue still leave out only the marked comments of gh's own login, so a colleague's Foedrum comment can still stop a batch for either.
- An existing Brewery need do nothing.
- Design: [security](../design/security.md) and [how a brewer runs](../design/recipes/how-a-brewer-runs.md).

## Alternatives considered

- **Leave out every marked comment, whoever wrote it:** anyone can write a marker, so a maintainer's words could be hidden by pasting one.
