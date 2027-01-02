# 1211h. The Barkeeper keeps hand steps, sets two more counts and asks helpers

Date: 2027-01-02 · Status: Accepted · Amends [0041](0041-untrusted-input-in-per-prompt-nonce-tags.md) (what a helper is told puts command output into a prompt with tags of its own, not through the function that builds brewer prompts), [0397](0397-recipe-steps-name-a-model-level-and-an-effort-of-foedrum-s-own-which-models-jsonc-translates-for-the-agent.md) (the brewer file `helper` names its own `model` and `effort`, and runs on `standard` and `moderate` where it names none), [0457](0457-the-limits-are-one-backstop-claude-s-max-turns-a-hung-process-and-a-wall-clock.md) (the default helper file sets no `maxTurns` or `stall`), [1211a](1211a-foedrum-barkeeper-opens-a-session-that-runs-only-foedrum-s-commands.md) (the session's rules also ask before `foedrum todo done`), [1211b](1211b-the-barkeeper-keeps-notes-and-a-fresh-session-starts-from-the-store.md) (the start text also lists the hand steps that wait), [1680](1680-foedrum-serve-prints-a-lasting-line-for-each-command-a-person-types.md) (a hand step added, one taken off and a helper that ran each get a line of serve's), [1758](1758-limits-hold-answers-and-continued-stuck-orders-held-pushes-retry-ci-step-named-counts-live.md) (`foedrum concurrency` also takes `--open-orders` and `--reviews`), [2226a](2226a-the-engineer-hands-the-barkeeper-each-right-by-kind.md) (`foedrum todo` and `foedrum helper` change the log and need no right), [2226b](2226b-the-log-keeps-each-decision-of-the-barkeeper-and-what-a-person-decided-stands.md) (an accepted one records no `barkeeper.decided` and takes no `--reason`) and [2226d](2226d-the-barkeeper-changes-the-counts-and-gives-the-nipper-small-work.md) (the kind `settings` covers four counts)

## Context

Some steps only the engineer can do, such as a login, and they are lost when a conversation ends.
How many orders stay open and how many reviews run at once change as often as the two counts the right `settings` covers.
A question that takes much reading fills the Barkeeper's conversation, and its session has no agent tool.

## Decision

- `foedrum todo` keeps a list of hand steps in the event store, each added and taken off with who and when. The Barkeeper lists and adds with no right; taking one off from its session asks the engineer in the permission prompt, whatever was handed over, since only they know a step is done.
- The right `settings` covers four counts: `concurrency`, `checkConcurrency`, `openOrders` and `reviewConcurrency`. No command and no right of the Barkeeper reaches another setting. A Brewery that handed the right over for the first two gets the other two with it.
- `foedrum helper <question>` has a session Foedrum starts read and answer one question. It has the read and search tools alone, reads only what the Barkeeper's session may read, loads no instruction or settings file, and gets the output of a command only from Foedrum, and only of one that reads. At most `helperConcurrency` run at once, two by default, outside the brewing slots. It runs on the Barkeeper's agent; its model level and effort are keys of its brewer file, read of that brewer alone.

## Consequences

- A step's text, which a model may have typed, reaches later sessions: it is one short line, refused when secret-shaped, at most 50 wait, and it stands in nonce tags as data.
- A helper reads text of issues and repositories and its answer reaches the Barkeeper: it can run, change and send nothing through its tools, and the answer stands in nonce tags as data.
- The limits of a helper are Claude Code's to apply, and no test runs a real claude.
- A helper costs tokens with no right and no yes of the engineer; the tokens claude reports for it are recorded.
- **Migration:** none until the first publish. An older Foedrum refuses a log that holds the new events. An existing Brewery need do nothing.

## Alternatives considered

- **A note for a hand step:** a note has no done, and the newest 30 push older ones out.
- **A second right for the two new counts:** the four limit the same thing, how much runs at once.
- **The agent tool in the Barkeeper's session:** its agents would take the session's tools and rules, its shell among them.
- **A shell for a helper, held by a hook:** Foedrum running the command needs no hook, and leaves the helper nothing to run.
