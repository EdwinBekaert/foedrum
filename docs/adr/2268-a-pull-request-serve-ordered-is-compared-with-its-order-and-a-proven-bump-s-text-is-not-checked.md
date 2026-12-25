# 2268. A pull request serve ordered is compared with its order, and a proven bump's text is not checked

Date: 2026-12-25 · Status: Accepted · Amends [0368](0368-an-issue-changed-after-its-approval-asks-the-engineer-whether-to-continue.md) (what a claimed pull request's changes are compared with), [0373](0373-a-label-approved-order-s-brewers-read-every-comment-made-before-its-approval.md) (for a pull request serve ordered, what the check does not ask about and what the brewers read are no longer complements), [1880](1880-serve-orders-a-dependabot-bump-github-proves-and-orders-it-again-at-a-moved-head.md) and [2058](2058-serve-starts-the-later-round-of-a-reviewed-pull-request-once-it-is-ready-green-and-quiet.md) (what serve's own order of a pull request means for the order check), and [1727](1727-a-claimed-issue-s-text-is-scanned-for-secrets-before-any-brewer-reads-it.md) and [1729](1729-the-sanitizer-cleans-a-claimed-issue-s-text-of-what-is-aimed-at-an-ai-agent-and-foedrum-edits-it.md) (a proven bump's text is not scanned or cleaned)

## Context
The order check stops a batch when its issue changed after its approval: a label of someone in `users`, or a person's order.
Serve orders two kinds of pull request by itself, a proven Dependabot bump and the later round of a reviewed pull request, and its order names nobody.
The check found no approval for these, so it asked about every edit and every comment the pull request ever had.
Dependabot may edit the body of its own pull request, and the author of a reviewed one may answer the brief in a comment, so such a batch would stop for a person who had nothing to decide.

The driver also ran the check, the secret scan and the sanitizer, which is a model, before it found that a proven bump's Taster is skipped.
That spent a model on text no brewer reads, and let the sanitizer edit the body of Dependabot's pull request.

## Decision
- **The changes of a claimed pull request are compared with the moment it was ordered**, by a person or by serve, whatever labels it carries, until a person's `continue` approves later ones.
  A change after the order still asks, and that question names or counts everything no approval covers yet, comments older than the order too: a `continue` approves all of it.
- **Serve's order approves no comment for the brewers.**
  No person read them, so the comments of a pull request serve ordered stay out of the Taster's input until a person approves them.
  A `continue` does, and so does the target's intake label when someone in `users` put it on the pull request before the order: the comments last changed before that label reach the Taster, as on an issue, and later ones do not.
- **The skip of a proven bump's Taster is decided before its text is checked.**
  The head is still read first; a skipped step reads no text, so its changes ask nobody, and nothing is scanned or cleaned.

## Consequences
- An existing Brewery has nothing to change by hand.
- A Taster of a later round serve started reads the pull request's body, and of its comments only those a person approved, by the intake label or a `continue`. What its earlier rounds left open reaches it as before.

## Alternatives considered
- **Let serve's order approve like a person's.** Any stranger's comment made before the order would then reach a brewer with nobody having approved it.
- **Never check a claimed pull request's text.** Its body reaches the Taster, and its author can edit it while the batch brews.
