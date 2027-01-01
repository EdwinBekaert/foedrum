# 2052a. Every run, session and check takes the object of the agent's kind

Date: 2027-01-01 · Status: Accepted · Amends [0069](0069-check-steps-run-the-repositorys-commands-in-an-attempt-of-their-own.md) (a check's environment is without the login variables of every kind, not claude's alone), [1599b](1599b-a-step-runs-on-the-first-agent-of-its-backup-chain-that-can-serve.md) (a chain asks each agent's own program for its version and with its login check, and passes over a program older than its object needs), [1600a](1600a-each-agent-is-one-object-and-claude-is-the-first.md) (the program and the settings file follow the kind, and a check's environment holds no kind's login), [1600e](1600e-a-session-with-the-engineer-opens-through-the-agent-object.md) (`foedrum resume` picks the object by the kind the session ran on, and a session's settings may be text), [1600g](1600g-an-agent-says-whether-it-can-serve-and-what-it-cannot-do.md) (each object names its version needed and its login check) and [2349](2349-foedrum-barkeeper-opens-no-session-on-a-claude-older-than-2-1-295.md) (doctor names an older claude too)

## Context
[ADR 1600a](1600a-each-agent-is-one-object-and-claude-is-the-first.md) made each agent program one object, and `claude` is still the only kind models.jsonc takes. The headless and interactive runners already picked an object by the plan's kind, but much around them stayed claude's: the binary they started, the settings writer, `foedrum resume`, the session id of the sanitizer and of a small fix, and the version and login commands doctor and the backup chain ran. A second kind would have been built by one object and started as `claude`.

## Decision
What runs, opens or checks an agent asks the object of that agent's kind.

- **The program.** An object's `name` is the kind and the command on PATH. A plan of another object than the one in use starts the file found under that name, and where none is found the attempt or `foedrum resume` says the program is not installed and starts nothing.
- **Settings.** A run's settings are text, written as it is, or data, written as JSON. The writer of sessions holds data to claude's `AttemptSettings`, so another program's object gives its text.
- **Session ids.** A new session of an agent that picks its own ids starts without one, by the kind of the agent the attempt starts on, in serve, brew, resume, a small fix and the sanitizer.
- **Version and login.** An object may name the oldest version it runs on (`neededVersion`) and the arguments of its login check (`loginCheckArgs`). Doctor, serve's setup and the backup chain ask each agent's own program. A program older than its object needs cannot serve; claude's object names 2.1.295, which the Barkeeper reads from it too.
- **Resume.** The session is opened with the object of the agent recorded on it, and stays on that agent's models where its step has since moved to another kind.
- **Review.** A review session's command line is claude's, so only an object that says `reviews` runs one. With another kind in use the review fails with that reason before anything is fetched or started.
- **Checks' environment.** A check and a setup get the login variables of no agent Foedrum knows, in use or not.

claude's fixed rules keep naming its own tools: its permissions are asked for the brewer's rights alone, and only another agent's object is asked to name the writing tools.

## Consequences
- A new kind brings its object, and needs no change in the runners, resume or the checks of doctor. models.jsonc takes no second kind yet.
- claude's command lines and settings files are as before.
- `foedrum doctor` and a backup chain now act on a claude older than 2.1.295: it is a required problem, or an optional one where a backup can serve, so `foedrum serve` does not start where no agent of a chain can.
- **Migration:** an engineer whose claude is older than 2.1.295 updates Claude Code.
- Still claude's: the reason brew opens no session keyed `claude-code`, resume's line that a Claude Code session cannot hand over its terminal, doctor's lines about `ANTHROPIC_*` variables and a login in `env`, the brewers' forced variables, and the account switch's version.

## Alternatives considered
- **Check the needed version in `canServe`**: each object would have to repeat the comparison.
- **A review on any kind**: its command line and the reading of its stream are claude's, so another program would be started with arguments it does not know.
