# 2226c. `foedrum once` runs what the engineer asks, and every text says who typed it

Date: 2026-12-25 · Status: Accepted · Amends [0118](0118-retrymode-resume-loads-and-an-answer-resumes-the-session-that-asked.md) (who a resumed prompt says answered), [0261](0261-the-status-path-says-why-a-failed-attempt-failed-and-what-answered-a-question.md) (who the path says answered), [0345](0345-a-pull-request-past-a-skip-says-so-and-an-ended-batch-s-status-comment-is-left-alone.md) (how the lines name the Barkeeper's skip), [0470](0470-foedrum-rewind-note-gives-the-rewound-step-s-brewer-what-a-person-wants-from-it.md) and [1638](1638-a-rewind-note-reaches-every-later-round-of-its-step-until-a-later-rewind.md) (who the `rewind` input says rewound), [0497](0497-public-text-names-the-github-login-of-who-answered-never-the-terminal-user-name.md), [0509](0509-every-line-that-names-who-did-something-names-the-github-login-never-the-terminal-user-name.md) and [2107b](2107b-the-decisions-section-names-who-typed-each-entry-as-the-event-recorded-it.md) (a text names the Barkeeper, not a login or a recorded name, for what it decided on its own), [1832](1832-a-person-s-answer-and-rewind-notes-travel-with-the-batch-as-decisions.md) (the `decisions` input holds the Barkeeper's decisions under their own name, and a person's wins), [1908](1908-serve-s-live-lines-are-columns-and-its-command-lines-name-only-an-as.md) and [1947](1947-command-replies-and-status-name-only-the-agent-and-the-text-foedrum-outputs-names-no-adr.md) (the lines of a command of the Barkeeper say so without `--as`), [2226a](2226a-the-engineer-hands-the-barkeeper-each-right-by-kind.md) (a command through `foedrum once` is recorded `via: once`, needs no right, and may answer a list of proposals, continue at a changed issue or a held proof and approve a plan with outside facts) and [2226b](2226b-the-log-keeps-each-decision-of-the-barkeeper-and-what-a-person-decided-stands.md) (that command may undo what a person decided, and what it did stands)

## Context

The engineer asks the Barkeeper in conversation to do one thing it has no right to, or one that undoes what they decided before.
Without a way for that, the engineer hands a right over and takes it back around one command, which lets everything of that kind through meanwhile, or types the command themselves.
And the texts name the user for what the Barkeeper decided, so a reader and a later brewer take it for a person's decision.

## Decision

- `foedrum once <command>` runs a command of the Barkeeper as one the engineer asked for. It takes `--reason` as any other does, and grants no right.
- It needs no right, answers a list of proposals, continues at a changed issue or a held proof, approves a plan with outside facts, and may undo what a person decided. What it did stands as a person's decision.
- Everything else stays refused: each command the table refuses, `allow` at a refused push, `continue` and `keep` at a sanitize stop, `grant`, `revoke`, an order, and a rewind to a commit that is not the batch's own.
- `once` is read only as the first word after `foedrum`, so that one permission rule of the Barkeeper's session, such as an ask rule on `foedrum once`, matches every use. From the terminal and the plugin it is refused.
- The events of the command record `via: once`. Its `barkeeper.decided` keeps `via: barkeeper`, since the record is of what the Barkeeper typed, and adds `engineerAsked`.
- Every text that names who decided, on GitHub, in a brewer's input and in the terminal, names the Barkeeper for a decision it made on its own. For one through `once` it names the engineer as for their own and adds that the Barkeeper typed it.
- A brewer reads that a person's decision wins over one of the Barkeeper's, and the Barkeeper's further lines that read as a part of an entry or a note are quoted.

## Consequences

- That the engineer asked rests on the permission rule of the Barkeeper's session, which Foedrum cannot check. A session without one lets steered text type the command.
- The rule matches the words typed, so the session's rules also have to refuse other ways to start `foedrum`, such as through `npx` or `node`.
- A new text that names who decided reads `src/engine/typed-by.ts`.
- **Migration:** none. No file of a Brewery changes, and the new values are optional in the events an existing log holds. A Barkeeper's session needs the permission rule for `foedrum once` before the engineer relies on it.

## Alternatives considered

- **Grant and revoke around the command:** a right holds for every batch and every command of its kind until revoked, and lifts nothing a person decided.
- **A `--once` option:** a permission rule cannot match an option wherever it stands on the line.
- **Count a command through `once` as the Barkeeper's:** the engineer's word could then be undone by the Barkeeper on its own.
