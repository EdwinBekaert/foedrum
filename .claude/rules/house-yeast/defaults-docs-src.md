---
paths:
  - "**/defaults/**"
  - "**/docs/**"
  - "**/src/**"
---

<!-- Generated from .foedrum/house-yeast/ by npm run house-yeast:rules; do not edit. -->

# House yeast

Rules learned from reviews of Foedrum's own pull requests (ADR 0122), for the files this session reads or changes (ADR 0271). Follow them where your change meets them: /brew-review looks for what they describe.

## named-doc-pages-are-a-start (semantic)

The doc pages an order or step names are only a start: when behaviour changes or goes, search all docs except decision records for the old words, names and deleted files, update each page that states them, and hand over any stale page the step may not touch.

Because: Batches repeatedly found stale statements on pages that neither the order nor the step's input had named.
