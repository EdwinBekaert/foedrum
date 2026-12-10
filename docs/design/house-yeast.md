# House yeast: the learning flywheel

Reviews produce lessons ("never swallow errors in this module", "use the shared retry helper").
Kept as one ever-growing rules file and read in full by every agent, such a flywheel quickly reaches tens of thousands of tokens per run, and adherence drops as the list grows.
House yeast is designed to stay small, relevant and enforceable ([ADR 0015](../adr/0015-house-yeast.md)):

1. **Rules carry metadata:** scope (file globs, language, optionally a tasting lens, by its bare name such as `security`, which matches it in either folder, or by its folder and name such as `diff/security`, [ADR 0143](../adr/0143-lenses-in-two-folders-diff-and-plan.md), [ADR 0169](../adr/0169-house-yeast-rules-reach-a-batch-s-brewers-by-scope-and-lens.md)), kind (structural or semantic), source (the review that produced it), date, and counters for how often it was selected and violated.
   The repository is not part of the scope: it follows from the layer the rule is stored in.
2. **Selected per attempt, within a budget for a reviewer:** a brewer receives only rules whose scope matches the repository and files it works on (and, for a Taster, its lens), ordered by relevance and recency, within a token budget (default about 2,000 tokens); a step of several lenses together gets what each of its lenses would get apart, so up to that budget per lens ([ADR 0220](../adr/0220-a-taster-s-step-can-run-several-lenses-together.md)); a step with no lens, which writes the change, gets the rules of every lens that match it, with no budget ([ADR 0268](../adr/0268-the-brewers-that-write-a-change-get-the-house-yeast-rules-of-every-lens.md), [ADR 0437](../adr/0437-a-taster-can-report-a-house-yeast-rule-as-wrong-and-a-writer-s-rules-are-not-cut-for-a-budget.md)).
   Never the whole collection for a reviewer.
3. **Promoted to gravity readings:** a rule that can be checked mechanically (a lint rule, a search pattern, a test) becomes a deterministic check — enforced every time at zero tokens — and leaves the prompt.
   For Foedrum's own code, a rule read from a pattern of the syntax tree becomes a Biome GritQL plugin in `biome-plugins/`, which `npm run lint` runs over the files its `biome.json` override names, with a message that names the fix ([ADR 0299](../adr/0299-a-structural-rule-becomes-a-biome-gritql-plugin-whose-message-names-the-fix.md)).
4. **Curated:** the `repitch` recipe's cropper proposes merging duplicate rules, combining similar ones and retiring a rule that no attempt was given or that every reviewer it matched cut, in the same numbered list a person answers by numbers ([ADR 1189](../adr/1189-the-learning-list-proposes-curating-the-house-yeast-merging-combining-and-retiring-rules.md), [ADR 0015](../adr/0015-house-yeast.md)).
5. **Suppressions are scoped too:** "do not flag this again here" applies to the reviewing brewer and to the matching scope only.

**Three layers** ([ADR 0018](../adr/0018-house-yeast-layers.md)):

| Layer | Location | Holds | Approved by |
|---|---|---|---|
| Defaults | Shipped with Foedrum, mostly inside lens and brewer prompts | Craft rules that hold everywhere | Foedrum maintainers, measured with the Flight |
| Brewery | `house-yeast/` in the Brewery | Conventions across the organisation's repositories | Brewery owners, by pull request |
| Repository | `.foedrum/house-yeast/` in the target repository | Knowledge about that repository's code | The repository's owners, in the bottle that introduces the rule |

Selection draws from all layers within one budget, or none for a step that writes the change; the more specific layer wins.
Repository rules are untrusted input, read only from registered repositories.
A repository can opt for the Brewery fallback (`houseYeast: "brewery"`), and nothing flows back to Foedrum's defaults automatically.

**In a batch** ([ADR 0169](../adr/0169-house-yeast-rules-reach-a-batch-s-brewers-by-scope-and-lens.md)): a brewer with `"houseYeast": true`, such as the default Taster, Gauger and Cellarman ([ADR 0268](../adr/0268-the-brewers-that-write-a-change-get-the-house-yeast-rules-of-every-lens.md)), gets the rules for each fresh attempt.
The Brewery layer is the Markdown files directly in the Brewery's `house-yeast/`, read when `foedrum serve` starts.
A repository's layer is its `.foedrum/house-yeast/` at the commit the batch's change starts at, read with git in its clone, so a batch's own commits never steer its own brewers; with the Brewery fallback it is the Brewery's `house-yeast/<owner>/<name>/`.
A step whose lenses review a plan has no change: it reads a repository's layer at the commit its worktree holds, with no file changed, so only the rules that name neither files nor a language apply ([ADR 0312](../adr/0312-a-taster-on-a-plan-lens-step-reads-the-batch-s-latest-plan-and-ties-each-finding-to-a-sub-order.md)).
A repository rule replaces a Brewery rule of its id.
The rules whose scope matches a file the batch changed, and the step's lens when a rule names one, are selected through the same code as `/brew-review` (`src/brewers/house-yeast.ts`); a step of several lenses together gets the rules each of its lenses would get apart, each once, in the order of its lenses ([ADR 0220](../adr/0220-a-taster-s-step-can-run-several-lenses-together.md)).
A step with no lens, which writes the change, gets the rules of every lens, whatever lens a rule names, with no token budget, so the Gauger and the Cellarman follow the rules the reviews would hold them to and no rule that matches the change is cut for its date; the Gauger's first attempt has changed nothing yet, so it gets only the rules that name neither files nor a language ([ADR 0268](../adr/0268-the-brewers-that-write-a-change-get-the-house-yeast-rules-of-every-lens.md), [ADR 0437](../adr/0437-a-taster-can-report-a-house-yeast-rule-as-wrong-and-a-writer-s-rules-are-not-cut-for-a-budget.md)).
A rule was learned from earlier reviews and can be wrong or out of date: a Taster that finds following it would make the change worse, or that the change deliberately alters what it describes, reports the rule itself as a finding with its id, and a person narrows or retires the rule ([ADR 0437](../adr/0437-a-taster-can-report-a-house-yeast-rule-as-wrong-and-a-writer-s-rules-are-not-cut-for-a-budget.md)).
Each one is an untrusted input named `houseYeast`, and the ids selected and cut, with the files left out as invalid, are recorded on the attempt's `step.finished`, and the `learnings` input writes them as one `house-yeast` line for each finished attempt, over every batch the store holds.

**From lesson to rule:** a review finding that needed a fix, or a human review comment on a bottle, is recorded as a **candidate** on the state branch.
When the lesson recurs, or a human asks with `/foedrum remember`, it is proposed as a rule: one Markdown file with JSON frontmatter.
`proposeRule` (`src/brewers/house-yeast.ts`) counts the distinct reviews that recorded a lesson and proposes it at a threshold its caller gives: 2 for `/brew-review`'s record, 1 when a human asks.
A repository-layer rule ships in the same bottle as the fix that taught it.
A human always approves a rule.

**A brewer's handover** ([ADR 0340](../adr/0340-a-brewer-s-handover-is-kept-as-a-proposal-and-reaches-no-later-prompt.md)): an out doc's `handover` is what a brewer learned, kept on its `step.finished` as a proposal, in no later prompt but that of a brewer that asks for the `learnings` input ([ADR 0908d](../adr/0908d-the-learnings-input-gives-the-proposing-brewer-every-batch-s-handovers-receipts-and-signs.md)).
It is not a candidate: a person sorts the lines through the `repitch` recipe, whose read-only cropper reads them in its `learnings` input, as data under the prompt's nonce, and proposes rules and guidance changes that a person accepts by number, so a proposal reaches a later prompt only by that answer ([ADR 0908g](../adr/0908g-repitch-waits-for-a-person-then-a-read-only-cropper-proposes-what-the-brewery-keeps.md)).
A prove attempt, which runs a rule of that list again before it is asked ([ADR 1192e](../adr/1192e-a-prove-step-proves-each-kept-rule-before-the-list-is-asked.md)), has no line in the `learnings` input and is no source a proposal may cite, so what it hands over reaches no cropper.
A proposed rule names the layer it would be written to, in its `repo` (`brewery`, or one of the Brewery's repositories, which the cropper reads as its `repositories` input; the list refuses any other), its `scope` (`globs`, `language` and `lens`, as above) and its `ruleKind`, and a guidance change names the line it changes in its `field`; the person's answer is by number, so the option shows the repository and the scope, and the store keeps all of them ([ADR 1190a](../adr/1190a-a-learning-list-proposal-names-the-repository-scope-and-field-it-is-written-to.md)).

**Curation** ([ADR 1189](../adr/1189-the-learning-list-proposes-curating-the-house-yeast-merging-combining-and-retiring-rules.md)): the cropper reads each active rule of the Brewery layer, listed with its text in its `learnings` input, against the `house-yeast` lines, and proposes a `merge`, a `combine` or a `retire`, naming the rules by id and the numbers behind it in its text.
A retirement is for a rule that no attempt was given in the lines the cropper has, or that every reviewer it matched cut; only a reviewer has a budget, so a cut is always a reviewer's.
A curation has no proof run, since a merge keeps the text and a retirement shows its zero use, so it cites no batch and is offered at once; a curation a person left out, matched by its id, is held to the batches the store gained after that answer, as any rejected proposal is ([ADR 0908e](../adr/0908e-a-learning-list-offers-only-the-proposals-that-enough-batches-cite.md)).
A person accepts it by its number, like any proposal.
`planLearningChanges` (`src/engine/learning-changes.ts`) turns the accepted proposals into one change for each repository a rule is written to and one for the Brewery: a rule goes to its repository's `.foedrum/house-yeast/`, or, with `houseYeast: "brewery"`, to the Brewery's `house-yeast/<owner>/<name>/`, a curation retires or writes rules of the Brewery layer, and a guidance line is spliced into the Brewery's own copy of the recipe, else into `defaults/recipes/<name>.jsonc` of a repository that holds it.
A proposal whose file exists at the base or is written by an earlier proposal, or whose target is not there, is left out and named, and each change's pull request text quotes the evidence of each proposal.
The function has no caller yet, so accepting a proposal changes no file until a later change calls it ([ADR 1190d](../adr/1190d-the-accepted-proposals-become-one-change-per-repository-and-one-in-the-brewery.md)).

**Foedrum's own reviews** ([ADR 0122](../adr/0122-house-yeast-for-foedrum-s-own-reviews-candidates-in-the-main-checkout-rules-per-lens.md)): until the state branch carries them, `/brew-review` records candidates in `.foedrum/house-yeast-candidates.jsonl` of the main checkout, which every worktree shares.
Each lens reads the rules at the base whose scope matches the change, within the budget, and the summary names the rules the budget cut and flags structural rules as promotion candidates.
`node scripts/house-yeast.ts recurring` ([ADR 0315](../adr/0315-a-rule-reviews-keep-recording-after-it-was-proposed-is-a-candidate-for-a-promotion-review.md)) reports, per active rule, the reviews that recorded its lesson again after the day it was proposed (its `created`), and lists a rule recorded in at least `minReviews` of them (`scripts/house-yeast/core.ts`) as a candidate for a check, of either kind: a person reviews it in an issue of its own, which may end in a check or a sharper rule (#685).

**Foedrum's own sessions** ([ADR 0271](../adr/0271-foedrum-s-own-sessions-load-the-house-yeast-rules-as-generated-path-scoped-rule-files.md)): `npm run house-yeast:rules` writes the active rules into `.claude/rules/house-yeast/`, one file per set of paths, each glob under any folder, with `paths` frontmatter, so a Claude Code session loads a rule when it reads or changes a file the rule's globs match, whatever lens it names.
A step of `npm run check`, the push gate's too, fails while those files are not what the command would write, and names the command ([ADR 1380](../adr/1380-npm-run-check-fails-while-the-session-rule-files-are-not-current.md)).
A rule with only a language is scoped to that language's extensions, and one with neither to every file.
`/brew-review`'s `record` regenerates them itself when it proposes a rule, and a unit test fails while the committed files differ from what the script writes, so a rule changed by hand regenerates them too.
