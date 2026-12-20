---
{
  "id": "amounts-in-cents",
  "scope": { "globs": ["billing/**"], "language": "typescript", "lens": "correctness" },
  "kind": "semantic",
  "source": "https://github.com/acme/billing/pull/42#discussion_r1",
  "because": "A float cannot hold every amount of money exactly.",
  "doNotApplyWhen": {
    "when": "the number is an exchange rate, which is no amount",
    "case": "the rate table of pull request 51",
  },
  "created": "2026-10-15",
  "status": "active", // retired rules stay for their history
}
---
In `billing/`, amounts are integers in cents; never use floating point for money.
