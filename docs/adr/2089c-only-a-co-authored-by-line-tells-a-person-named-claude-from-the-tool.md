# 2089c. Only a Co-Authored-By line tells a person named Claude from the tool

Date: 2026-12-22 · Status: Accepted · Amends [2089](2089-a-commit-that-credits-claude-fails-the-attempt-and-the-readings-its-reviews-found-loose-are-tightened.md) (which commit message lines credit Claude: "a person named Claude is none" holds for one of its three forms)

## Context

ADR 2089 says that the scan reads a line that names Claude and that a person named Claude is none.
The forms `scanAttribution` reads (`src/formats/commit-scan.ts`) tell the two apart in one of them only.

## Decision

Each form is read at the start of a line, in any case:

- **A `Co-Authored-By` trailer** counts when it names `Claude Code`, `Claude Opus`, `Claude Sonnet`, `Claude Haiku` or `Claude Fable`, or holds the address `noreply@anthropic.com`.
- **An `Assisted-by` trailer** counts when it holds the word `Claude`.
- **A line that starts `Generated with`**, after `🤖 ` or not, counts when it holds the word `Claude`.

## Consequences

- A person named Claude passes as a co-author.
  One named in an `Assisted-by` or `Generated with` line is counted as the tool: the attempt fails, and its retry is told to leave the line out.
- A `Co-Authored-By` trailer that names Claude in another way, without that address, passes.
- An existing Brewery need change nothing: no configuration or stored event changes its form.
