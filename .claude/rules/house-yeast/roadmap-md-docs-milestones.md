---
paths:
  - "**/ROADMAP.md"
  - "**/docs/milestones/**"
---

<!-- Generated from .foedrum/house-yeast/ by npm run house-yeast:rules; do not edit. -->

# House yeast

Rules learned from reviews of Foedrum's own pull requests (ADR 0122), for the files this session reads or changes (ADR 0271). Follow them where your change meets them: /brew-review looks for what they describe.

## milestone-scope-follows-every-place-that-lists-it (semantic)

A change to what a milestone holds or to its status updates every place that states it in the same change: its ROADMAP.md row, its page under docs/milestones/ (the header line that says when it closed) and its row in docs/milestones/README.md.

Because: Several places state what a milestone holds, and one left behind contradicts the others.
