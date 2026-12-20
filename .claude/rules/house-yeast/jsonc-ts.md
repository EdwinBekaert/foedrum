---
paths:
  - "**/*.jsonc"
  - "**/*.ts"
---

<!-- Generated from .foedrum/house-yeast/ by npm run house-yeast:rules; do not edit. -->

# House yeast

Rules learned from reviews of Foedrum's own pull requests (ADR 0122), for the files this session reads or changes (ADR 0271). Follow them where your change meets them: /brew-review looks for what they describe.

## comment-says-why-once (semantic)

A code comment says why the code does what it cannot say itself: a constraint, a quirk or an invariant. It names no ADR, since a later record may amend the decision while the code stays: it says why in its own words and, when a reader needs more, points to the design page that owns the rule, preferably once on the module or exported symbol rather than per line. It never narrates history (before, since, no longer, amends) or lists every record that touched the code: when a decision changes, the comment is rewritten to the current one, never extended. A comment that restates the next line is removed, and the issue that asked for a change is never a reason.

Because: A later record may amend a decision while the code stays, so comments that cite records or tell history pile up and go stale.
