---
{
  "id": "comment-says-why-once",
  "scope": {
    "globs": [
      "**/*.ts",
      "**/*.jsonc"
    ],
    "lens": "design-conformance"
  },
  "kind": "semantic",
  "source": "the maintainer on 2026-12-06: 4,140 comment lines in src cite an ADR, 754 blocks cite two or more, and in two weeks 297 changes extended a comment with one more ADR number, under the retired comment-cites-the-adr-that-decides",
  "because": "A later record may amend a decision while the code stays, so comments that cite records or tell history pile up and go stale.",
  "created": "2026-12-06",
  "status": "active"
}
---
A code comment says why the code does what it cannot say itself: a constraint, a quirk or an invariant. It names no ADR, since a later record may amend the decision while the code stays: it says why in its own words and, when a reader needs more, points to the design page that owns the rule, preferably once on the module or exported symbol rather than per line. It never narrates history (before, since, no longer, amends) or lists every record that touched the code: when a decision changes, the comment is rewritten to the current one, never extended. A comment that restates the next line is removed, and the issue that asked for a change is never a reason.
