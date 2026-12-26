# Glossary

Foedrum borrows its vocabulary from Belgian brewing. A *foeder* is the large oak vat in which Flemish red and oud bruin beers mature slowly and reliably, sometimes for decades.

## Core concepts

| Term | Meaning |
|---|---|
| **Brewery** | The control repository: configuration, brewers, recipes, house yeast, evaluations |
| **Order** | An issue in the Brewery; the unit of intake. An issue of a target repository the Brewery claimed (an issue claim) gets a Brewery issue that is its order, which the driver opens for it, linked to it (ADR 0144). In M1 a Brewery issue is an order once an allow-listed user opened it with a `recipe:<name>` label (ADR 0068), unless it is an approved plan's sub-issue, labelled `foedrum:sub-order` (ADR 0285) |
| **Issue claim** | The ref `refs/foedrum/claims/issues/<n>` by which one Brewery takes a target-repository issue; exactly one Brewery can create it, and it is released when the batch ends. Not the claims of attempt worktrees (ADR 0029), which say what a cleanup must keep |
| **Sub-order** | A sub-issue of an order, targeting exactly one repository; an approved plan's sub-orders are opened as Brewery issues under the order's issue (ADR 0285) |
| **Bottle** | A pull request: one or more finished sub-orders of one repository |
| **Bottling** | Choosing which sub-orders go into a bottle |
| **Gate 1** | A person's sign-off of a plan: `foedrum approve <issue>` on a batch Stuck for its plan's review, recorded with the digest of the plan it signs off; a plan written again needs a sign-off of its own ([ADR 0281](adr/0281-foedrum-approve-signs-off-a-plan-by-its-hash-and-puts-the-batch-on-tap.md)) |
| **Human gate** | A recipe's step `gate: "human"`, as rack's first: the batch waits Stuck until a person's `foedrum approve <issue>` gives it a go, with no plan to sign off ([ADR 0383](adr/0383-rack-archives-finished-batches-and-deletes-old-archive-folders-and-temporary-files.md)) |
| **Lauter** | At gate 1, the plan corrected with the Brewmaster in an interactive session: `foedrum lauter <issue>` on a batch Stuck for its plan's review runs the recipe's step `chosenBy` lauter, which reads the plan, and the batch waits for a review of the corrected plan; the plan lenses do not run again ([ADR 0286](adr/0286-foedrum-lauter-corrects-a-plan-at-gate-1-in-an-interactive-session.md)) |
| **Conditioning** ⏳ | A batch waiting for a merge, a release or a sibling batch — visible, with a reminder, never a failure; a sub-order not yet ordered waits for the issues its Brewery issue is blocked by on GitHub to close, and a `release` blocker's release after its merge, without a batch ([ADR 1660](adr/1660-a-sub-order-waits-on-the-blocked-by-links-of-its-brewery-issue.md), [ADR 0216](adr/0216-a-release-blocker-is-done-once-its-repository-is-released-after-its-merge.md)) |
| **Release signal** | How Foedrum learns a library version was published (a GitHub release, else the newest tag) |
| **Rewind** | Continuing a batch from an earlier step, or from a step it never reached once the work before it is finished; branches reset to that step's commits |
| **Brewer** | A reusable agent role: prompt, in-docs, out doc, tools, permissions, budget, guards; the recipe step it runs in names its model level and effort |
| **Model level** | How strong a model a brewer step runs on, in Foedrum's words: `light`, `standard`, `strong` or `extreme`; `models.jsonc` names the model each is for each agent ([ADR 0397](adr/0397-recipe-steps-name-a-model-level-and-an-effort-of-foedrum-s-own-which-models-jsonc-translates-for-the-agent.md)) |
| **Effort** | How hard a brewer step thinks, in Foedrum's words: `small`, `moderate`, `larger` or `full`; `models.jsonc` translates each into the agent's own word, such as `claude --effort high` for `larger` ([ADR 0397](adr/0397-recipe-steps-name-a-model-level-and-an-effort-of-foedrum-s-own-which-models-jsonc-translates-for-the-agent.md)) |
| **Recipe** | A pipeline: brewers, checks and actions in order, with loops. Its `type` says what kind of work it does: `mash` chooses a recipe or makes a plan and builds nothing (Mash-in, Mash, Deep-mash); `brew` builds (Pint, Deep-brew, Dry-hop), and Rack, which runs no brewer, is a `brew` recipe too ([ADR 0383](adr/0383-rack-archives-finished-batches-and-deletes-old-archive-folders-and-temporary-files.md)); a sub-order runs a `brew` recipe ([ADR 0365](adr/0365-a-recipe-has-a-type-mash-or-brew.md)) |
| **Batch** | One execution of a recipe for one order |
| **Task tree** | Where a batch's work is: the branch its latest attempt that succeeded committed on (its own worktree's, or for a resumed attempt that of the worktree it ran in), or its latest rewind's commit, else the repository's base; each new worktree starts there, and a resumed attempt runs in the worktree of the session it continues (ADR 0066, ADR 0117) |
| **Step** | One position in a recipe |
| **Attempt** | One try at a step; has a lease, a deadline and an outcome |
| **Receipt** | What an attempt took: from its claude stream, duration, turns, tokens per model, edits, tool errors and denials per tool family, never a cost; and the time of the engine's own work in it, its setup, checks and Brett's test runs, the unmutated ones included; one line each in the status comment, ending with the batch's total (ADR 0172, ADR 0181, ADR 0436, ADR 1192b, ADR 1816) |
| **In-doc / out doc** | Documents a brewer receives / must produce; the out doc's frontmatter is the step outcome |
| **Gravity reading** | A deterministic check: tests, lint, types, diff limits. Measured, not judged. A check step is one; it records a reading per check it ran or skipped (`readings` on `step.finished`, ADR 0069), after a first reading of the repository's setup when it has one (ADR 0140); a brewer's attempt records its setup's reading too (ADR 0163) |
| **Red proof** | A gravity reading that must fail: the tests committed by the Gauger (or Microbiologist) fail because the behaviour is missing (an assertion or an error from the code under test, not a load error); read from a structured test report. It reads no test names, only the runner's reports and the test map, on a base taken as green ([ADR 0274](adr/0274-the-red-proof-reads-line-coverage-of-the-change-and-a-test-map-not-test-names.md)); a test-first batch with no map is Stuck before its first step, unless its survey proposes one ([ADR 0297](adr/0297-the-red-proof-reads-a-test-map-only-and-a-test-first-batch-with-none-is-stuck-before-its-first-step.md)) |
| **Test map** | `.foedrum/test-map.jsonc` in a target repository, or the Brewery's `test-maps/<owner>/<name>.jsonc` for one that sets `"testMap": "brewery"` ([ADR 0274](adr/0274-the-red-proof-reads-line-coverage-of-the-change-and-a-test-map-not-test-names.md), [the test map](design/checks/test-map.md)). For each module it says where the code and the tests are, and where its test and coverage reports are written. It holds no commands: those stay in `foedrum.jsonc`. The base's map governs every module it lists. It goes stale by change: a batch that leaves a map in the repository stale is sent back to update it ([ADR 0282](adr/0282-a-stale-test-map-sends-back-the-change-that-made-it-and-the-maltster-surveys-a-new-one.md)). The red proof reads it. The Maltster proposes it when it is missing or stale, and a person confirms it in the pull request that carries it ([ADR 0298](adr/0298-the-maltster-s-survey-ends-without-a-session-for-a-fresh-map-and-its-check-sends-a-disagreement-back-once.md)) |
| **System map** | What each repository of the Brewery publishes and which other one it depends on, computed with no model from its manifests at its base and shown to the planners and by `foedrum doctor` ([the system map](design/intake/system-map.md), ADR 0317) |
| **Code map** | The files and lines an order touches, one line each saying why, which the Maltster writes read-only in the `map` step of Pint, Nip, Deep-brew, Dry-hop and Infection check for the brewers that write the change to start from ([ADR 0395](adr/0395-the-maltster-maps-the-code-an-order-touches-before-the-gauger-on-the-explorer-alias.md)). Not the test map |
| **Outside question** | A real doubt about how something outside the repositories behaves (a library, a platform, another tool), which the Innkeeper names with its recipe question and the Hop scout looks up in Deep-mash before the plan ([ADR 0841](adr/0841-a-hop-scout-looks-up-an-order-s-outside-questions-before-deep-mash-s-plan.md)) |
| **Tasting** | An AI review. Judged, not measured |
| **Lens** | One focus for a tasting: correctness, security, cross-platform, design conformance, test design, necessity, acceptance, or a Brewery's own ([writing a lens](design/recipes/writing-a-lens.md)) |
| **Mutant** | A plausible bug proposed by Brett; a mutant the engine confirms the tests do not catch is a finding (advisory by default) |
| **Leftovers issue** | The one open issue of a target repository that takes what each merged batch left there: what was already wrong, what is still missing and the mutants no test catches ([leftovers](design/recipes/follow-on-issues.md)) |
| **Stuck** 🔔 | A batch that needs a human. Always visible, never silent. Its reason says why: a question, a blocker, attempts or a deadline used, a stall, a driver that could not read it for an hour, its session awaited, no route, a pull request's failing checks, a person's stop, a finished plan ready for review, or a human gate waiting for a go ([ADR 0383](adr/0383-rack-archives-finished-batches-and-deletes-old-archive-folders-and-temporary-files.md)) ([ADR 0275](adr/0275-a-finished-plan-waits-stuck-for-its-review-and-every-comment-links-the-doc-it-sums-up.md)) |
| **House yeast** | Rules learned from reviews, carried from batch to batch — in three layers (defaults, Brewery, repository), scoped, budgeted per attempt, promoted to checks when possible, curated over time |
| **Candidate** | A lesson recorded from a review; proposed as a house-yeast rule when it recurs or a human asks |
| **Blending** | Combining branches; a conflict of a batch with its moved base goes to the Blender's step, bounded by the rounds of its conflict route ([ADR 1402](adr/1402-a-conflict-goes-to-the-blender-a-step-that-runs-only-when-a-route-sends-the-batch-to-it.md)) |
| **On tap** | Pull request opened or merged, or the recipe done without one (a recipe without the openPullRequest action, whose brewers commit nothing, ADR 0059 and ADR 0084; one with it goes on tap only with its pull request, ADR 0071); not a recipe that ends with a plan, which waits Stuck for its review (ADR 0275) until a person approves it, and then goes on tap (gate 1, ADR 0281) |
| **Cellar** | The autonomous driver (`foedrum serve`): brews orders unattended, steered through GitHub comments and later the dashboard |
| **Driver** | What moves a batch forward: an engineer's Claude Code session or terminal through `foedrum brew` (interactive, ADR 0123) or the Cellar (autonomous); one at a time per batch, held as a batch lease it renews |
| **Interactive step** | A brewer step with `"interactive": true` and a `prompt`, whose attempt runs as a person's `claude` session in `foedrum brew`'s terminal, with the brewer's guards and out doc (ADR 0222) |
| **Barkeeper** | An assistant that runs `foedrum` for the engineer with `FOEDRUM_SURFACE=barkeeper` set, and may run only the kinds of command whose right the engineer handed it with `foedrum grant`, but for a command the engineer asks for with [`foedrum once`](design/humans/commands.md#foedrum-once); with the variable unset its commands are the terminal's, with every right ([the Barkeeper](design/humans/commands.md#the-barkeeper), [ADR 2226a](adr/2226a-the-engineer-hands-the-barkeeper-each-right-by-kind.md)); `foedrum barkeeper` opens its [session](design/humans/barkeeper.md), a `claude` that runs only `foedrum` and reads the Brewery and read-only checkouts of the target repositories |
| **Brewhouse** | The live dashboard (later) |
| **Tasting log** | Plain-language summaries of what a batch changed (later) |
| **Brew sheet** | A one-page explanation of a part of Foedrum, a pull request or an issue: one line with the premise, then one verified picture (`/brew-sheet`) |
| **Flight** | The evaluation suite: a set of samples |
| **Blind tasting** | Comparing models, brewers or recipes on the Flight |
| **Pack** | A shareable, declarative bundle of brewers, recipes and checks (later) |

## Board lanes

**Ordered → Brewing → Conditioning ⏳ → Stuck 🔔 → On tap**

The lanes are the engine's. A person reads a batch as one of five states, on every surface that shows one: **Ready** (Brewing, no step started), **Running**, **Waiting for you** (and what for), **Queued** or **Done** (and how) ([what a person reads a batch as](design/humans/states.md), [ADR 0385](adr/0385-a-person-reads-a-batch-as-one-of-four-states.md), [ADR 0429](adr/0429-a-brewing-batch-no-step-of-which-has-started-reads-as-ready-and-recipe-and-order-check-the-brewery-s-files-first.md)).

## Default brewers

| Brewer | Role |
|---|---|
| Innkeeper | Suggests a recipe for an order and asks which brews it (`mash-in`, `foedrum mash`) |
| Maltster | Context gathering: the default Maltster surveys a repository's manifests and proposes its test map in the test-first recipes' `survey` step, committing nothing else ([ADR 0298](adr/0298-the-maltster-s-survey-ends-without-a-session-for-a-fresh-map-and-its-check-sends-a-disagreement-back-once.md)), and in the `map` step of Pint, Nip, Deep-brew, Dry-hop and Infection check, read-only, writes the code map of an order for the brewers that write the change to start from ([ADR 0395](adr/0395-the-maltster-maps-the-code-an-order-touches-before-the-gauger-on-the-explorer-alias.md)) |
| Hop scout | Looks an order's outside questions up on the web in Deep-mash's `scout` step and answers each with the addresses it rests on; reads no file, and is given neither the order nor the code ([ADR 0841b](adr/0841b-only-the-hop-scout-reaches-the-web-and-it-is-given-the-outside-questions-alone.md)) |
| Brewmaster | Planning |
| Pilot | A spike or research: scopes an order into numbered points a person approves (`pilot-formulate`), then tries the approved points by reading (`pilot-trial`), read-only, in Pilot batch ([ADR 1981d](adr/1981d-the-pilot-batch-recipe-researches-an-approved-scope-read-only.md)) |
| Gauger | Failing tests first |
| Cellarman | Implementation |
| Nipper | Nip's whole cycle in one step: a failing test, the change, one review in a subagent, and the list of findings it did not fix ([ADR 1877](adr/1877-nip-builds-a-change-that-stays-inside-its-code-in-one-step-and-lists-the-findings-its-review-left.md)) |
| Finer | Simplifying the change before the checks and reviews (`finer-fine`); in Dry-hop, polishing: doing an order that keeps what the code does (`finer-polish`, [ADR 1510](adr/1510-dry-hop-polishes-an-order-that-keeps-what-the-code-does.md)) |
| Taster | Review through its step's lens, or several lenses together |
| Stocktaker | Takes stock of the code as it stands through its step's one `diff/` lens and gives findings with no verdict, in a parallel group that needs no `onFindings` ([ADR 0625b](adr/0625b-a-stocktaker-group-with-no-route-reads-the-diff-lenses.md)) |
| Hunter (`stocktaker-hunter`) | A Stocktaker that hunts only the attack classes its step names, bold headings of its lens, reading the Watchman's threat model; a step gated by the Watchman's field is skipped when that says no ([ADR 1987](adr/1987-a-security-stocktake-s-hunters-name-their-attack-classes-and-a-stocktake-keeps-findings-by-step.md)) |
| Stocktaker's sceptic (`stocktaker-refute`) | Tries to refute each Stocktaker's finding against the code and gives each again, with whether it is refuted and why; one it can neither refute nor confirm names the fact it needs, and is reported as needs validation |
| Panelist | Goes through a pilot's findings with the engineer in an interactive, read-only session, and ends with one answer: points to scale up into orders, and points to try further or again (`pilotPanel`, [ADR 1982](adr/1982-a-pilot-s-panel-decides-with-a-person-what-follows-each-finding.md)) |
| Stocktake walk-through (`stocktaker-walkthrough`) | Walks the findings a stocktake left open through with the engineer in an interactive session, worst first, and ends with a plan of orders and a decision for each finding (`stocktake-plan`, [ADR 1881b](adr/1881b-a-stocktake-ends-in-a-walk-through-whose-plan-files-held-orders.md)) |
| Scrivener | Rewrites a text a model reads as the order says, in Split-batch ([ADR 1770](adr/1770-an-order-of-text-a-model-reads-is-brewed-by-split-batch-which-measures-the-old-and-the-new-text.md)), and writes the documentation a change made stale, in the `docs` step of Deep-brew, Pint, Infection check and Nip ([ADR 0971](adr/0971-a-documentation-step-at-the-end-of-the-build-writes-the-docs-the-change-made-stale.md)) |
| Tallyman | Audits the text a batch changed against the checklist in its own prompt, in Split-batch ([ADR 1921](adr/1921-the-tallyman-audits-from-a-checklist-in-its-own-prompt-with-no-skill.md)) |
| Cropper | Reads what the batches learned and proposes what the Brewery keeps, in Repitch ([ADR 0908g](adr/0908g-repitch-waits-for-a-person-then-a-read-only-cropper-proposes-what-the-brewery-keeps.md)) |
| Sanitizer | Cleans a claimed issue's text of what is aimed at an AI agent, before any other brewer reads it ([ADR 1729](adr/1729-the-sanitizer-cleans-a-claimed-issue-s-text-of-what-is-aimed-at-an-ai-agent-and-foedrum-edits-it.md)) |
| Watchman | Drafts the threat model of the repository a stocktake reads and says for each hunter, a Stocktaker step gated by its field, whether it has something to hunt: an attack class that untrusted input can reach, or, for a defect that needs no attacker, something of that kind in the repository (`threat-model`, [ADR 1986](adr/1986-a-watchman-drafts-the-threat-model-that-gates-a-stocktake-s-hunters-and-stocktakes-share-one-findings-file.md)) |
| Brett | Mutation check |
| Cooper | Fixing review findings |
| Blender | Concludes the merge of a base that moved, with the fewest changed lines, in a step that runs only when a conflict route sends the batch to it ([ADR 1402](adr/1402-a-conflict-goes-to-the-blender-a-step-that-runs-only-when-a-route-sends-the-batch-to-it.md)) |
| Microbiologist | Checking a bug report and proving it with a failing test |
| Lab tech | Verification |
| Tasting panel | Evaluation |
| Tapster | Showing the engineer what can now be done, and taking feedback |

## Default recipes — one for each kind of work

Choose a recipe by what the work is and what breaks if it is wrong, not by its size or where its code sits ([ADR 0366](adr/0366-deep-brew-builds-a-change-that-can-reach-a-lot-through-every-diff-lens-and-a-blocking-brett-step.md), [ADR 2178](adr/2178-the-recipe-is-chosen-by-what-breaks-if-the-change-is-wrong-not-by-where-its-code-sits.md)). Choose one with a label such as `recipe:pint`, or run `foedrum mash` and choose with the Innkeeper's suggestion ([ADR 0232](adr/0232-foedrum-mash-routes-an-issue-to-the-innkeeper-whose-question-the-answer-chooses-the-recipe-by.md)); `foedrum brew` on an issue with no label does the same, through the Brewery's default recipe, Mash-in unless `foedrum.jsonc`'s `defaultRecipe` names another of type `mash` ([ADR 0370](adr/0370-foedrum-brew-runs-the-brewery-s-default-recipe-on-an-issue-with-no-recipe-label.md)).

| Recipe | Use |
|---|---|
| Mash-in | Suggest a recipe for an order and ask which brews it (`foedrum mash`) |
| Pint | A change in one repository whose worst mistake a next change puts right, test-first |
| Nip | A change in one repository whose effect stays inside the code it changes or that only alters what is printed, built and reviewed by one brewer in one step ([ADR 1877](adr/1877-nip-builds-a-change-that-stays-inside-its-code-in-one-step-and-lists-the-findings-its-review-left.md)) |
| Mash | A plan of sub-orders for an order, reviewed through three plan lenses, shown on its issue, corrected in a lauter session if the engineer chooses; nothing built |
| Deep-mash | A careful plan of an order whose cut carries a risk: the Hop scout first looks up its outside questions, when it has any and web access is on, then Mash through all seven plan lenses |
| Deep-brew | A change that can reach a lot, since a mistake in it does real harm, whatever its size: every diff lens and Brett's mutants |
| Dry-hop | An order that keeps what the code does: moving, rewriting or sharing tests, cleaning up comments and docs; not test-first |
| Rack | The Brewery's cleanup: archive finished batches, delete old archive folders and old temporary files |
| Pilot batch | Spike or research, run by the default recipe `pilot-batch`: a scope a person approves, a read-only trial of it, a panel where a person decides what follows each finding, filing orders or sending points back to the trial, and findings written to the Brewery, with no pull request |
| Infection check | A bug report nobody has confirmed: validate it, prove it with a failing test, fix it with the smallest change in the same batch |
| Split-batch | An order whose whole change is text a model reads: the old and the new text are measured against each other before the pull request ([ADR 1770](adr/1770-an-order-of-text-a-model-reads-is-brewed-by-split-batch-which-measures-the-old-and-the-new-text.md)) |
| Guest tasting | Review someone else's pull request |
| Repitch | What the Brewery keeps of what its batches learned: a recipe whose cropper proposes rules and guidance changes, merging, combining or retiring house-yeast rules, and when a rule does not apply, which a person accepts by number |
| Stocktake | Taking stock of one repository at one commit through the lenses its order names, reporting what the sceptic leaves standing, and walking what is left open through with the engineer into a plan of held orders ([ADR 1881b](adr/1881b-a-stocktake-ends-in-a-walk-through-whose-plan-files-held-orders.md)): a comment on the Brewery issue, and one findings file per repository on the Brewery's branch `foedrum/audits/stocktake`, which every stocktake recipe shares, and which the next stocktake of the repository by the same recipe reads back to recheck that recipe's open findings, each step that ran in the last one reading in full only the files changed since ([ADR 1986](adr/1986-a-watchman-drafts-the-threat-model-that-gates-a-stocktake-s-hunters-and-stocktakes-share-one-findings-file.md), [ADR 1888](adr/1888-a-stocktake-reads-one-repository-at-one-commit-and-reports-what-a-sceptic-leaves-standing.md), [ADR 1881a](adr/1881a-a-stocktake-rechecks-the-last-stocktake-of-its-repository.md)) |
| Security stocktake | One repository hunted for security defects by Stocktakers that each look for some attack classes, gated by the Watchman's threat model, then as a Stocktake ([ADR 1987](adr/1987-a-security-stocktake-s-hunters-name-their-attack-classes-and-a-stocktake-keeps-findings-by-step.md)) |
| Refresh | Dependency upgrades |
