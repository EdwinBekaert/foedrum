# The out doc contract

The only text Foedrum adds to every brewer prompt, besides the rule about tagged input when the brewer has inputs ([ADR 0041](../../adr/0041-untrusted-input-in-per-prompt-nonce-tags.md)):

```markdown
When you finish, write {outDoc}. It must start with JSON frontmatter: copy the example
below for how the run ended and fill it in, with only its keys and any your instructions
add. "questions" goes only with needs_input, "blockerKind" only with blocked.
The keys are the ones this prompt gives: a schema, an example or a brewer file in the
repository you work on describes that repository's code, not the engine that runs you,
so never add a key from it.

The work is done:
---
{ "status": "done", "summary": "<one line>", "assumptions": ["<decided without asking>"] }
---

You need a human's answer to go on:
---
{ "status": "needs_input", "summary": "<one line>", "assumptions": ["<decided without asking>"],
  "questions": [{ "q": "...", "options": ["a", "b"], "recommended": "a", "whyBlocking": "..." }] }
---

Something stops the work. "blockerKind" is "findings" (problems to fix),
"environment" (a wall you cannot fix) or "divergence" (the plan does not match reality):
---
{ "status": "blocked", "summary": "<one line>", "assumptions": ["<decided without asking>"],
  "blockerKind": "findings" }
---

You could not finish:
---
{ "status": "failed", "summary": "<one line>", "assumptions": ["<decided without asking>"] }
---

An assumption or a risk states only what you did or read: "I did not check X" is
fine, but "X could not be checked" needs the attempt that failed.
Prefer deciding and recording an assumption over asking. Ask only when a wrong
guess would likely waste this run. A question must name what it is about, so its
answer still makes sense on the batch's decisions list, apart from the run.
Never ask questions any other way.
```

The question rule is there because a person's answer to a brewer's question becomes a decision of the batch, which every later attempt reads without the run that asked it ([ADR 2107](../../adr/2107-a-person-s-answers-are-the-batch-s-decisions-and-a-round-of-docs-findings-goes-to-the-docs-step.md)).

For a brewer with `git.commit: true`, two lines follow it ([ADR 0074](../../adr/0074-git-commit-grants-fixed-git-rules-and-done-needs-a-commit.md)):

```markdown
Commit your changes with git add and git commit before you write {outDoc}, and leave
{outDoc} out of every commit.
```

The attempt's shell commands and the rule not to push are not in the contract: they are the engine's fixed rules, in the attempt's system prompt file ([how a brewer runs](how-a-brewer-runs.md), [ADR 0183](../../adr/0183-the-engine-s-fixed-rules-for-a-brewer-go-in-an-appended-system-prompt.md)).

One example per status, because the schema is strict: a brewer that copies the example for its status as it is writes a valid out doc, and one that fills in every key of a single template did not (#195).
The default prompts of the brewers held to a commit name the kind `unchanged`, which the contract does not, for work already in place or an input that does not say what to do ([ADR 1689](../../adr/1689-a-brewer-held-to-a-commit-may-end-with-nothing-to-change-and-its-stop-leads-with-the-reason.md)).
The blocked example says `findings`, the one kind that can give the work another chance: another round inside a loop, else the step's `onBlocked` route, or a Taster's `onFindings` ([ADR 0354](../../adr/0354-every-finding-of-a-taster-goes-back-along-one-on-findings-route.md)), which sends a lone Taster's findings that name a test the tests guard keeps from the Cellarman (a line of a test file the base holds, or a line the red step added, [red-proof](../checks/red-proof.md)) to the Gauger first, as a round of the same route ([ADR 0528](../../adr/0528-a-gauger-round-that-only-updates-tests-is-proven-by-passing-whoever-sent-it-and-the-tests-guard-hands-over-to-the-gauger.md)), else Stuck (the table below), bounded by `maxRounds`.
The contract stays around 400 tokens (ADR 0005, [ADR 0308](../../adr/0308-a-taster-reads-the-checks-that-ran-on-its-head-and-an-out-doc-claims-only-what-its-session-did.md), [ADR 0492](../../adr/0492-an-out-doc-s-keys-are-the-ones-its-prompt-gives-never-those-of-the-repository-it-works-on.md)): a unit test holds it to 1,600 characters, and to 1,800 with the lines about committing.
Its rule on claims keeps every brewer's assumptions and risks to what its session did or read ([ADR 0308](../../adr/0308-a-taster-reads-the-checks-that-ran-on-its-head-and-an-out-doc-claims-only-what-its-session-did.md)).
Its rule on keys, before the first example, keeps every brewer's keys to the ones its prompt gives: a schema, an example or a brewer file in the repository it works on describes that repository's code, which may be a newer or older Foedrum than the one running it, so a key from it is never added, and the engine's strict schema still refuses an unknown key ([ADR 0492](../../adr/0492-an-out-doc-s-keys-are-the-ones-its-prompt-gives-never-those-of-the-repository-it-works-on.md)).
Brewer-specific keys (for example a review verdict) are added by the brewer's own schema.

### Brewer-declared fields

A brewer file may declare values of its own under `output.fields` ([brewers](brewers.md)), which its out doc then carries under `fields`: `{ "status": "done", "summary": "…", "fields": { "depth": "detailed" } }`.
A brewer file that declares them under the `output.schema` of a built-in schema is refused when it loads; under any other name the engine holds `fields` to the declaration: a value outside its list, of another type or a field that was not declared fails the attempt retryably and the reason names the field (`fields.depth`).
A `done` out doc also fails for a missing required field, and gets the `default` of a missing field that has one, the stored output holding the filled `fields`; another status (`blocked`, `needs_input`, `failed`) needs none of them and gets no default.
A brewer that declares none has no `fields`: an out doc that has any fails the attempt retryably.
Unlike `handover`, `fields` fail an attempt.
The contract's examples do not show them: a brewer's prompt names its fields, as it names any key of its own ([ADR 0492](../../adr/0492-an-out-doc-s-keys-are-the-ones-its-prompt-gives-never-those-of-the-repository-it-works-on.md)).
A later step's `"step:<id>"` input gives its brewer the earlier out doc with the `fields` the engine stored for it, defaults included, so its prompt can act on them; the one field a recipe branches on is a Watchman's, which a Stocktaker's `when` reads.
The built-in schema `threat-model` (a Watchman) takes its fields from the recipe, not from a brewer file: one required yes/no for each name the `when` of a Stocktaker step reads from the Watchman's step, checked as a declared field is, so a `done` with one missing, unknown or not yes/no fails the attempt retryably, naming it; its body is the threat model ([ADR 1986](../../adr/1986-a-watchman-drafts-the-threat-model-that-gates-a-stocktake-s-hunters-and-stocktakes-share-one-findings-file.md)).
The pull request's step reports and sections read only the envelope (`OutDocEnvelope`), which holds `fields` as text, numbers and yes/no ([ADR 1927](../../adr/1927-a-brewer-declares-the-fields-of-its-out-doc-and-the-engine-checks-them.md)).
A brewer whose `output.schema` is `recipeChoice` ends `needs_input` with one question whose options are among the recipes its step may offer, which the engine fills its `"from": "recipes"` input with; a `done`, a second question or another option fails the attempt retryably ([ADR 0232](../../adr/0232-foedrum-mash-routes-an-issue-to-the-innkeeper-whose-question-the-answer-chooses-the-recipe-by.md)).
A brewer whose `output.schema` is `pilotScope` ends `done` with `points`, one to twenty, each a `number` (1, 2, 3 in the order listed), a `text` of one line of at most 300 characters and a `tokenHint` of one line of at most 100, neither with a control or invisible format character; anything else fails the attempt retryably.
A step that succeeds with one leaves the batch Stuck as `plan_review`, offering approve, retry, recipe and cancel and no lauter, and its approve records the digest of the scope and goes on to the recipe's next step, never on tap.
The status comment, `foedrum status` and `foedrum stuck` show each point whole, as plain text, each field read for a secret on its own, and a recipe with such a step is not offered for a plan's sub-orders ([ADR 1981a](../../adr/1981a-a-pilot-scope-waits-for-its-review-and-its-approval-goes-on-to-the-next-step.md)).
A brewer whose `output.schema` is `pilotFindings` (a pilot's trial) ends `done` with `findings`, one to twenty, each a `point` of the scope (1 to 20, each once) and a `text` of at most 2,000 characters; anything else fails the attempt retryably.
The `writeFindings` action shows each finding under its point as one line of plain text, with a fixed line for one that looks like a secret, and in a comment with no clone cuts each to fit what GitHub takes ([ADR 1981b](../../adr/1981b-a-pilot-batch-commits-its-findings-to-a-brewery-branch-of-its-own.md)).
A brewer whose `output.schema` is `infectionVerdict` ends `done` when the report looks like a real bug, or `needs_input` with exactly one question whose options are `close` and `brew`, each once, a `verdict` (`not_a_bug`, `duplicate`, `fixed_on_main`, `fixed_in_pull_request` or `not_reproducible`) and its `evidence`: one to ten lines, each one line of at most 300 characters, naming what shows it (a Brewery order, a pull request, a file and line on main, what was tried); the engine keeps the verdict and the evidence on the stored question, and anything else fails the attempt retryably, naming what is wrong ([ADR 1730](../../adr/1730-a-check-of-a-bug-report-that-says-no-stops-with-its-evidence-and-a-person-closes-the-report-or-brews-it-anyway.md)).
A brewer whose `output.schema` is `sanitized` ends `done` with `parts`: one entry for each part of a claimed issue it was given, `{ "id": "issue" | "comment-<number>", "unchanged": true }` or the same with `"unchanged": false`, the whole cleaned `text` and a `reason` of one line of at most 300 characters; the engine checks that each part it gave is answered once and no other, and a failed, blocked or cancelled run fails the check, which runs again ([ADR 1729](../../adr/1729-the-sanitizer-cleans-a-claimed-issue-s-text-of-what-is-aimed-at-an-ai-agent-and-foedrum-edits-it.md)).
A brewer whose `output.schema` is `learningList` ends `needs_input` with `proposals` (one to twenty) and no `questions`, since the engine builds the one question from them: a numbered option for each, `<n>. <kind>: <text> (<scope>)`, followed for a rule and a combine by `because: <because>` and for an exception by `case: <case>`, then `none`; the scope of a rule is shown as its repository and the parts of its scope, `brewery: globs src/**, test/**; language typescript; lens diff/security` ([ADR 1190a](../../adr/1190a-a-learning-list-proposal-names-the-repository-scope-and-field-it-is-written-to.md)).
Each option is one line, and goes on with the evidence of each source the store records as finished: `evidence <batch> <step>#<attempt>:`, the handover lines that attempt left, each JSON-quoted, then its receipt counts in parentheses (time, turns, tokens, denied calls, tool errors, the total over every tool family), so no line of a model passes for an option or an answer ([ADR 0908f](../../adr/0908f-an-option-of-a-learning-list-quotes-the-evidence-of-its-sources.md)).
An option shows the evidence of the first five distinct sources its proposal cites, each handover line cut at 160 characters before it is quoted, then `and <k> more sources`, counting the cited sources it does not show ([ADR 1688](../../adr/1688-an-option-of-a-learning-list-shows-the-first-five-sources-of-a-proposal-once-each.md)).
A proposal has an `id` that is one path segment, a `kind` of `rule`, `guidance` or `exception`, a `text` of one line of at most 300 characters, a `recipe` the Brewery's step may offer, and its `sources`, each a batch, a step and an attempt; a rule has a `repo` (`brewery` or one of the Brewery's repositories), a `scope` object of `globs` (each one line of at most 300 characters), `language` and `lens`, a `ruleKind` of `structural` or `semantic` and a `because`, one line of at most 300 characters on why the rule exists ([ADR 1725](../../adr/1725-a-house-yeast-rule-says-why-it-exists-and-when-it-does-not-apply.md)), and a guidance change has a `scope` of one line of at most 300 characters and a `field` of `chooseWhen`, `notWhen` or `bestUsed`; a `done`, a question of its own, a recipe the Brewery lacks or a `repo` it lacks fails the attempt retryably ([ADR 0908a](../../adr/0908a-a-learning-batch-lists-proposed-rules-and-guidance-changes-a-person-accepts-by-number.md)).
When the Brewery sets `lessonRepeats` (serve always does), the engine offers only the proposals that many distinct batches of the store cite, and its question's last `whyBlocking` line says how many were left out and why; when none is offered the step ends `done` with that line as its summary.
A curation (`merge`, `combine` or `retire`) names a layer in `repo` (`brewery` or one of the Brewery's repositories) and the `rules` of that layer it is about by id, and cites no source; its option shows the layer before its scope; a `combine` writes a new rule to that layer, so it has a `scope` object, a `ruleKind` and a `because` as a rule has, while a `merge` and a `retire` have a `scope` of one line ([ADR 2060](../../adr/2060-a-curation-names-the-layer-of-its-rules-and-the-cropper-reads-every-layer.md)).
An exception, the `do not apply when` of one rule, has a `repo` (the layer the rule lives in), the one `rule` by id, a `case` of one line of at most 300 characters (the case it came from), a `text` that is the sentence, and `sources`; it has no `recipe`, and the engine refuses one for a rule its layer does not list, for a rule that already has one, and, before it offers one, when fewer than 2 distinct batches cite it ([ADR 2061](../../adr/2061-the-cropper-proposes-a-do-not-apply-when-for-a-rule-argued-as-not-applying-in-more-than-one-batch.md)).
The question also keeps each offered proposal whole as `lessons`, by its `kind` (a rule its `text`, `sources`, `repo`, `scope`, `ruleKind`, `recipe` and `because`; a guidance change its `text`, `sources`, `recipe` and `field`; an exception its `text`, `sources`, `repo`, `rule` and `case`; a curation its `text`, `repo` and `rules`, and a combine also its `scope`, `ruleKind` and `because`), which a later list reads to count a lesson a person left out only from the batches after that list ([ADR 0908e](../../adr/0908e-a-learning-list-offers-only-the-proposals-that-enough-batches-cite.md), [configuration](configuration.md)).
It also keeps `rules`, the `id` and `recipe` of each rule among the proposals, which decide reads to schedule the prove attempts of a recipe's `prove` step ([ADR 1192e](../../adr/1192e-a-prove-step-proves-each-kept-rule-before-the-list-is-asked.md)).
A Taster's finding may name the `lens` it was found through, and on a step of several lenses together each must, one of the step's ([lenses together](tasting.md#lenses-together)); an older Foedrum cannot read an out doc, or a Stuck event's open findings, that has one.
A Taster of a later guest round also lists `earlier`, by the number of an earlier finding its input gave it: each an `id`, a `state` of `fixed`, `argued` or `open` and a `reason`; a finding it does not list stays open ([ADR 1209](../../adr/1209-a-later-round-of-a-guest-tasting-judges-the-earlier-findings-and-reads-the-new-commits.md)).
A brewer whose `output.schema` is `stocktaking` (a Stocktaker, which reads the code as it stands through a `diff/` lens) ends `done` with `findings`, each a `file` (one line), a `line`, a `severity` of `blocker`, `major` or `minor`, `what` is wrong, an `example` of it going wrong and a `confidence` from 0 to 1, with no other key in a finding and no `verdict`, so no finding holds a step up; its sceptic's `refutation` gives each finding again whole with `refuted` (a boolean) and a `reason` ([ADR 0625b](../../adr/0625b-a-stocktaker-group-with-no-route-reads-the-diff-lenses.md)).
When a stocktake rechecks the last one, each of the two out docs may also list `earlier`, by the number of an earlier finding: a Stocktaker's claims, each an `id`, a `state` of `fixed` or `standing`, a `file`, a `line` and a `reason`, and the sceptic's answers, each an `id`, whether it confirms the finding `fixed` and a `reason` ([ADR 1881a](../../adr/1881a-a-stocktake-rechecks-the-last-stocktake-of-its-repository.md)).
A brewer whose `output.schema` is `stocktake-plan` (the walk-through of a stocktake) ends `done` with a plan's `subOrders` and `alternatives` as a `plan` brewer does, and `decisions`: one entry for each finding its `stocktake-findings` input listed, by its number from 1, each a `finding`, an `action` (`fix`, `fold`, `leave` or `question`), an `order` (the `id` of a sub-order of the same plan, for a `fix` and a `fold` only) and a `why` of one line; a `done` that leaves a listed finding without a decision, decides one twice, or names a finding the input did not list, an order the plan does not have, or an order for a `leave` or a `question`, is sent back; a `done` may have no sub-order, which `planOf` reads as no plan, so nothing waits for an approval; a `needs_input` has none of them ([ADR 1881b](../../adr/1881b-a-stocktake-ends-in-a-walk-through-whose-plan-files-held-orders.md)).
Every out doc may also list `dispositions`, which a brewer a findings route brought back, or a round sent back from the open pull request, writes for the findings of its route input (a review's remarks, or the one failure of the failing checks): each with the finding's `file` and `line` as the Taster wrote them (none for the change as a whole), the `step` whose finding it is when another child of the routing step's group found it ([ADR 0349](../../adr/0349-a-group-s-round-back-carries-every-finding-of-the-round.md)) and a `disposition` of `fixed` (an optional `why`), `dismissed` or `pre-existing` (each with a `why` that names the evidence that shows it: a file and line, a test, or the sentence of the order or of a decision record it relies on, [ADR 0204](../../adr/0204-a-dismissal-names-the-evidence-that-shows-it.md)), or, for the failing checks of the pull request alone, `not-this-changes` (with a `why` that names its evidence as a dismissal's does, [ADR 0432](../../adr/0432-a-submitted-review-sends-a-batch-back-and-each-remark-and-failing-check-is-judged.md)), at most 100 of them, a file of at most 1,000 characters and a `why` of at most 2,000, limits of their own, since a Taster's findings have none (past 100 findings, the default Cellarman disposes of the routing step's first, then the rest in the order its route input lists them, and the rest past 100 stay open) ([tasting](tasting.md), [ADR 0191](../../adr/0191-the-step-a-findings-route-goes-back-to-records-a-disposition-for-each-finding.md)).
A plan step's dispositions, which the default Brewmaster writes for a plan lens's findings, read a finding without a `file` as about the plan as a whole, and a dismissal's evidence is a line of the order, a file and line in a repository, or a field of the plan ([ADR 0318](../../adr/0318-a-plan-lens-s-findings-go-back-to-the-plan-step-and-the-plan-comment-lists-the-review-notes-left.md)).
The field is optional, so every older out doc still reads; an older Foedrum cannot read an out doc, or the event that records it, that has it.
Every out doc may also end with `handover`, at most 3 lines of at most 300 characters each, which the default brewers' own files ask for and the contract does not ([ADR 0340](../../adr/0340-a-brewer-s-handover-is-kept-as-a-proposal-and-reaches-no-later-prompt.md)).
It never fails an attempt, a line past its limit being cut with a mark: `readOutDoc` takes it out before any schema reads it, so no `output` holds it, and a later prompt reads the out doc without it.
`step.finished` records its lines, each read for a secret, whatever the ending; a person reads them through `foedrum handover`, which the Brewery issue's status comment names, the pull request's body holding none ([ADR 0451](../../adr/0451-how-this-was-brewed-is-one-line-and-the-merge-brief-counts-its-checks-in-one.md)), and an older Foedrum cannot read an event that has them.
Every out doc may also list `missing`, at most 3 entries of a `capability` of at most 300 characters on one line, the `file` and the `line` that show it is absent, which the default brewers' own files ask for and the contract does not ([ADR 0840](../../adr/0840-an-unmet-item-and-a-missing-capability-become-follow-on-issues-on-the-target-repository.md)).
It is read as the handover is: it never fails an attempt, no `output` holds it, a later prompt reads the out doc without it, and `step.finished` records its entries, each read for a secret, whatever the ending; each becomes a [follow-on issue](follow-on-issues.md).
A Taster's finding about an item of the order built in part or missing may say so in `unmet`, `part` or `missing`, and an older Foedrum cannot read an out doc or an event that has either field.

## How the engine routes an out doc

| Out doc | Next |
|---|---|
| `done` | Guards pass → next step, or, for a round that dismissed or marked `pre-existing` every finding and committed nothing, the step whose findings sent it ([ADR 0514](../../adr/0514-a-round-that-commits-nothing-skips-the-steps-that-already-checked-its-tree.md)); a Taster's `done` with any finding, or a `changes` verdict, is routed as `blocked` + `findings` along its step's or group's `onFindings` ([ADR 0161](../../adr/0161-lens-steps-run-a-taster-whose-findings-are-advisory-unless-the-step-blocks.md), [ADR 0354](../../adr/0354-every-finding-of-a-taster-goes-back-along-one-on-findings-route.md)) |
| `needs_input` | Stuck 🔔 with the questions; the answer, from any surface, resumes the brewer's session as the next attempt, whatever its `retryMode` ([ADR 0486](../../adr/0486-an-answer-resumes-the-session-that-asked-for-every-brewer.md)); when the session cannot be resumed, a fresh attempt gets every round's answers as its `answers` input, after a line that says it starts again from the task tree ([ADR 0118](../../adr/0118-retrymode-resume-loads-and-an-answer-resumes-the-session-that-asked.md)) |
| `blocked` + `findings` | Next loop round, until `maxRounds`; outside a loop, the step's `onBlocked` route, or a Taster's step's or group's `onFindings` once every child of its group ended ([ADR 0354](../../adr/0354-every-finding-of-a-taster-goes-back-along-one-on-findings-route.md)), else Stuck; a stop that lists its open findings offers `answer`, to fix or ignore each by its number ([ADR 0469](../../adr/0469-a-person-answers-the-open-findings-of-a-findings-stop-with-fix-and-ignore-by-their-numbers.md)) |
| `blocked` + `environment` | Stuck immediately: another round would hit the same wall |
| `blocked` + `divergence` | Stuck: the plan does not match reality |
| `blocked` + `unchanged` | Stuck: a brewer held to a commit has nothing to change, and the stop leads with its reason ([ADR 1689](../../adr/1689-a-brewer-held-to-a-commit-may-end-with-nothing-to-change-and-its-stop-leads-with-the-reason.md)); a step that runs only when sent whose merge of the base is concluded already, with no merge in progress and no change in its worktree but its out doc, succeeds instead ([ADR 1785](../../adr/1785-a-merged-stuck-batch-ends-a-concluded-blend-succeeds-a-reply-is-no-review-and-a-waiting-sibling-is-named.md)) |
| `failed` / missing / invalid | Retry per `maxAttempts`, then Stuck |

**Code, a pilot's scope:** `src/schemas/pilot-scope.ts` (`PilotScopeOutDoc`, `scopeOf`), `src/engine/scope-review.ts` (`scopeAt`, `scopeLines`)

**Code, a pilot's findings:** `src/schemas/pilot-findings.ts` (`PilotFindingsOutDoc`, `findingsOf`), `src/engine/pilot-actions.ts` (`pilotActions`)

**Code, handovers and missing lists:** `src/engine/handover.ts` (`handoverOf`, `missingOf`, `withoutHandover`, `handoversOf`; [ADR 0340](../../adr/0340-a-brewer-s-handover-is-kept-as-a-proposal-and-reaches-no-later-prompt.md))
