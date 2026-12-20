---
paths:
  - "**/test/chaos/**/*.ts"
  - "**/test/helpers/chaos*.ts"
  - "**/test/property/**/*.ts"
---

<!-- Generated from .foedrum/house-yeast/ by npm run house-yeast:rules; do not edit. -->

# House yeast

Rules learned from reviews of Foedrum's own pull requests (ADR 0122), for the files this session reads or changes (ADR 0271). Follow them where your change meets them: /brew-review looks for what they describe.

## trial-store-in-memory (semantic)

A chaos or property trial plays on an event store in memory (`':memory:'`), with no folder made or removed per trial, unless what it tests is the store's file itself: a store closed and opened again from its file, as a restarted process does.

Because: A store on disk makes each trial several times slower to open, and the trials open many.
