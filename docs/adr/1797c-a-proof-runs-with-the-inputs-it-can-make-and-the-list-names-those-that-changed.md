# 1797c. A proof runs with the inputs it can make, and the list names those that changed

Date: 2026-12-13 · Status: Accepted · Amends [1192c](1192c-a-past-attempt-s-inputs-are-rebuilt-from-the-state-branch-and-its-comment-mark.md) (what a rebuild refuses), [1192f](1192f-a-proof-whose-source-issue-changed-asks-the-engineer-to-continue-or-skip.md) (which comments the hold checks), [1192g](1192g-a-proposed-rule-reaches-a-proof-attempt-s-prompt-before-a-person-accepts-it.md) (a source whose brewer got a retry's or a route's notes no longer fails the plan), [1192h](1192h-the-learning-list-marks-each-rule-by-its-proof-run.md) (what a resumed source's reads are compared with), [1784](1784-a-rebuilt-out-doc-input-refuses-the-state-branch-s-left-out-line.md) (the left-out line leaves the input out), [1797a](1797a-rebuild-makes-the-inputs-a-past-attempt-read-from-the-state-cut-at-its-start.md) and [1797b](1797b-a-rebuild-makes-the-change-and-earlier-findings-from-git-and-the-batch-then.md) (a resumed original is no longer refused)

## Context
A rebuild of a past attempt's inputs refused whenever one input could not be made as it was: a state copy that is gone or only the left-out line, an input only the engine adds to a list (`retry`, `route`), and a source that resumed a session.
A prove attempt that rebuilds its source's inputs then never ran, and the learning list could not show what a proof read that its source did not.

## Decision
- **A rebuild makes what it can still read, as before, and leaves out what nothing holds.**
  An out-doc or plan input whose state copy is gone, or is the left-out line, is no input of the rebuilt list: no text and no placeholder reaches the prompt, and no later copy is read in its place.
  The notes of a retry or a route, and an input only the engine adds, are not made again, and the original's record of reading them is no reason to refuse.
- **A rebuild refuses only what it cannot read:** a source the store does not hold, an input over the limit, a path segment that is unsafe, a git read that fails, and a brewer that reads the Brewery's rules with no proof tree.
- **A resumed source is rebuilt from the first attempt of its session,** the one that made the worktree, or for a Brewery order the checkouts, it ran in: its inputs as that attempt read them and the order's comments up to the highest id any attempt of the session up to the source heard.
  What an attempt after the source was told or given is no part of it.
  That first attempt may have been stopped at its deadline or a stall: it recorded no read and no comment mark, so the proof runs with its inputs as they stood at its start, with each comment made by then, and the list compares no input, as there is no read of the session's first inputs to compare with.
- **Every rebuild makes the answers a person gave before the source,** a source that began its own session included, as the source's own plan did; the notes of a retry or a route are not made again.
- **The hold of ADR 1192f** checks the comments the proof reads: those of that same mark, and those made by the start of a stopped first attempt, so a comment only the session's first attempt heard holds the proof.
- **The list names each changed input.**
  The option of a rule compares the proof's read with its source's, and for a resumed source with the reads of the session's attempts up to it together, each counted once, and ends in `<name> changed since` for each input whose digest differs, an input the proof could not make included.
  The inputs of one attempt alone (`retry`, `route`, `answers`) are no change.

## Consequences
- A proof of an attempt whose copy was left out runs without that input and says so in its option, so a person reads `mistake gone` beside the input that was not there.
- The inputs and answers of a resumed session reach a brewer that can run a command, tagged as a fresh attempt's, and the hold checks every comment the proof reads.
- A source that has no state to read at all is still the only reason a proof cannot be planned; one whose start commit is gone ends unrun, as before.

## Alternatives considered
- **Keep refusing a resumed source:** it has a start commit, and the first attempt of its session holds the inputs to make again.
- **Cut a resumed proof's comments at the first attempt's mark:** the comments the resumed attempts heard were part of what the source read, and leaving them out makes the proof differ from its source.
