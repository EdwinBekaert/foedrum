# 0509. Every line that names who did something names the GitHub login, never the terminal's user name

Date: 2026-12-02 · Status: Accepted · Amends [0497](0497-public-text-names-the-github-login-of-who-answered-never-the-terminal-user-name.md) (its "never writes the `by` an answer recorded" now holds for every line of the status comment, the plan comment and the Brewery issue's comments that names a person), [0420](0420-foedrum-answer-allow-lets-a-refused-push-of-one-exact-commit-go-with-who-and-why.md) (who the allowed-push line names), [0281](0281-foedrum-approve-signs-off-a-plan-by-its-hash-and-puts-the-batch-on-tap.md) (who the plan comment's Gate and the on-tap line name as having approved) · Amended by [2107b](2107b-the-decisions-section-names-who-typed-each-entry-as-the-event-recorded-it.md)

## Context
[ADR 0497](0497-public-text-names-the-github-login-of-who-answered-never-the-terminal-user-name.md) has the status comment name who answered by the GitHub login, and says it never writes the `by` an answer recorded. Other lines still wrote the `by` a terminal command records, the computer's user name: the allowed-push line, the plan-approved and cancelled lines, the pause and stop lines, the plan comment's `Approved by` and `Changed in a session by`, and the Brewery issue's cancel comment. A team's Brewery shows one member's computer user name to the others, and 0497's "never" was false.

## Decision
- **Every line of the status comment, the plan comment and the Brewery issue's comments that names who did something names the GitHub login gh uses**, as `answerer(login)` does: the pause, the stop (its first line and its `What happened` line), the cancel (the `Done` line and the Brewery issue's comment), the approved plan (the on-tap line and the plan comment's Gate), the plan changed in a session, and the allowed push. With no login known they say `a person`. On the status comment and the plan comment the login is written as plain text, as any text on them is; the Brewery issue's cancel comment writes it as gh gave it, since a GitHub login holds only letters, digits and hyphens.
- **The login is passed in**, as 0497 does: `renderStatus` takes it, `planEffects` has a `login` option, and the Brewery issue's cancel comment reads the claimant's login.
- **What keeps the recorded `by`, on purpose**:
  - the events and the fold, as 0497 says;
  - the terminal's own surfaces (`foedrum status`, `foedrum brew`), which name who did something on the person's own computer;
  - the status comment's `Recipe ..., chosen by <by> (terminal)` line, which 0497 keeps because it names who chose a recipe;
  - a review's `by` in a `changes asked for` line, which is already the login GitHub gave, not a recorded user name;
  - `ignored by <by>` at a findings stop in a Taster's route input ([0469](0469-a-person-answers-the-open-findings-of-a-findings-stop-with-fix-and-ignore-by-their-numbers.md)), which stays in the Brewery.

## Consequences
- As in 0497, the login is serve's, not the person's: where someone acts from another computer than the one serve runs on, the text names serve's login.
- The `from where` (`terminal`, `plugin`) stays on every line.
- An existing Brewery has nothing to change by hand. On upgrade, each plan comment that shows an approval or a session's change has new text, so its digest differs and the driver edits it once more; the status comment of a batch that has not ended is written again with the login. The status comment of a batch whose end it already shows (a cancelled batch, for one) is never written again ([0345](0345-a-pull-request-past-a-skip-says-so-and-an-ended-batch-s-status-comment-is-left-alone.md)), so it keeps the user name it showed. Nothing else is rewritten.

## Alternatives considered
- **Record the login on each command.** The terminal has no GitHub login, as 0497 found.
- **Leave the lines that are not public.** The Brewery's comments are private, but a team's Brewery shows them to others.
