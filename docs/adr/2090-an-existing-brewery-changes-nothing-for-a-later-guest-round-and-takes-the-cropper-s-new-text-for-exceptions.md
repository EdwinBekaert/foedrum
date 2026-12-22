# 2090. An existing Brewery changes nothing for a later guest round, and takes the Cropper's new text for exceptions

Date: 2026-12-22 · Status: Accepted · Amends [1209](1209-a-later-round-of-a-guest-tasting-judges-the-earlier-findings-and-reads-the-new-commits.md) (its consequences say what an existing Brewery does) and [2061](2061-the-cropper-proposes-a-do-not-apply-when-for-a-rule-argued-as-not-applying-in-more-than-one-batch.md) (likewise)

## Context
A record that changes how a working Brewery behaves says what an existing Brewery must change by hand, and neither 1209 nor 2061 does.

## Decision
- For the later round of a guest tasting, an existing Brewery changes nothing.
- A Brewery with its own `cropper.md` gets no exception proposals until it takes the text of `defaults/brewers/cropper.md` about them.

## Consequences
- A Brewery that uses the default Cropper changes nothing.
