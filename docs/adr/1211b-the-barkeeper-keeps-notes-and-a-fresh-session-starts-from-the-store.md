# 1211b. The Barkeeper keeps notes, and a fresh session starts from the store

Date: 2026-12-27 · Status: Accepted · Amends [0041](0041-untrusted-input-in-per-prompt-nonce-tags.md) (the start text puts log text into the Barkeeper's prompt with tags of its own, not through the function that builds brewer prompts), [1211a](1211a-foedrum-barkeeper-opens-a-session-that-runs-only-foedrum-s-commands.md) (the prompt holds more than the brewer file, claude gets a first message, and the session also reads the shipped docs), [2226a](2226a-the-engineer-hands-the-barkeeper-each-right-by-kind.md) (`foedrum note` changes the log and needs no right), [2226b](2226b-the-log-keeps-each-decision-of-the-barkeeper-and-what-a-person-decided-stands.md) (an accepted `foedrum note` records no `barkeeper.decided` and takes no `--reason`), [1680](1680-foedrum-serve-prints-a-lasting-line-for-each-command-a-person-types.md) (a note of the Barkeeper gets a line of serve's), [0377](0377-the-package-ships-the-javascript-tsc-emits-and-ci-starts-the-installed-tarball.md) (the package holds docs too) and [1828](1828-a-change-to-docs-reaches-the-tests-that-read-it-a-folder-named-by-join-parts-included.md) (the package ships docs now; a `src/` file still reads no page, so its rule holds)

## Context

A Barkeeper's session starts empty: the engineer has to ask what waits, what was decided before is out of sight, and what the last session still had open is lost with its window.
A long conversation is compacted, and its summary may drop an open point.
The session reads the Brewery and checkouts of the target repositories, none of which need hold Foedrum's own docs.

## Decision

- `foedrum note '<text>'` records `barkeeper.noted`. It is the Barkeeper's memory: it needs no right, takes no `--reason`, records no `barkeeper.decided`, names no batch and changes none. `foedrum serve` prints one line for it. From the terminal and the plugin `foedrum note` is refused.
- A note is at most 300 characters. One with a secret-shaped word is refused without repeating it, as any command of the Barkeeper is.
- `foedrum note` without a text prints the newest 30, so the running session can read them again.
- Foedrum writes a start text from the event log as the session opens: what waits, the running batches, the rights handed over, the twenty newest decisions and the newest 30 notes.
  What a model or an issue's author wrote stands in tags with a nonce made for that session, as data.
- claude gets a first message in Foedrum's own words, which asks for the opening, so the session speaks first.
- The prompt holds the brewer file, a guide (`defaults/barkeeper/guide.md`), where the shipped docs are, the checkouts and the start text. A test checks the guide against the kinds of Stuck and the command registry.
- The package ships `docs/design/`, `docs/glossary.md` and `docs/architecture.md`, and no decision record. The session's settings let it read that folder.
- The brewer file says to search the shipped docs rather than read them all, to keep a note as a point comes up, to read a decision record on GitHub when asked why, and after a compaction to run `foedrum note`, `foedrum status` and `foedrum decisions` again.

## Consequences

- A note reaches the state branch, and each later session while it is among the newest 30, and needs no right, so steered text can write one. The start text holds it tagged as data, and what holds a session that follows it are still the rights and the hook.
- A guide that leaves a new kind of Stuck or a new command out fails a test.
- The start text is read once: what changes while the session is open shows only through the commands.
- A log that does not fold opens no session, as it answers no command.
- The package grows by the docs, whose links to decision records and to code lead nowhere in an install.
- In a checkout of Foedrum the folder of the shipped docs holds the decision records too.
- **Migration:** none until the first publish. An older Foedrum refuses a log that holds `barkeeper.noted`. A Brewery need change nothing; one with its own `brewers/barkeeper.md` gets the guide and the start text, but the new rules of the default file only once it copies them into its own.

## Alternatives considered

- **Claude's auto memory:** it is off, so that nothing of the engineer's own reaches the session, and it would stay on one machine, unseen by the log.
- **A note file in the Brewery:** the session may not edit a file.
- **A right for notes:** the engineer would have to hand over the assistant's memory before it remembers anything.
- **The docs copied under `defaults/`:** two copies drift.
- **`foedrum note` under `--reason`:** the note is the reason it exists, and it decides nothing.
