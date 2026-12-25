# 2268b. order, recipe and brew refuse the number of a pull request

Date: 2026-12-25 · Status: Accepted · Amends [1208a](1208a-foedrum-pr-claims-an-open-pull-request-and-holds-its-batch-to-the-head-a-person-approved.md) (a pull request no batch claimed before is refused too, not only one ordered again) and [0105](0105-foedrum-order-orders-an-issue-again-as-a-human-command-recorded-on-batch-ordered.md) (a person's order of a target issue reads it first)

## Context
Only `foedrum pr` may order a pull request, since it records the head a person approves and routes to `guest-tasting`.
The refusal of any other order looked at the batches the Brewery already had, so the first order of a pull request passed.
On 25 December 2026 `foedrum brew` of an open pull request's number, in a ladder repository, claimed it as an issue, assigned it, commented on it, and offered recipes that build code from its text.

## Decision
- **An order of a target repository's number reads whether it is a pull request's before it claims anything**, and refuses one, naming `foedrum pr`.
  It is one place, `orderIssue`, which `order`, `recipe` and `brew` share; `foedrum pr` itself skips the read, since it read the pull request.
- **A number GitHub does not answer for is refused with GitHub's reason**, and claims nothing.

## Consequences
- A person's order of a target issue costs one more request. Serve's intake is unchanged: it already leaves pull requests out of its listing.
- An existing Brewery has nothing to change by hand.
