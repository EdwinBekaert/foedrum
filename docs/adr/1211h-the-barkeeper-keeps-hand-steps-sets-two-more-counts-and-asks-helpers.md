# 1211h. The Barkeeper keeps hand steps, sets two more counts and asks helpers

Date: 2027-01-02 · Status: Accepted

## Context

Some steps only the engineer can do, such as a login, and they are lost when a conversation ends.
How many orders stay open and how many reviews run at once change as often as the two counts the right `settings` covers.
A question that takes much reading fills the Barkeeper's conversation, and its session has no agent tool.

## Decision

- `foedrum todo` keeps a list of hand steps in the event store, each added and taken off with who and when. The Barkeeper lists and adds with no right; taking one off from its session asks the engineer in the permission prompt, whatever was handed over, since only they know a step is done.
- The right `settings` covers four counts: `concurrency`, `checkConcurrency`, `openOrders` and `reviewConcurrency`. No command and no right of the Barkeeper reaches another setting. A Brewery that handed the right over for the first two gets the other two with it.
- `foedrum helper <question>` has a session Foedrum starts read and answer one question. It has the read and search tools alone, reads only what the Barkeeper's session may read, loads no instruction or settings file, and gets the output of a command only from Foedrum, and only of one that reads. At most `helperConcurrency` run at once, two by default, outside the brewing slots.

## Consequences

- A step's text, which a model may have typed, reaches later sessions: it is one short line, refused when secret-shaped, at most 50 wait, and it stands in nonce tags as data.
- A helper reads text of issues and repositories and its answer reaches the Barkeeper: it can run, change and send nothing through its tools, and the answer stands in nonce tags as data.
- The limits of a helper are Claude Code's to apply, and no test runs a real claude.
- A helper costs tokens with no right and no yes of the engineer; its use is recorded.

## Alternatives considered

- **A note for a hand step:** a note has no done, and the newest 30 push older ones out.
- **A second right for the two new counts:** the four limit the same thing, how much runs at once.
- **The agent tool in the Barkeeper's session:** its agents would take the session's tools and rules, its shell among them.
- **A shell for a helper, held by a hook:** Foedrum running the command needs no hook, and leaves the helper nothing to run.
