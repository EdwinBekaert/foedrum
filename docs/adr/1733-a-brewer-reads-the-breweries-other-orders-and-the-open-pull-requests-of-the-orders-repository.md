# 1733. A brewer reads the Brewery's other orders and the open pull requests of the order's repository

Date: 2026-12-15 · Status: Accepted · Amends [1729](1729-the-sanitizer-cleans-a-claimed-issue-s-text-of-what-is-aimed-at-an-ai-agent-and-foedrum-edits-it.md) (the checked text of a claimed issue now reaches a brewer through a second door) and [1730](1730-a-check-of-a-bug-report-that-says-no-stops-with-its-evidence-and-a-person-closes-the-report-or-brews-it-anyway.md) (what the check of a bug report judges a duplicate and a fix by)

## Context
The check of a bug report (ADR 1730) is asked to say a report is a duplicate of an older order or already fixed in a pull request.
It had neither list: a duplicate was looked up in the worktree's files, and no input listed a target repository's open pull requests.
Decided with the maintainer on 10 December: the check looks only inside the Brewery, at its issues, each an approved order linked to a target issue, and at the target repository's open pull requests opened by someone in `users`; never the target repository's other issues, never a pull request opened by anyone else.
Merged from issue 1734 on 14 December: both lists are inputs of the same kind to the same brewer.

## Decision
- **Two input sources, `orders` and `open-pull-requests`,** built when a fresh attempt is planned, as text with no model, only for a claimed order and left out of any other batch, of a rebuild of a finished attempt (which reads neither from GitHub) and of a brewer that does not ask.
- **`orders`:** the Brewery's other claimed orders of the same target repository, older ones first (the order each target issue was first ordered in), each by its latest batch: its Brewery issue, its target issue, its lane, its pull requests with how each ended, and its title and body, the body cut to 1 KiB, the whole within 64 KiB. The live ones and those that ended in the last 30 days are listed. An order's text is shown only when its issue part passed the secret scan and the sanitizer at its last change (the record of `order.checked`); an order whose issue changed since, was never checked or was deleted is listed without its title and body.
- **`open-pull-requests`:** the open pull requests of the order's target repository opened by a login in `users` (compared in any case), newest first, each its number, URL, title, branch, opener, body cut to 1 KiB, and its paths with their patches cut to 4 KiB for the pull request, the whole within 64 KiB. A pull request of the Brewery's own is named with its Brewery issue. The batch's own pull request is never listed, and neither is one opened by anyone else, whose files are not even read. A Brewery with no `users` lists none.
- **When an order ended is recorded:** `pull_request.ended` gains `at`, the time the intake read the end, and the fold keeps the latest as the batch's `pullRequestEndedAt`. A cancel's time is the batch's `stoppedAt`. An ended batch with no time is not listed.
- **A read that fails fails the attempt retryably,** naming the issue or the repository, as every other read of GitHub does. The text goes between nonce tags like any input, and one that holds the nonce refuses the attempt.
- **The validate brewer asks for both** (version 4), judges a duplicate from `{orders}` and names the older order in its evidence (an order is older when its Brewery issue has the lower number), and judges `fixed_in_pull_request` from `{openPullRequests}`, never from a title or a body alone.

## Consequences
- **A duplicate across two Breweries is an accepted gap:** each Brewery sees only its own orders, so two Breweries that work on one repository can each take a report the other already holds.
- `schemas/brewer.json` names the two sources and `schemas/event.json` gives `pull_request.ended` its `at`. No older log is read: nothing is kept for data written before this record, as before the first publish.
- The text of another order's issue reaches a brewer that did not claim it, so the checked-text rule of ADR 1729 now covers a second door, and a pull request's body and patch, written by someone in `users`, are untrusted input that no scan has read.
- Each fresh attempt of a brewer that asks reads one issue per listed order and one pull request list with the files of each pull request of `users`, so a Brewery with many live orders makes more reads; the lists are cut, the reads are not.
