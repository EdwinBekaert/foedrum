# 1725. A house-yeast rule says why it exists and when it does not apply

Date: 2026-12-20 · Status: Accepted · Amends [0015](0015-house-yeast.md) (a rule's metadata also holds why it exists and, optionally, when it does not apply), [1189](1189-the-learning-list-proposes-curating-the-house-yeast-merging-combining-and-retiring-rules.md) (a `combine` also says why its rule exists), [0122](0122-house-yeast-for-foedrum-s-own-reviews-candidates-in-the-main-checkout-rules-per-lens.md) (a candidate also says why its rule exists), [0437](0437-a-taster-can-report-a-house-yeast-rule-as-wrong-and-a-writer-s-rules-are-not-cut-for-a-budget.md) (a Taster reads a rule's exception before it holds a change to the rule), [1190a](1190a-a-learning-list-proposal-names-the-repository-scope-and-field-it-is-written-to.md) (a proposed rule also names why it exists, which its option shows) and [1192g](1192g-a-proposed-rule-reaches-a-proof-attempt-s-prompt-before-a-person-accepts-it.md) (a proof attempt reads the proposal's `because` with its text) · Amended by [2061](2061-the-cropper-proposes-a-do-not-apply-when-for-a-rule-argued-as-not-applying-in-more-than-one-batch.md) and [2194f](2194f-why-a-rule-exists-is-one-line-of-at-most-300-characters.md)

## Context
A rule's frontmatter says where it holds and where it came from, not why it exists or when it does not apply.
A Taster could hold a change to a rule or report the rule as wrong ([ADR 0437](0437-a-taster-can-report-a-house-yeast-rule-as-wrong-and-a-writer-s-rules-are-not-cut-for-a-budget.md)), but had no stated exception to read: the rule that keeps older decision records unedited had no way to say that the index rebuild of a milestone's last call is fine.

## Decision
- Every rule carries `because`, one plain sentence on why it exists.
  It is required: before the first publish there is no file to keep reading without it.
- A rule may carry `doNotApplyWhen`, `{ "when": "...", "case": "..." }`: one plain sentence, and the case it came from.
  It is optional by design, since most rules have none.
- A reader sees both after the rule's text, as `Because: ...` and `Do not apply when: ... (case: ...)`, so a Taster's input and the session rule files carry them.
- Before a Taster holds a change to a rule, it reads the rule's `Do not apply when`; when the change is that case, it does not hold it, and names the exception in its review.
- The learning list refuses a proposed rule or a `combine` without `because`, the option shows it to the person, and the accepted rule file holds it.
- A candidate of `/brew-review` carries `because`, and the proposed rule takes it from the newest candidate.

## Consequences
- Each rule costs more tokens of a reviewer's budget, so fewer rules fit and more are cut.
- A batch that started before this change reads rules without `because` at its start, so every one is listed as invalid until that batch ends; the same goes for a rebuild or a proof attempt of an older source.
- A learning list's stored lesson without `because` no longer parses.
- Existing Brewery: add `because` to each rule file under `house-yeast/` and `.foedrum/house-yeast/`, and to each line of a candidates file.

## Alternatives considered
- **An optional `because`:** readers would keep a second form for data nobody has yet.
- **The reason and the exception in the rule's text only:** no schema can require them, and a Taster would have to find them.
- **Rules scoped to one brewer:** not part of this decision.
