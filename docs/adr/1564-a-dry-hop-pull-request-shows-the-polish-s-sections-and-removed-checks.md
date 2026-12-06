# 1564. A dry-hop pull request shows the polish's sections and removed checks

Date: 2026-12-06 · Status: Accepted · Amends [1510](1510-dry-hop-polishes-an-order-that-keeps-what-the-code-does.md) (the `polishing` out doc takes the pull request's sections, the polish reads its earlier sections, and the pull request shows its removed checks), [0167](0167-a-brewed-pull-request-follows-one-layout-and-opens-as-a-draft-unless-every-taster-approves.md) (the body's layout gains `## Removed checks`, and a polish writes the sections as a `pullRequest` brewer does) and [0353](0353-a-fix-round-s-cellarman-reads-its-earlier-sections-and-returns-them-for-the-whole-change.md) (the polish reads its earlier sections as the Cellarman does)

## Context
A pull request's How it works, See it and Before/After come from the Cellarman's out doc (`pullRequest`, ADR 0167).
Dry-hop has no Cellarman: its polish does the order's work (ADR 1510), but its out doc (`polishing`) had no sections, so every dry-hop pull request said `No How it works: the Finer wrote none.`
Its table of removed checks, each with the test that holds it now, reached the test-design Taster and no reader of the pull request.
Dry-hop's pull requests #1525, #1533, #1537, #1543 and #1545 said nothing of what moved where.

## Decision
- **The `polishing` out doc takes the Cellarman's sections**: `howItWorks`, `seeIt` and `beforeAfter`, with the same limits, from one shared set of fields in `src/schemas/out-doc.ts`, so the two out docs cannot drift apart.
  The engine reads a done out doc of either schema for the sections, and the body builder takes the latest step that wrote any, as before: in Dry-hop that is the polish.
- **`defaults/brewers/finer-polish.md`** asks for the sections as the Cellarman's prompt does: a Mermaid picture when the change has a shape, such as tests moving from integration to unit tests, and Before/After where a reader can compare, such as a test's time at the base and at HEAD.
  It gets the input `earlierSections`, as the Cellarman does, so a round back returns the sections updated for the whole change.
- **The body adds `## Removed checks`** after How it works, when the latest done polish took a check away: a table `| Removed check | Held by now |`, its cells made safe as Before/After's are.
  It shows 20 rows at most, since 100 rows of two cells could pass GitHub's body limit, then `and <k> more removed checks: the polish's out doc lists them`.
  A polish that took no check away adds no heading.

## Consequences
- A dry-hop pull request says what moved where and which test holds each check it took away; a reviewer no longer opens the out doc for it.
- **An existing Brewery** need do nothing by hand: serve reads Foedrum's default brewers at its start. A Brewery with its own copy of `finer-polish.md` gets no sections until it asks for them.

## Alternatives considered
- **A schema of its own for the polish's sections.** Two copies of the same fields and limits would drift.
- **Every removed check in the body.** At 100 rows of two 200-character cells the table alone could pass GitHub's limit, and the rest of the body would lose its room.
