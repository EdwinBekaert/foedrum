# 1954. The serve log keeps the reason of a failed intake read where a live line is drawn

Date: 2026-12-18 · Status: Accepted · Amends [0434](0434-foedrum-serve-prints-a-lasting-line-for-what-a-person-must-know.md) (where the raw error follows a failed read), [1666](1666-foedrum-serve-appends-its-lasting-lines-to-a-daily-log-file.md) (a log line is the line as printed) and [0359](0359-the-intake-takes-an-issue-only-when-someone-in-users-added-its-labels.md) (the who-labelled failure line)

## Context
On 18 December the aiBox lost its network for about 12 minutes.
Every intake read said `the intake failed reading …; the next pass tries again` with no reason, because on a terminal the line leaves the raw error out (ADR 0434), and the log wrote the line as printed (ADR 1666).
The cause had to be found from the kernel's link counters and the sshd log.

## Decision
- A failed intake read keeps its reason in the serve log on every run: the log line is `the intake failed <what>: <error>; the next pass tries again`, the form a run with no live line prints.
- The screen is unchanged: where a live line is drawn, the printed line stays short.
- `out` takes an optional second text, the one the log keeps when it differs from the printed line; without it the log keeps the printed line, as ADR 1666 says.
  Both texts have control characters escaped, as every printed line has.

## Consequences
- The log of a serve on a terminal and the log of one with no terminal say the same for a failed read.
- A longer reason, such as a rate-limit hold or gh's first stderr line, reaches the log and not the screen.
- Every line the intake reports as failed gets this form, not only the listing read: the claim, who-labelled, blocker and pass-deadline lines too.
