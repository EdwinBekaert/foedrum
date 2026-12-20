---
paths:
  - "**/test/chaos/**/*.ts"
  - "**/test/helpers/chaos*.ts"
  - "**/test/helpers/property.ts"
  - "**/test/property/**/*.ts"
---

<!-- Generated from .foedrum/house-yeast/ by npm run house-yeast:rules; do not edit. -->

# House yeast

Rules learned from reviews of Foedrum's own pull requests (ADR 0122), for the files this session reads or changes (ADR 0271). Follow them where your change meets them: /brew-review looks for what they describe.

## one-play-many-checks (semantic)

A generated scenario or chaos seed is played once, and every check that reads it reads that one play (`invariantsInScenarios` for the invariants), unless the test needs other seeds; a check that runs at every move or tick reads only the events since its last read, never the whole log again.

Because: Playing one seed again for each check, or reading the whole log at every tick, costs much of a test run and tells nothing new.
