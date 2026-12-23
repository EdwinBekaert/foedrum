# 0497. Public text names the GitHub login of who answered, never the terminal's user name

Date: 2026-12-02 · Status: Accepted · Amends [0469](0469-a-person-answers-the-open-findings-of-a-findings-stop-with-fix-and-ignore-by-their-numbers.md) (who the pull request description and the merge brief name for an ignored finding), [0261](0261-the-status-path-says-why-a-failed-attempt-failed-and-what-answered-a-question.md) (who the status comment names for an answer to a question) · Amended by [0509](0509-every-line-that-names-who-did-something-names-the-github-login-never-the-terminal-user-name.md) and [2107b](2107b-the-decisions-section-names-who-typed-each-entry-as-the-event-recorded-it.md)

## Context
An answer records who gave it as `by`, which the terminal takes from the computer's user name. [ADR 0469](0469-a-person-answers-the-open-findings-of-a-findings-stop-with-fix-and-ignore-by-their-numbers.md) has the pull request description and the merge brief write each ignored finding as `ignored by <by>`, and the status comment writes the same `by` after an answer to a question (`answered by <by>`, `(by <by> via <surface>)`). On 2026-11-30 a pull request said `ignored by` with the maintainer's first name in its description and its merge brief, and both were edited by hand. Public text never names the maintainer, and a computer's user name is often a name.

## Decision
- **The pull request description, the merge brief and the status comment name who answered by the GitHub login gh uses**, the one `serve` reads from `GET /user` when it starts ([ADR 0073](0073-github-only-through-gh-s-own-login.md)). When Foedrum does not know it, they say `a person`. They never write the `by` an answer recorded.
- **The `by` stays as recorded.** The fold, the events and the Cellarman's and the Tasters' route inputs keep it: they stay in the Brewery, and a Taster reads `ignored by <by>` as before.
- **The login is passed in**, as an option of the three effects that write the text, not recorded on the event: the answer is given at a terminal, where Foedrum has no GitHub login to record, and serve's login is the host's, which is the person who answers where one person runs one Brewery.

## Consequences
- The login is serve's, not the answerer's: where someone answers from another computer than the one serve runs on, the text names serve's login. The text names a login, never a wrong person's computer name.
- A recorded `by` that is a login is no longer shown either: public text never reads it.
- The status comment's `Recipe ..., chosen by <by> (terminal)` line is unchanged: it names who chose a recipe, which this record does not cover.

## Alternatives considered
- **Record the login on the answer.** The terminal has no GitHub login, and a command that reads gh would fail where gh does not answer.
- **Keep the terminal name and edit by hand.** It is what happened on 2026-11-30.
