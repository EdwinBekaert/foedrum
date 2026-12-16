# 1893. foedrum.jsonc's schedules are run by serve

Date: 2026-12-15 · Status: Accepted · Amends [1191](1191-serve-opens-a-learning-issue-every-4-weeks-and-the-rack-issue-once-its-list-is-asked.md) (the learning issue is opened by a schedule of foedrum.jsonc, not by a built-in 4-weekly timer; the rack issue keeps its rule) and [0387](0387-serve-opens-a-rack-issue-every-4-weeks.md) (the 4-weekly time is no longer the rack issue's)

## Context
Serve had one schedule, built into the engine: a learning issue every 4 weeks, the first once the oldest batch was 4 weeks old, and the rack issue after it (ADR 0387, ADR 1191).
More recipes want one: a documentation drift check, a full stocktake, dependency upgrades.
No setting let a person say "run this recipe on this repository every week".
The maintainer decided on 2026-12-15 (#1893): one configurable schedule system, which the engine runs.

## Decision
- foedrum.jsonc takes `schedules`, a list of entries `{ recipe, every, on?, at?, repository?, body? }`.
  `every` is a whole number of days from `1d` to `9999d`; `on` is `mon` to `sun`; `at` is `HH:MM` on a 24-hour clock, read in the machine's time zone; `repository` is `owner/name`; `body` is text.
- Serve's setup refuses an entry whose `recipe` is not one of the Brewery's recipes, or whose `repository` is not one of its repositories, and an entry that names the same recipe and repository as an earlier one (the repository spelled in any case), one line each.
- Serve opens the entry's issue when it is due: a Brewery issue titled `Scheduled <recipe>` (with ` in <repository>` when the entry names one), labelled `recipe:<recipe>`, whose first line is the `repository` and whose text after it is the `body` (`createSchedules`, `src/engine/schedules.ts`; `githubScheduleIssues`, `src/github/schedule-issues.ts`).
  The issues of an entry are those of its label with its title, so two entries of one recipe on different repositories keep apart, and an issue a person labelled `recipe:<recipe>` is no entry's.
  Two entries of one recipe and repository would share a title, open together and hold each other off, so the setup refuses the second; one entry has one cadence and one body for a recipe in a repository.
- An entry is due `every` days after its last issue was opened, and never opened it is due at once.
  With `on` or `at`, the days are counted on the calendar of the time zone from the day the last issue was opened, then moved forward to `on`, and the time is `at` (midnight without it), so a late read does not drift the schedule.
  A machine whose time zone ICU cannot read (it reports `Etc/Unknown`) reads `on` and `at` in UTC.
- No second issue opens while the entry's last issue is open.
  Serve keeps no date and reads the issues at its start and then at most once an hour, as for the rack issue (ADR 0387): a time missed while it was stopped opens one issue at the next start, since the next time counts from the last issue's opening, and a crash after an open opens no second, since the next read finds it.
- The built-in timer goes.
  The default foedrum.jsonc that `foedrum init` writes carries `{ "recipe": "repitch", "every": "28d" }`; the rack issue keeps its rule, to open once the newest learning issue's batch has asked its list (ADR 1191), and no longer opens the learning issue.
- `foedrum status` lists each entry with its next time, read from the Brewery's issues, or says it waits for its last issue while that is open; a read that fails shows no such line.

## Consequences
- **What an existing Brewery must do:** add the repitch entry to its foedrum.jsonc to keep the learning issue, and the rack issue after it; Foedrum has no release yet, so no fallback keeps the old timer.
  `foedrum doctor` names a Brewery that has the repitch recipe and no entry for it, as a problem that stops nothing.
  A new entry opens its first issue at serve's next start, whatever the age of the Brewery's oldest batch.
- The engine closes only the rack issue when its recipe ran (ADR 0387): an issue of another entry stays open until a person closes it, and holds its entry off until then.
- A Brewery's issue still reaches its recipe through the label alone, so a schedule's title and body never choose the recipe.
- Serve's learning issue no longer carries the prose of ADR 1191; the entry's `body` is the only text, and the repository line is the first.

## Alternatives considered
- **A cron expression.** The entries the maintainer asked for are a number of days with an optional weekday and time of day; a cron line says more than they need.
- **A date kept in the store.** The issues on GitHub are the record, as for the rack issue.
- **One issue for each missed time.** A serve stopped for a month would open thirty issues; one at the next start is what a person wants.
