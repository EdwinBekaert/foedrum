# 1211g. `foedrum ticket` reads and edits any ticket, and the Barkeeper's changes that could order one ask

Date: 2027-01-01 · Status: Accepted · Amends [1211a](1211a-foedrum-barkeeper-opens-a-session-that-runs-only-foedrum-s-commands.md) (the session also asks before `foedrum ticket rewrite`, and its hook takes `foedrum ticket` only with its action next), [2226c](2226c-foedrum-once-runs-what-the-engineer-asks-and-every-text-says-who-typed-it.md) (`foedrum once` runs `milestone close` too), [1211e](1211e-a-review-problem-has-a-score-and-an-outcome-and-a-person-s-lasting-outcome-is-a-lesson.md) (a miss counts for a ticket `foedrum file --missed-in` opened, whoever gh's login is), [1211f](1211f-foedrum-discuss-opens-a-conversation-about-one-ticket.md) (a rewrite is not a discussion's alone, and one GitHub does not list yet is said to be not recorded), [2226a](2226a-the-engineer-hands-the-barkeeper-each-right-by-kind.md) (the rights `size` and `milestone`, and `milestone-close` stays the engineer's) and [2228](2228-the-barkeeper-groups-files-labels-and-closes-issues-and-sends-a-pull-request-back.md) (`file` takes `--missed-in`)

## Context

The Barkeeper could file, group, label and close issues, but not read a whole ticket, keep its text right or plan it into a milestone. A ticket's text is what brewers work from, and a milestone can be what an intake filter claims an issue by, so an edit can order work.

## Decision

- `foedrum ticket read` and `ticket list --milestone` need no right. They print what GitHub holds between nonce tags, a long ticket in parts.
- `foedrum ticket rewrite` is the discussion's rewrite for any ticket, through the same code. It asks the engineer each time, by a permission rule with the whole new text in the command, and no right takes that away. It needs every part of the ticket read as it still is.
- `foedrum ticket size` and `ticket milestone` are each a right of their own. With it, they still take `foedrum once` for a ticket that is ordered, waits for a slot or for another sub-order, or has labels that order it at the next poll; `milestone` also where the ticket would meet its repository's intake filter afterwards or its labels cannot be read. `size` is refused while an order of the ticket runs. A size is a line of the text, never a label, and its edit counts as approved, since Foedrum writes the sentence.
- `foedrum milestone close` runs through `foedrum once` alone, and only when no issue of the milestone is open. A milestone name is taken in every repository of the Brewery that has it, as `ticket list` takes it.
- What was read of a ticket is a file under the Brewery's `.foedrum/`, since a read writes nothing to the log.
- Each change is an `effect.applied` entry of the issue ledger, so the log gains no event type: a size's and a milestone's with the old and the new value, a size's also with who made the edit and when, a rewrite's with who made each change and when, as a discussion's, and a close's with the milestone's name and the repositories.
- `foedrum file --missed-in` writes the line `Missed in <owner>/<repo>#<number>` and keeps it in the ledger, by which the miss counts whoever gh's login is. It names no repository that a reader of the issue may not be able to read, and neither does what is typed into `file`, `group`, `label` or `close` and posted, the reason included, or the new title and text of a rewrite.
- An issue of the Brewery named with an alias of the Brewery is one ticket with its number for `ticket`, `group`, `label`, `close`, `not-now`, a discussion and the Barkeeper's `recipe <issue> nip`. An order of it may have either name, so the ledger keeps the Brewery's name with such a ticket, and what a command reads of a ticket's orders it reads by both, as it does what a person decided on them, and a rank or a continue ends once the orders by both names have.
- A size or a rewrite that GitHub took and does not list yet exits with 1 and says so, as one whose changes cannot be read does: it does not count as approved.

## Consequences

- The text a `size` writes goes out under gh's login without the engineer reading it. It is one sentence Foedrum writes.
- GitHub has no conditional write, so a change made between a read and its write is overwritten.
- Whether a ticket asks is read when the command runs, so an order or a label that comes just after is not seen.
- A ticket whose text does not fit in the hook's 10,000 characters a command cannot be rewritten from the session.
- A permission rule matches the words typed, so the hook takes `foedrum ticket` only with its action next, as a plain word.
- The `what stands` table gains the columns `ticket` and `milestone close`, which no decision of a person refuses.
- **Migration:** none until the first publish.

## Alternatives considered

- **One right for every edit of a ticket's text:** a yes given once would then cover any later text, which brewers work from.
- **A size label:** a label can order work, and a second place for the size would disagree with the text.
- **Recording each read in the log:** a read would then write, and the log is published.
- **Refusing a change that could order a ticket:** the engineer could then only make it in a browser.
