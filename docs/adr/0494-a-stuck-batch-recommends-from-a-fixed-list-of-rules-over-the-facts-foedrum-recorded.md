# 0494. A Stuck batch recommends from a fixed list of rules over the facts Foedrum recorded

Date: 2026-12-02 · Status: Accepted · Amends [0467](0467-a-stuck-batch-says-what-happened-what-you-decide-and-each-option-in-foedrum-stuck-and-the-status-comment.md) (its last line, that Foedrum recommends no option yet, and the recommendation rules it left to #1283) · Amended by [1308c](1308c-a-stuck-batch-recommends-the-command-that-resolved-its-stop-most-often-before.md)

## Context
[ADR 0467](0467-a-stuck-batch-says-what-happened-what-you-decide-and-each-option-in-foedrum-stuck-and-the-status-comment.md) made every stop say that Foedrum cannot tell which option is right. Some stops are decided by a fact Foedrum already recorded, and a person re-derived it from the replay each time. On 2026-11-30 a batch failed at one step with the same refusal on three attempts in a row, so a retry could only repeat it. The maintainer decided on 2026-11-30 that Foedrum recommends only from facts it recorded, by a fixed list of rules each with its own test, and never asks a model.

## Decision
- **A stop that matches a rule names the option it recommends and why**, in the place of the line that says Foedrum cannot tell, after the stop's options, in `foedrum stuck` and the status comment: both write it through `cannotTellText` in `src/engine/stuck-text.ts`.
- **The one rule for now**: when the step an exhausted-attempts stop is at has failed for the same reason on its last two attempts of the current run, retry is not recommended, since it runs the same step on the same code. The run is the one since the batch's latest rewind or recipe choice (`runStarts`, [ADR 0369](0369-a-recipe-s-routes-count-their-rounds-per-run-an-open-pull-request-s-over-the-batch-s-life.md)), so one equal reason before a rewind and one after do not match. Both attempts must have finished failed, the reasons are compared as recorded, an attempt whose failed outcome records that a check was killed at the step's deadline (`timedOut`, [ADR 0511](0511-a-check-killed-at-the-step-s-deadline-is-tried-again-and-never-sent-back-along-onfail.md)) is not counted (its reason reads the same each time, though a retry with a new deadline can pass), and a parallel group's children each count on their own attempts.
- **A stop that matches no rule keeps** that Foedrum cannot tell which option is right, and what to read.
- **The list grows only with a rule and its test**, and a rule reads only what an event recorded: a usage limit (which holds attempts through `usage.window_closed` and is no stop), a passed deadline (which records no time to retry after) and a gone input (which nothing records) each need their fact recorded first.
- **The reason is shown as any failure reason is**: in the status comment it is left out when it looks like a secret and cut to length, and a lost attempt reads in plain words.

## Consequences
- A person sees at a repeated failure that a retry will not help, without reading the replay.
- Nothing is recorded that was not before: the rule reads the attempts the batch already holds, so no event or schema changes.
- The rule covers only the stop of exhausted attempts. Other stops keep the line that says Foedrum cannot tell.

## Alternatives considered
- **A model's recommendation.** A model call per stop, wrong in the same confident words as when right ([ADR 0467](0467-a-stuck-batch-says-what-happened-what-you-decide-and-each-option-in-foedrum-stuck-and-the-status-comment.md)).
- **Record the last two reasons in the stop.** A schema change for a fact the attempts already hold.
