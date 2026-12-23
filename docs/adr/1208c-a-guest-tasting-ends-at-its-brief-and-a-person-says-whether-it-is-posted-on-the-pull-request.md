# 1208c. A guest tasting ends at its brief, and a person says whether it is posted on the pull request

Date: 2026-12-18 · Status: Accepted · Amends [1208b](1208b-the-guest-tasting-recipe-tastes-a-claimed-pull-request-at-its-approved-head-and-skips-a-proven-dependabot-bump.md) (the guest recipe has no writing step, yet its batch no longer goes on tap at its end: it stops at its brief, and one comment on the pull request may follow) · Amended by [1209](1209-a-later-round-of-a-guest-tasting-judges-the-earlier-findings-and-reads-the-new-commits.md) and [2008](2008-a-proven-dependabot-bump-runs-the-system-once-before-its-brief-says-ready.md)

## Context
[1208b](1208b-the-guest-tasting-recipe-tastes-a-claimed-pull-request-at-its-approved-head-and-skips-a-proven-dependabot-bump.md) tastes a claimed pull request and writes nothing from it, so what the tasting found stays in the Brewery's ledger. The person who ordered it wants to read it where the pull request is, and may want to post it there for its author. The pull request can be public, and what it holds is a stranger's: its title, the files it changes and the tails of checks that ran its head. The Lab tech's summary and the Tasters' findings are a model's words.

## Decision
- **A claimed pull request's batch stops at the end of its recipe** as the Stuck reason `guest_brief` (`{ stepId }`, the step the recipe ended at), instead of going on tap. It offers `answer` and `cancel`, and asks one question, which `foedrum answer <n> post` or `foedrum answer <n> stop` answers. A Taster that failed keeps the stop it had; a batch that claimed no pull request goes on tap as before. The stop says nothing of the step's work, so it never marks an earlier resolution of that step as failed.
- **`stop` ends the batch as a cancel does and posts nothing. `post` puts the batch on tap with no pull request**, and the brief is one comment on the claimed pull request, through the effect ledger under `[batch, "guest-brief"]`, found by its marker before it is applied, so a killed driver posts once. It is due only for a claimed batch on tap whose latest stop is a `guest_brief` an answer resolved, so no batch that ended before this record is written again. No note is taken: no brewer reads the answer.
- **The brief is written from recorded facts.** It opens with the pull request's title and the head the person approved; says what the change does (the Lab tech's summary, when the recipe has one); names what to read first and the review effort from the pull request's files, the findings' files counted first; reads each check as it ended, a failed one first, with the tail it printed; lists the open findings of each Taster, ten at most and a count of the rest; shows the risk left and, once the proof branch is known, each claim the Lab tech saw or did not see with its links. A Taster that was skipped for a Dependabot bump reads as not run. The text is cut below GitHub's limit before the marker is added.
- **Every text of a model, a check or a stranger goes through the merge brief's frame**: read for secrets in its first thousand characters on one line, then written as plain text, so no mention, marker, link or Markdown acts on GitHub. The brief shows a mention as text (`&#64;name`) rather than taking its `@` out, and takes out closing keywords before an issue reference, since the pull request is a stranger's and a person reads the brief as they read the pull request.

## Consequences
- A guest batch always waits for a person at its end, also for a Dependabot bump, which has no findings: `stop` is the answer that leaves it as it was.
- The brief is read only after `post`: the stop's text shows no brief, and a person who wants it first reads the ledger.
- The Brewery's token comments on a pull request of a repository it does not own, once a person says so.

## Alternatives considered
- **Post the brief when the recipe ends.** A stranger's pull request is public, and a model's findings would reach it with no person's say.
- **A step of the recipe that posts.** The guest recipe writes nothing from the pull request, which `guest` keeps true; the answer is the person's own command.
- **Take a mention out of the text, as the merge brief does.** The brief of a pull request a stranger wrote quotes names of files and checks, and a name shown as text is more honest than a name taken out.
