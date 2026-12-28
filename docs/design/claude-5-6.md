# Claude 5.6: what changed and which levels to use

Opus 5.6 and Sonnet 5.6 came out on 21 December 2026, and the Brewery that builds Foedrum has brewed on them since 22 December.
This page says what they changed there, what others measured, what was tested, and what each step's model and effort rests on.
**Status, 28 December 2026:** tests 1 to 5 and 7 have run, and test 6 has not.
Four settings changed on this evidence on 25 December ([ADR 2308](../adr/2308-the-security-tasters-run-at-moderate-and-the-seven-lens-taster-at-small.md)).
On 28 December more changed to bring the token use down, on thinner evidence: `gauge`, `fine` and `docs` to `moderate` and the Sonnet Tasters of a change to `small`, in every default recipe that builds ([ADR 2395](../adr/2395-the-default-recipes-run-gauge-fine-docs-and-the-sonnet-tasters-at-lower-effort.md)).
[A setting for every step](#a-setting-for-every-step) lists them all.

## In short

- **Context fills about twice as fast.** On a first attempt, the average context per turn is 1.8 times as large in `implement` and 2.4 times in deep-brew's `taste`.
- **A deep-brew batch costs about twice as much:** 1.8 times the tokens, and 2.0 times the cost at list prices.
- **The brewers read much more.** That is the largest visible cause: an Opus session reads about 7 times as much file text as before, a Sonnet session 2.3 times.
- **More effort does find more in review.** On 12 real changes, Sonnet 5.6 found 61% of the known defects at `larger`, 51% at `moderate` and 49% at `small`.
- **Opus at `small` is no saving for a Taster:** it found 58%, at 1.5 times the cost of Sonnet at `larger`.
- **Deep-brew's final Taster runs at `small`.** Opus found 63 of 132 there against 60 at `moderate`, for 5% less.
- **One Taster through seven lenses finds less than four apart at higher effort.** `pint`'s four Sonnet Tasters, as they ran on 25 December, found 80 of 132, 27% more than deep-brew's one Opus Taster at `small`, for about a third more cost; all four at `small`, as they run now, find 65 against its 63.
- **The Sonnet Tasters run at `small` to save tokens, not because it finds as much:** about 40% fewer tokens than at `larger`, and about 19% fewer defects.
- **More than half of deep-brew's cost is repeated work,** mostly after a review or a check found something.
- **The extra reading comes from the model.** On one Claude Code version, Sonnet 5.6 used 4 times the tokens of 5.5 and found 4 times as many of these defects.

## What the Brewery measured

The numbers come from the Brewery's own event store, 8 to 25 December: 6,595 brewer attempts.
Costs are relative, from the list prices of input, cache writes, cache reads and output, and are not what a subscription counts.

### Whole deep-brew batches

Only batches that reached a pull request and ran on one generation count; the numbers are medians.

| | 5.5 (154 batches) | 5.6 (30 batches) | Change |
| --- | --- | --- | --- |
| Tokens | 27.9M | 50.7M | 1.8 times |
| Relative cost | 1.0 | 2.0 | 2.0 times |
| Brewer time | 0.71 h | 0.93 h | 1.3 times |
| `implement` attempts | 5 | 4 | one fewer |
| `taste` attempts | 3 | 2 | one fewer |

The averages say less for fewer send-backs: 5.8 to 4.6 `implement` attempts, but 2.9 to 2.8 `taste` attempts.

### Merged deep-brew batches since 16 December

A later count, on 28 December, took only merged deep-brew batches ordered from 16 December, grouped by the model their sessions ran on ([#2395](https://github.com/EdwinBekaert/foedrum/issues/2395)).
It shows a smaller rise than the table above: about 19% more tokens at the median.

| Tokens per batch | 5.5 (12 batches) | 5.6 (32 batches) |
| --- | --- | --- |
| Whole batch, median | 43.8M | 52.1M |
| `gauge` | 12.6M | 16.9M |
| `docs` | under 1.5M | 6.2M |
| `fine` | 4.4M | 5.2M |
| `map` | 1.8M | 2.9M |
| `implement` | 22.3M | 18.4M |
| `taste` | 6.0M | 2.9M |

The rise sits in `gauge`, `docs`, `fine` and `map`, while `implement` and `taste` got cheaper.
The `docs` and `map` rows come from the same event store, and the issue's table does not list them.

### Each step, first attempts only

Later attempts are left out, since how many there are differs per batch.
Context is the median of each attempt's average per turn.

| Step | Model | Context, 5.5 | Context, 5.6 | Output tokens | Relative cost |
| --- | --- | --- | --- | --- | --- |
| `gauge` | Sonnet | 113k | 204k | 1.7 times | 1.8 times |
| `implement` | Sonnet | 97k | 179k | 1.9 times | 2.1 times |
| `fine` | Sonnet | 49k | 119k | 4.9 times | 3.4 times |
| `docs` | Sonnet | 95k | 170k | 3.3 times | 2.2 times |
| `mutants` | Sonnet | 39k | 71k | 2.5 times | 2.2 times |
| `taste-tests` | Sonnet | 36k | 83k | 5.3 times | 3.9 times |
| `taste` | Opus | 94k | 224k | 1.4 times | 1.9 times |
| `blend` | Opus | 23k | 37k | 1.5 times | 1.6 times |
| `map` (control) | Haiku 5.5 in both periods | 71k | 85k | 1.4 times | 1.4 times |

### What fills the context

Average per session, from the session transcripts on the Brewery's machine since 16 December:

| | Sonnet 5.5 | Sonnet 5.6 | Opus 5.5 | Opus 5.6 |
| --- | --- | --- | --- | --- |
| File reads | 5.9 | 10.4 | 5.2 | 20.5 |
| Characters read from files | 70k | 162k | 62k | 425k |
| Searches (`Grep`) | 5.2 | 10.7 | 5.0 | 11.1 |
| Tool calls per turn | 1.9 | 2.5 | 1.3 | 5.1 |
| Context at the first turn (median) | 40k | 46k | 33k | 43k |

Opus 5.6 takes fewer turns, but asks for many files at once, and everything it reads stays in the context.

### What this does not prove

- **The model is not the only thing that changed.** Claude Code went from 2.1.353 to 2.1.355 at the same time, and no batch ran 5.6 on the older version or 5.5 on the newer one.
- **Part of the rise is not the model.** `map` ran on Haiku 5.5 throughout and still costs 1.4 times as much, so the orders or the code base account for some of it.
- **Quality was not measured.** Fewer attempts may mean better work, easier orders or chance.

### Why deep-brew repeats its steps

These are the 42 deep-brew batches on 5.6 that reached a pull request, 22 to 25 December.
The shares are of the relative cost of the 24 that started since 23 December, when a batch got at most one send-back for surviving mutants.

| Why a step ran | Share of the cost |
| --- | --- |
| Its first time | 44% |
| The final review asked for changes | 19% |
| Something came up after the pull request opened | 13% |
| Mutants survived | 7% |
| The review of the tests asked for changes | 6% |
| Cellarman sent the tests back | 6% |
| Anything else, such as a failed check or a conflict | 5% |

- The first final review sent back 23 of the 42 batches.
- A repeat of it after a fix costs only about 10% less than a first one, though it already gets [the change since the round before](recipes/tasting.md), since it still reads the whole change as context.
- A merge of main into an open pull request ran the final review again in 16 of 17 cases, and 15 of those 16 approved at once.
- Lost and refused attempts are under 1% of the cost.

## What others measured

### Cost and score per effort

Artificial Analysis runs its own tests; its cost is relative to Opus at `medium`.
Foedrum's `small`, `moderate`, `larger` and `full` are Claude's `low`, `medium`, `high` and `xhigh`.

| | Cost | Minutes per task | Overall score | Code changes | Terminal work |
| --- | --- | --- | --- | --- | --- |
| Sonnet `low` | 35 | 2.6 | 46 | 45% | 46% |
| Sonnet `medium` | 46 | 3.4 | 49 | 48% | 52% |
| Sonnet `high` | 88 | 5.9 | 54 | 52% | 57% |
| Sonnet `xhigh` | 175 | 10.3 | 57 | 51% | 62% |
| Opus `low` | 89 | 4.4 | 59 | 54% | 65% |
| Opus `medium` | 100 | 4.7 | 59 | 53% | 66% |

Sonnet at `xhigh` costs more than Opus at `medium` and scores lower, so no recipe should use `full` with Sonnet.

### Code review

CodeRabbit tested the models in its own review product.

| Known bugs found | `low` | `medium` | `high` | `xhigh` |
| --- | --- | --- | --- | --- |
| Sonnet 5.6 | 70.3% | 70.3% | 70.3% | 71.6% |
| Opus 5.6 | 73.0% | 73.8% | 75.5% | 74.3% |

- At `high`, Sonnet 5.6 posted 18.8 comments per pull request against 10.4 for 5.5, and about 38% matched a known bug.
- In Foedrum a Taster's finding can send a batch back, so extra noise can cost more than the review itself.
- [ADR 0352](../adr/0352-nip-s-correctness-acceptance-and-security-tasters-run-at-high-effort-without-the-rules-read.md) put three Tasters on `larger`, because `high` found the main defect in 3 of 3 runs and `medium` in 0 of 5; that was an older Sonnet, so it needs a new run.

### Code quality

Sonar found that Sonnet 5.6 at `high` writes Java with 29% fewer issues per line than 5.5, but 35% more major bugs per line.
It did not compare effort levels.

## What the results imply

1. **The Tasters' effort is not where most of the cost is.** Moving all four of `pint`'s Tasters to `moderate` saves about 19% of their cost and loses about 15% of the defects they find; `small`, chosen since, saves about 22% and loses about 19%.
2. **Security is the one Taster where `larger` showed no gain.** With `moderate` there and the rest as shipped, the four found as much for 6% less.
3. **Reading is the larger cost.** Input that enters the context, and is read again on each turn, makes up most of a Taster's cost, but a prompt line that asks for less of it loses defects.
4. **Opus at `small` for `implement`** is still open: a Taster reads and judges, and says nothing about building.
5. **Deep-brew's final Taster loses nothing at `small`,** but its effort is a small lever: 5% of a step that is 23% of a deep-brew batch, about 1% of the batch.
6. **How deep-brew splits its final review matters more than its effort.** Four Sonnet Tasters, at the efforts of 25 December, found 27% more defects than its one Opus Taster at `small`, the reverse of what [ADR 0366](../adr/0366-deep-brew-builds-a-change-that-can-reach-a-lot-through-every-diff-lens-and-a-blocking-brett-step.md) measured on older models and one change.

## A setting for every step

How sure each row is:

- **Measured:** tested on 5.6, below.
- **Derived:** the same Taster and lens, or the same set of lenses, was measured in another recipe.
- **Flight only:** a Flight on the ten demo orders compared it, and nothing on Foedrum's own orders did.
- **Not measured:** nothing on 5.6 compares it with another setting, so it stayed as it was, unless the table of changed settings lists it as lowered to save tokens.

### Settings that changed

| Recipe and step | Before | Now | How sure | Why |
| --- | --- | --- | --- | --- |
| `pint` `correctness` | Sonnet `larger` | Sonnet `small` | Measured | by itself 31 of 132 defects against 41 at `larger`: lowered for the tokens |
| `pint` `acceptance` | Sonnet `larger` | Sonnet `small` | Measured | by itself 25 against 31: lowered for the tokens |
| `pint` `security` | Sonnet `larger`, `moderate` from 25 December | Sonnet `small` | Measured | by itself 7 against 10 at `moderate` and 11 at `larger`, but the set has only 4 security defects, all minor |
| `pint` `design-conformance` | Sonnet `moderate` | Sonnet `small` | Measured | by itself 22 against 26: lowered for the tokens |
| `infection-check` `correctness`, `acceptance`, `security`, `design-conformance` | as in `pint` | Sonnet `small` | Derived | the same four Tasters as in `pint` |
| `dry-hop` `acceptance`, `design-conformance` | Sonnet `larger`; Sonnet `moderate` | Sonnet `small` | Derived | the same Tasters as in `pint` |
| `dry-hop` `test-design` | Sonnet `larger` | Sonnet `small` | Not measured | its lens has only 3 defects in the set, and none of the Tasters measured reads it: lowered for the tokens |
| `deep-brew` `taste` | Opus `moderate` | Opus `small` | Measured | 63 defects against 60, fewer other findings, 5% cheaper |
| `guest-tasting` `taste` | Opus `moderate` | Opus `small` | Derived | the same seven lenses in one Taster as in `deep-brew` |
| `deep-brew` `gauge` | Sonnet `larger` | Sonnet `moderate` | Flight only, at `small` | 16.9M tokens a batch against 12.6M on 5.5; on the demo orders `small` used about 20% fewer tokens per session than `larger`, but only about 6% fewer for the whole step (13 sessions against 11), with the same hidden-test passes |
| `deep-brew` `fine` | Sonnet `larger` | Sonnet `moderate` | Not measured | 5.2M tokens a batch against 4.4M on 5.5 |
| `deep-brew` `docs` | Sonnet `larger` | Sonnet `moderate` | Not measured | 6.2M tokens a batch against under 1.5M on 5.5 |
| `pint` `gauge` | Sonnet `larger` | Sonnet `moderate` | Flight only, at `small` | derived from deep-brew's rise; the Flight in the row of deep-brew's `gauge` ran through `pint` |
| `pint`, `infection-check` `fine` | Sonnet `larger` | Sonnet `moderate` | Not measured | derived from deep-brew's rise; it committed nothing in 69 of 161 attempts |
| `pint`, `infection-check`, `nip` `docs` | Sonnet `larger` | Sonnet `moderate` | Not measured | derived from deep-brew's rise |

No test measures `gauge`, `fine` or `docs` at a lower effort on Foedrum's own orders, and their rise in cost was counted in deep-brew alone, so what their rows save, and whether they cost quality, is not known ([#2395](https://github.com/EdwinBekaert/foedrum/issues/2395)).
The Sonnet Tasters did not pass test 2's own rule, that a lower effort finds as many defects: ADR 2308 kept `correctness` and `acceptance` at `larger` for that reason, and ADR 2395 sets it aside for the token use.
Every run of that test gave all four Tasters one effort, so a mix of efforts per lens was never run; the numbers per Taster are read out of those runs.
The two Opus `taste` rows are the exceptions to the rule that a `strong` step runs at `moderate` ([ADR 1517](../adr/1517-a-strong-step-runs-at-moderate-effort-in-the-default-recipes.md)).

### Settings that stay

| Step | Recipes | Setting | How sure | Why, and what could change it |
| --- | --- | --- | --- | --- |
| `implement` | `deep-brew`, `pint`, `infection-check` | Sonnet `larger` | Not measured | the comparison of #2026 decides; Opus at `small` costs about the same in others' tests and scores higher |
| `taste-tests` | `deep-brew`, `pint`, `infection-check` | Sonnet `moderate` | Not measured | its lens has only 3 defects in the set |
| `mutants`, `survey` | the recipes that have them | Sonnet `moderate` | Not measured | a small share of the cost |
| `map` | the recipes that have it | Haiku `moderate` | Not measured | already on the cheapest level |
| `blend` | `deep-brew`, `pint`, `infection-check`, `dry-hop` | Opus `moderate` | Not measured | about 2% of a deep-brew batch |
| `nip` | `nip` | Opus `moderate` | Measured on 5.5 only | Sonnet passed the same 30 of 30 runs, but left 36 unfixed findings against 28 (#1878) |
| `polish` | `dry-hop` | Opus `moderate` | Not measured | rarely run |
| `validate`, `triage` | `infection-check` | Opus `moderate` | Not measured | a wrong verdict on a bug misleads every later step |
| `plan`, `lauter`, `coverage`, `security` | `mash`, `deep-mash` | Opus `moderate` | Not measured | a wrong plan costs every sub-order |
| `scout` and the other plan lenses | `mash`, `deep-mash` | Sonnet `moderate` | Not measured | the seeded plan can test them |
| `innkeep` | `mash-in` | Sonnet `small` | Not measured | already the lowest effort |
| `write` | `split-batch` | Opus `moderate` | Not measured | rarely run |
| `audit`; `taste` | `split-batch` | Sonnet `moderate`; Sonnet `larger` | Not measured; derived | `taste` reads through correctness and acceptance, which find more at `larger` |
| `formulate`, `trial`, `panel` | `pilot-batch` | Opus `moderate` | Not measured | rarely run |
| `crop` | `repitch` | Sonnet `moderate` | Not measured | rarely run |
| every hunter, `threat-model` and `refute` | `stocktake`, `security-stocktake` | Sonnet `larger` | Not measured | they read a whole repository, not a change, so the Tasters' result does not carry over |
| `walk-through` | `stocktake`, `security-stocktake` | Opus `moderate` | Not measured | a person is in the session |

## The tests to run

Each starts with `--dry-run`, which shows what will run before any token is spent.

| # | Question | How | It counts when |
| --- | --- | --- | --- |
| 1 | Is it the model or Claude Code? | The escaped defects on Sonnet 5.5 and Sonnet 5.6, same effort, on one Claude Code version | 5.6 uses clearly more tokens on the same version |
| 2 | Which effort do the Sonnet Tasters need? | The escaped defects on `standard` at `small`, `moderate` and `larger` | a lower effort finds as many defects with no more other findings |
| 3 | Is Opus at `small` a better Taster than Sonnet at `larger`? | The escaped defects on `strong` at `small`, next to test 2 | it finds at least as much for no more tokens |
| 4 | Does lower effort also cut the reading? | The tokens of tests 2 and 3 | input tokens fall, not only output |
| 5 | Does a prompt line cut the reading? | One brewer's prompt with and without a line to read only what its step needs | tokens fall and the same defects are found |
| 6 | Which level should `implement` run on? | The comparison of #2026 | its own rule, decided there |
| 7 | Which effort does deep-brew's final Taster need? | The escaped defects with one Taster through its seven lenses, on `strong` at `small` and `moderate` | `small` finds as many defects |

A recipe can change on the results of tests 1 to 5 and 7 without waiting for test 6, which is about 45 full brews.
`--escaped` takes `--model` and `--effort` ([ADR 2284](../adr/2284-the-escaped-set-is-tasted-on-any-model-and-effort-and-tells-good-levels-apart.md)); tests 1 to 5 and 7 ran before it did, on a changed copy of the script.
It tastes through `pint`'s four Tasters, so test 7's one Taster is not among its options.
What a subscription counts per model is not published, so each test also notes the share of the usage window it used, where that can be read.

## What the tests showed

All ran on Claude Code 2.1.355 on 25 December, three runs per setting.

### The two easier sets no longer tell levels apart

- **The seeded change:** Sonnet 5.6 at `moderate` found 7 of 7 planted defects in every run.
- **The real heads of #879:** it named the main defect in 3 of 3 runs, where an older Sonnet at the same effort did in 0 of 5 ([ADR 0352](../adr/0352-nip-s-correctness-acceptance-and-security-tasters-run-at-high-effort-without-the-rules-read.md)).

### The escaped defects do

The set is 12 changes with 44 defects that got past the brewers and the Tasters, tasted by `pint`'s four Tasters, all four on the setting named.
Costs are relative to Sonnet 5.6 at `larger`, from the list prices.

| Setting | Defects found | Per run, of 44 | Other findings per change | Tokens per change | Relative cost |
| --- | --- | --- | --- | --- | --- |
| Sonnet 5.6 `small` | 65 of 132 (49%) | 21, 20, 24 | 7.3 | 2.8M | 0.67 |
| Sonnet 5.6 `moderate` | 67 of 132 (51%) | 25, 22, 20 | 8.5 | 3.3M | 0.74 |
| Sonnet 5.6 `larger` | 80 of 132 (61%) | 30, 24, 26 | 9.9 | 5.0M | 1.00 |
| Opus 5.6 `small` | 76 of 132 (58%) | 24, 26, 26 | 9.5 | 2.4M | 1.50 |
| Sonnet 5.5 `moderate` | 17 of 132 (13%) | 7, 5, 5 | 2.2 | 0.8M | 0.31 |

Counted again on 28 December from the transcripts, retries included, over all 12 changes ([#2395](https://github.com/EdwinBekaert/foedrum/issues/2395)):

| Setting | Runs | Defects found, of 44 | Tokens |
| --- | --- | --- | --- |
| Sonnet 5.6 `small` | 3 | 21, 20, 24 | 34M to 39M |
| Sonnet 5.6 `moderate` | 3 | 25, 22, 20 | 39M to 47M |
| Sonnet 5.6 `larger` | 3 | 30, 24, 26 | 61M to 64M |
| Sonnet 5.5 `larger` | 1 | 12 | 27M |

- **`small` against `larger`:** about 40% fewer tokens and about 19% fewer defects.
- **`small` against Sonnet 5.5 at `larger`:** about 80% more defects for about a third more tokens, though 5.5 ran once.

### Per Taster, Sonnet 5.6

Known defects each Taster found by itself, of 132, whatever lens the defect belongs to.

| Taster | `small` | `moderate` | `larger` |
| --- | --- | --- | --- |
| correctness | 31 | 30 | 41 |
| acceptance | 25 | 22 | 31 |
| security | 7 | 10 | 11 |
| design conformance | 22 | 26 | 29 |

- `pint` as it was (three on `larger`, design conformance on `moderate`) comes to 79 when its Tasters are put together from these runs, against 80 with security on `moderate`.
- Only 4 of the 44 defects are security ones, all minor, so 10 against 11 says little about how either setting finds a serious security defect.

### A prompt line to read less costs defects

The same 12 changes, with `pint`'s four Tasters as they were, with and without this line in the Taster's prompt.

> Read only what your review needs.
> Open a file outside the change only to settle a question about the change that you can name, and then only the lines around it: search first, and read with an offset and a limit.
> Of a decision record or a design page, read the title and the status first, and the rest only when it decides something this change touches.
> Never read a file to be complete, and stop once the question is settled.

| | Without the line | With the line |
| --- | --- | --- |
| Defects found | 79 of 132 | 68 of 132 |
| Per run, of 44 | 30, 24, 25 | 23, 21, 24 |
| Found by correctness alone | 41 | 32 |
| Other findings per change | 9.4 | 8.2 |
| Tokens per change | 4.4M | 4.1M |
| Relative cost | 1.00 | 0.92 |

- The line saves 8% of the cost and loses 14% of the defects, so for a Taster the reading pays for itself.
- The side without the line is put together from the runs above: three Tasters at `larger`, design conformance at `moderate`.
- It says nothing about the steps that build, which read for another purpose.

### Deep-brew's final review: one Taster through seven lenses

The same 12 changes and 44 defects, three runs each, with one Taster through all seven diff lenses, as `deep-brew` runs it.
Costs are on the same scale as the escaped defects above; the last row is `pint`'s four Tasters with security at `moderate`, put together from those runs.

| Setting | Defects found | Per run, of 44 | Other findings per change | Tokens per change | Relative cost |
| --- | --- | --- | --- | --- | --- |
| Opus 5.6 `moderate`, as it was | 60 of 132 (45%) | 20, 20, 20 | 6.3 | 1.2M | 0.68 |
| Opus 5.6 `small` | 63 of 132 (48%) | 22, 22, 19 | 5.2 | 1.1M | 0.64 |
| `pint`'s four Sonnet Tasters | 80 of 132 (61%) | | | | 0.86 |

- Three runs were repeated because the Taster had read Claude Code's own folder outside its worktree: a clean repeat counts, and otherwise the first run does.
- In one run of Opus at `small` the repeat did the same, so the first counts; by the script's own rule, which takes the last, `small` finds 62.
- Sonnet at `larger` through all seven lenses was stopped after three runs on one change: it cost about 1.2 times as much as Opus at `moderate` there and took more than three times as long, which is too little to judge it on.
- The four Tasters read no test design, necessity or cross-platform lens, but a finding counts whatever lens it names.
- Four Tasters also write more other findings, which can send a batch back more often, so their real cost in `deep-brew` is not known.

### What this does not prove

- **The runs of one setting differ by up to 6 defects,** so a gap of a few, such as Opus against Sonnet at `larger`, is no difference.
- **The set is unfair to 5.5:** its defects are ones that earlier Tasters had missed.
- **The other findings were not judged,** so how many are real is not known; each can send a batch back.
- **Only Tasters were measured,** on changes that are larger than most.

## Sources

- [Anthropic: Opus 5.6 and Sonnet 5.6](https://www.anthropic.com/claude-opus-5-6-and-sonnet-5-6) and [effort levels](https://platform.claude.com/docs/en/build-with-claude/effort), which advise starting both models at `medium`
- [Artificial Analysis: Opus 5.6 against Sonnet 5.6](https://artificialanalysis.ai/models/comparisons/claude-opus-5-6-vs-claude-sonnet-5-6)
- [CodeRabbit: code review on 5.6](https://www.coderabbit.ai/blog/claude-opus-sonnet-5-6-code-review)
- [Sonar: code quality on 5.6](https://www.sonarsource.com/blog/claude-opus-5-6-and-sonnet-5-6-evaluation/)
