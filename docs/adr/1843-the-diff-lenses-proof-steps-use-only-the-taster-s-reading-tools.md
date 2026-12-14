# 1843. The diff lenses' proof steps use only the Taster's reading tools

Date: 2026-12-14 · Status: Accepted · Amends [1748](1748-the-diff-lenses-and-the-writing-brewers-name-the-kinds-the-review-found.md) (the "How to prove it" steps of correctness and security read and count with `Read`, `Grep` and `Glob`, and a count that needs history is risk left).

## Context
ADR 1748 gave the correctness and security diff lenses a "How to prove it" section: find every raw `BEGIN` with `git grep`, date each stored field the change reads with `git log -S`, and count a list's size with `git ls-files`, `git ls-tree -r -l` and `git log --oneline | wc -l`.
A Taster cannot do these steps.
The default Taster's tools are `Read`, `Grep`, `Glob` and an edit of its own out doc, with `"access": "read"`, and its prompt says it runs no commands and has no git (`defaults/brewers/taster.md`).
The engine gives git rules only to a brewer with `"access": "write"` and `git.commit: true`.
The Taster that `/brew-review` starts has `Read`, `Grep` and `Glob` behind the read guard, and reads the same lens files (`.claude/agents/taster.md`).
A Taster that follows the steps asks for a tool it does not have: the step fails, or the Taster guesses the number.
The `git log -S` step also named `src/schemas`, Foedrum's own layout, in a lens every repository's Brewery reads.

## Decision
- **The proof steps use the tools a Taster has.** Correctness finds every raw `BEGIN` with Grep, and security counts the files a pattern matches with Glob and the lines that match with Grep's count mode.
- **A stored field is judged by what the Taster can see, not by its date.** For each stored field or event the change reads, the Taster asks whether the change adds it, which the change's diff shows, or whether the schema that reads it marks it optional or gives it a default, which a Grep of the schema shows. A field the change adds is missing from every record written before it, and the Taster says what such a record means to the new code. The step names no path.
- **A count the Taster cannot make is risk left.** A count that needs the repository's history, such as the number of commits, goes under `riskLeft` as not verified, with what the Taster could count instead.
- **The Taster gets no git.** Giving it git would widen a read-only brewer's permissions for three lines of a prompt; the steps keep what each is for without it.

## Consequences
- The Taster's tools stay as they are, in `defaults/brewers/taster.md` and `.claude/agents/taster.md`.
- No default lens and no read-only default brewer asks the brewer to run a command.
- A Taster no longer dates a stored field that an earlier change added: a field added before the change and read as if always present is found only through the schema's optional marks and defaults.

## Existing Brewery
Nothing by hand: a Brewery with no copy of a default lens reads the new text at its next run. A Brewery with its own copy of the correctness or security lens keeps the old steps until it copies the lens again.

## Alternatives considered
- **Give the Taster read-only git (`git log`, `git grep`, `git ls-files`):** a command allow rule for a read-only brewer widens what it can start, and a git option such as `--output` writes a file; the reading tools do each step but the history count, which is left as risk.
- **Drop the proof steps:** ADR 1748 found two of the review's findings that the kinds alone missed through them; the steps stay, done with the tools the Taster has.
