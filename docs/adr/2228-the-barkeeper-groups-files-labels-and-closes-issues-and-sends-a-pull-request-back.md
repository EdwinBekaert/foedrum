# 2228. The Barkeeper groups, files, labels and closes issues, and sends a pull request back

Date: 2026-12-26 · Status: Accepted · Amends [0030](0030-only-commands-that-change-state-are-recorded.md) (one more read-only command, and a person's `group`, `file`, `label` and `close` record no `by` or `via`), [0033](0033-chaos-tests-effects-found-by-key-and-leases-at-start.md) (a command's writes on issues are finished by running it again, not by a restarted engine), [0050](0050-the-intake-of-target-repository-issues.md) and [0068](0068-the-intake-in-foedrum-serve-brewery-orders-and-routing-by-label.md) (neither intake picks a grouped issue), [0125](0125-the-foedrum-plugin-is-markdown-skills-that-run-the-terminal-with-via-plugin.md) (six terminal commands with no skill), [0382](0382-a-review-that-asks-for-changes-sends-a-batch-back-along-its-pull-request-route.md) (a note typed with `send-back` is a review that asks for changes), [0383](0383-rack-archives-finished-batches-and-deletes-old-archive-folders-and-temporary-files.md) (rack leaves `batches/issues/`, and keeps a batch while the close of a grouped issue is due), [2226a](2226a-the-engineer-hands-the-barkeeper-each-right-by-kind.md) (five more kinds), [2226b](2226b-the-log-keeps-each-decision-of-the-barkeeper-and-what-a-person-decided-stands.md) (five more columns of what stands) and [2226d](2226d-the-barkeeper-changes-the-counts-and-gives-the-nipper-small-work.md) (`nipper` refuses an issue `file` or `group` opened)

## Context

The Barkeeper has no command but Foedrum's own, so what it does on GitHub needs one.
Without it the engineer gathers reports into a ticket, files what is missing and closes what is done by hand, and writes a review on GitHub to send a pull request back.

## Decision

- `group`, `file`, `label`, `close` and `send-back` are commands, each a kind the engineer hands over, and a person's from a terminal. `barkeeper` is a reading command.
- A write on an issue asks whether it may be given before it reaches GitHub, keeps what it did in the ledger under the batch id `issues`, and marks what it writes, so a run again after a stop halfway finds it. No new event type records it.
- They act on the Brewery and the repositories foedrum.jsonc names, and no other. The Barkeeper's reason is posted with a write on an issue, not with a note. A line that looks like a secret is left out of what is posted.
- A grouped original is labelled `foedrum:grouped`, which neither intake picks as an order of its own, and keeps its title and text. Foedrum closes it once every pull request of the ticket's work merged, naming them.
- An original that a later ticket took over is closed by that later ticket alone.
- A person frees an original by taking its label off: the label is read before the comment and again before the close, and a freed one stays open.
- Rack keeps a ticket's batch while the close of one of its originals is due, and never archives `batches/issues/`, which a rebuild must read.
- A ticket that would pass what GitHub takes is refused: a reporter's text is never cut.
- `label` adds no label that orders an issue.
- What `file` or `group` opened carries the engineer's login, though a model wrote or gathered its text, so `nipper` refuses it.
- A note of `send-back` is recorded as one more review in `pull_request.reviews_read`, ahead of GitHub's, with an id no GitHub review's reaches. The route, the prompt and the replies are the review's own. The Barkeeper's note is no decision of a person. A public text names a person who typed a note by the GitHub login gh uses, since the recorded name is the terminal's, and names the Barkeeper for its own.
- `foedrum barkeeper --json` gives the overview from the event log alone, with the twenty newest decisions and how many more there are.
- A person's decision that refuses `cancel` on an issue refuses `group` and `close` of it; a stop or a takeover refuses `send-back`.

## Consequences

- The ledger's entry of a person's `group`, `file`, `label` or `close` names neither who gave it nor from where; the Barkeeper's are in `barkeeper.decided` too.
- A grouped issue stays open, and is grouped again only once a person takes the label off.
- The start of a ready sub-order does not read the label, so a sub-order grouped before it started is still started.
- A ticket closed with no merge leaves its originals open and labelled, for a person to close or to take the label off.
- A batch on tap or brewing alone takes a note; a Stuck batch waits for its stop to be answered.
- A recipe with no `onPullRequestFail`, one with only `onConflict` included, takes no note: the command is refused rather than leaving the batch Stuck.
- Editing a ticket's text, size and milestone, and changing settings beyond the counts, have no command yet.
- **Migration:** none before the first publish. An existing log holds no send-back note and no entry under `issues`.

## Alternatives considered

- **A new event type for each write:** the ledger already records external effects once.
- **A comment on the pull request that the intake reads:** the note would take a pass to arrive, and be a review by the login of whoever runs gh.
- **Close the originals with `Closes` lines:** a pull request of a target repository names no issue of the Brewery, and GitHub would close before the last pull request of a split ticket merged.
