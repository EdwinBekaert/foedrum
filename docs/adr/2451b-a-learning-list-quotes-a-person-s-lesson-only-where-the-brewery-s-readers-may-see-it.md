# 2451b. A learning list quotes a person's lesson only where the Brewery's readers may see it

Date: 2027-01-02 · Status: Accepted · Amends [0908f](0908f-an-option-of-a-learning-list-quotes-the-evidence-of-its-sources.md) (an option may leave out the problem and reason of a cited lesson) and [1211e](1211e-a-review-problem-has-a-score-and-an-outcome-and-a-person-s-lasting-outcome-is-a-lesson.md) (the limit on quoting a lesson covers the list's question, not only a learning pull request)

## Context
The one question of a learning list goes to the Brewery issue's status comment, and each option quotes the evidence of the sources its proposal cites.
For a person's lesson that is the problem and the reason, which a learning pull request quotes only where its readers may see them ([ADR 1211e](1211e-a-review-problem-has-a-score-and-an-outcome-and-a-person-s-lasting-outcome-is-a-lesson.md)).
The list had no such check, so a lesson from a private repository could be posted in a public Brewery.

## Decision
- **The list's question holds a lesson to the pull request's rule, read for the Brewery.**
  The problem and reason are quoted only when everyone who reads the Brewery can read the repository the lesson is about, and each of the Brewery's repositories, and the Brewery itself, that those words name.
  A repository that cannot be read counts as private, and a Brewery that cannot be read counts as public.
- **Otherwise one line stands in their place**, `[left out: not all who read this may see what it is about]`, and the option still says whether the lesson is always to fix or to leave.
  A learning pull request now says the same words.
- **A list asked with no way to read who sees what quotes no lesson.**

## Consequences
- A person who answers the list may have to open the lesson's own pull request to read what it says.
- The check covers only what a lesson says: a proposal's own text and the handover lines of a cited attempt are quoted as before.
- The Cropper's `learnings` input still holds each lesson's problem and reason.
- An existing Brewery need do nothing.

## Alternatives considered
- **Leave the lesson's line out of the option whole.** The person could not tell that a lesson is cited, or which.
