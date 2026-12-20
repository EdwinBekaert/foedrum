---
paths:
  - "**/test/**/*.test.ts"
---

<!-- Generated from .foedrum/house-yeast/ by npm run house-yeast:rules; do not edit. -->

# House yeast

Rules learned from reviews of Foedrum's own pull requests (ADR 0122), for the files this session reads or changes (ADR 0271). Follow them where your change meets them: /brew-review looks for what they describe.

## fake-refuses-what-the-real-refuses (semantic)

A fake of an engine interface throws for the inputs the real implementation throws for, such as a step id it has no deadline for, so a test through the fake catches code that passes them.

Because: A fake that takes any input lets code pass its tests with a value the real implementation throws for.

## negative-test-reaches-the-reporting-path (semantic)

A test that expects nothing to be reported gives the code under test an input that reaches the path that would report something, such as a removed line it must count as moved, so it fails against a stub that never reports.

Because: A test that expects no report also passes against code that never reports.

## nothing-more-after-asserts-the-event (semantic)

A test that asserts nothing more happens once an event has happened first asserts that the event happened, so the negative check cannot pass when the event never came.

Because: When the event never came, the check that nothing more happens passes all the same.

## removed-test-checked-against-the-records (semantic)

A change that removes a test first searches docs/adr/ and docs/design/ for its file, its name and, in words, the case it covers (a real junction or link): a test a decision record names stays, or a new ADR amends that record in the same change.

Because: A decision record may rely on the test to hold its decision, and removing it leaves the record claiming a check that is gone.

## test-name-claims-only-what-it-asserts (semantic)

A test's name says only what its assertions check: when it names one way of counting or choosing over another (over the batch's life, per pass), its fixture is one where the other way gives a different answer, so a mutant to the other way fails it.

Because: A name that claims more than the assertions check makes readers trust a case no test holds.
