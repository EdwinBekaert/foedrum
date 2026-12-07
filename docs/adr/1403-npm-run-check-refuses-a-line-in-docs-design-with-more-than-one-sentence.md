# 1403. `npm run check` refuses a line in `docs/design/` with more than one sentence

Date: 2026-12-07 · Status: Accepted · Amends [0149](0149-docs-layout-a-map-and-one-page-per-concept.md) (its "one sentence per line" is now checked, and the pages hold it)

## Context
Git merges text line by line. A design page held a whole paragraph on one line, so two batches that each changed a different sentence of the same paragraph conflicted, and each conflict cost a round. The longest line was 9,805 characters, in `docs/design/humans/github.md`. About half of the conflicts the batches hit on 2026-12-03 were in design pages (`lifecycle.md` 3, `states.md` 2, `github.md` 2). ADR 0149 already asked for one sentence per line, and nothing held the pages to it.

## Decision
- **Every Markdown page under `docs/design/` has one sentence per line.** The pages were reformatted by adding line breaks and nothing else.
- **A list item or a table row stays one line**, since a table row cannot be split. A line inside a fenced code block is left as it is.
- **A step of `npm run check` refuses a line with more than one sentence** (`scripts/check-sentence-lines.ts`), naming the page and the line, so the push gate and CI run it too. It is a step of the check and not a house rule, since a house rule is read by a model and this is a pattern of text.
- **A sentence ends at `.`, `!` or `?` followed by a space and a capital letter.** A dot with no space after it ends nothing: a version (`2.38`), a path (`github.md`), a name (`Foo.Bar`). `e.g.` and `i.e.` end nothing. An inline code span is hidden first, so a full stop inside it ends nothing. The full stop after `ADR 0164` does end a sentence.
- **A reformat proves it changed no word.** `node scripts/check-same-words.ts <full commit id>` reads each Markdown page that git tracks in `docs/design/` at that commit and in the working folder, and fails naming a page whose words differ once whitespace is collapsed.
- **`docs/adr/`, the glossary and `CLAUDE.md` stay as they are.** A record is never edited once accepted (ADR 0149's layout, the house rule `a-new-adr-leaves-older-records-alone`), and the glossary and `CLAUDE.md` are one line per entry, which git merges without a conflict.

## Consequences
- A brewer that writes a design page starts a new line after each sentence, as `CLAUDE.md` says, and a page that does not fails `npm run check`, which sends the change back to it.
- A page keeps its prose as lines of one sentence, so two batches that change different sentences of a paragraph merge.
- The rule is a text pattern: a sentence that ends in a way the pattern does not see (a closing bracket or a quote before the space, a lower-case word after it) is not seen as two, and one that does (`vs. Foo`) is rewritten.
- **An existing Brewery:** nothing by hand. The step is in Foedrum's own `npm run check`, and no default prompt or recipe changes.
- The conflicts in `docs/design/` per batch are measured a week after the merge, from the replays, against the counts above.
