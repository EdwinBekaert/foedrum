# 1599b. A step runs on the first agent of its backup chain that can serve, and goes back by itself

Date: 2027-01-01 · Status: Accepted · Amends [1597](1597-an-agent-is-named-in-models-jsonc-the-brewery-names-the-one-its-brewers-run-on-and-a-usage-limit-waits-for-the-engineer.md) (a usage limit or a refused key of an agent with a backup no longer waits for the engineer), [0091](0091-a-run-out-usage-window-blocks-on-the-environment.md) and [0129](0129-a-spend-limit-or-a-too-low-credit-balance-blocks-on-the-environment.md) (such an attempt still ends blocked, but its step goes on on the backup), [0117](0117-a-retry-resumes-the-session-of-the-attempt-before-it-in-that-attempt-s-worktree.md) (the attempt after a move resumes whatever `retryMode` says), [0688a](0688a-only-the-named-agent-s-login-reaches-a-brewer.md) (a backup's login reaches a brewer too, since the named agent names it), [1599a](1599a-a-brewer-step-may-name-its-agent-which-wins-over-the-brewery-s.md) (a step, a review session, a small fix and the sanitizer may run on a backup of their agent, and doctor and serve's start ask the backups too), [1600g](1600g-an-agent-says-whether-it-can-serve-and-what-it-cannot-do.md) (a chain asks again before each start, and an agent that cannot serve refuses serve's start only when none of a chain can) and [1671c](1671c-a-brewer-attempt-records-its-agent-and-no-login-source.md) (`step.started` also records the agent the attempt asked for, when it ran on another) and [2131](2131-an-attempt-that-cannot-reach-github-at-its-start-waits-and-tries-again-and-spends-no-attempt.md) (an attempt no agent could serve is passed over as one that could not reach GitHub is, with no wait)

## Context
An agent that hits a usage limit or has its key refused stops the batch until the engineer switches the agent or waits (ADR 1597), though `models.jsonc` may name another login that could do the work.

## Decision

### The agent names its backup
- **A block of `models.jsonc` takes an optional `backup`**, the name of another agent.
  The field is optional by design: without it there is no chain, and the agent behaves as before.
  Naming a backup is the consent for its account to get the work and, on a resumed session, the earlier messages.
- Serve's start refuses, one line each, a backup the file does not define, a chain that comes back to itself, and an agent of a step's chain without a model or effort for the step's level or effort.

### Each start picks from the chain
- Before each brewer attempt of an agent with a backup, the chain is asked in order and the first that can serve is taken, so a step goes back by itself once its agent can serve.
  An agent without a model for the work is passed over.
- The answer comes from `claude --version`, `claude auth status` and the limits and refused keys of the event log, and no ask starts a model.
  What claude answered is kept for a minute, and is asked outside any sandbox, which would hide the login.
- A limit holds until its reset: the moment claude's `rate_limit_event` gives for that window, or else claude's text, read in the time zone it names or the machine's, as the next moment that matches or one just past for up to an hour.
  A limit with no such time, or one more than 8 days off, and a refused key, hold for 15 minutes, after which a real step is the try.
- A person's `retry` of a batch tries an agent with a refused key again at once for that batch, and leaves limits as they are.
- `step.started` records the agent the attempt ran on, and `asked` when that is not the one it asked for.
- When no agent of the chain can serve, the attempt starts nothing and ends blocked on the environment, marked `unserved`, with each agent's reason and until when.

### A limit or a refused key costs no try
- An attempt that met one, whose asked agent has a backup, is marked `movedOn` and its step is scheduled again at once.
  Neither it nor an `unserved` attempt counts against the step's attempts.
- The agents of the moves right before an attempt that ended within the last 15 minutes are passed over, so a move cannot repeat on an agent whose limit the log holds for another model.
  A try that could not reach GitHub, or that lost the session on another agent, costs no try either and leaves those moves counted; any other attempt ends them, an `unserved` one too, so a person's retry asks each agent again.
- An `unserved` attempt never ran, like one that could not reach GitHub: its retry resumes and is told what it would have, and the status comment lists only the first of a run of attempts that never ran.
  The driver waits only for GitHub.
- The attempt after a move resumes the session in its worktree.
  A run that moved on before claude opened its session did no work, so the attempt after it resumes and is told what that run would have.
  A resume that finds no session, on another agent than one whose login the session may be under, costs no try, and the next attempt starts a fresh one there.

### The account switch
- claude 2.1.341 and later refuses to resume a session of another account or key without `--allow-account-switch`.
  The session may be under the login of each earlier run of it, back to the latest one claude reported: a resume that never reached claude is left out, and one that was cut off, which may have, keeps the login before it too.
  The flag is given only when one of those logins is another agent than the one the resume runs on, all of them are of the asked agent's backup chain, and claude, asked for its version before that start, reports 2.1.341 or later, since an older one rejects the flag.
  The version the earlier run reported is not read: a run that was cut off reported none.
  A change of a step's or the Brewery's agent consents to nothing and gets no flag.

### What runs beside the recipe
- A review session, a small fix and the sanitizer take the Brewery's agent or the first of its backups that can serve.
- `foedrum resume` opens an attempt that ran on a backup with that backup's models and login settings.

### Doctor and serve's start
- The agents in use include every backup behind an agent in use.
- What a person must fix, such as a missing login, is a required problem only when every agent of a chain has one.

## Consequences
- An existing Brewery need do nothing: without a `backup` nothing changes, and Foedrum's default agent names none.
- An agent's own output, a limit or a refused key, decides which login a step goes on with, within the chain the engineer wrote.
- A repository's own recipe that names an agent also spends the logins of its backups.
- The 5-hour limit is still not read (ADR 2118), so it moves nothing.
- A review session, a small fix and the sanitizer record no limit or refused key, so what they meet holds no agent back.
- A refused key with a backup is said in serve's output and in the attempt's record, and no standing entry says it waits on the engineer.

## Alternatives considered
- **A list of backups on the Brewery.** A step may name its own agent, whose fallback would then be another agent's choice.
- **Waiting for the reset.** It holds the batch while another login could do the work.
- **A fresh session on every move.** It throws the step's work away.
