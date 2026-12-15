# 1879. The Lab tech proves a change with screenshots and a video on a proof branch

Date: 2026-12-15 · Status: Accepted

## Context
A pull request's brief says what the code does, read from the code and the tests. Nothing shows the change working as its description claims. The Lab tech is named in the defaults page (verifies a fix in a real environment) and in the testing page (a browser tool exercises a UI change and attaches screenshots), but it has no brewer file and no recipe step. The review of another person's pull request (#1208) is the first user, and other recipes follow.

The Brewery repository already keeps Foedrum's own data on branches beside `main`: `foedrum/state` for the events and `foedrum-test-map`. agent-browser (0.39.2) takes screenshots and records video in a clean headless Chromium with no logins.

## Decision
- **A brewer, `defaults/brewers/lab-tech.md`**, on the level `standard` and the effort `larger`, with the out doc schema `labTech`. It reads the change's description, which is the order (a pull request's body or the order's own text), writes a short walk-through of what it claims, runs it with agent-browser on the base and on the head, and reports each claim as `seen` or `not-seen`, with the `before` screenshot (the base) and the `after` screenshot (the head), and one video of the walk-through on the head. A claim it did not see is listed as not seen; none is left out.
- **A clean browser only.** The brewer uses agent-browser's own headless browser, with no profile and no logins, never a person's browser, since the code under test may be a stranger's. Its deny rules refuse a profile, a saved state, a debugging port and a connection to a running browser.
- **No screen, no browser.** A change with nothing to see in a browser (a command-line tool, a library) gets its proof as the walk-through's commands and their output, recorded as text, in an out doc whose `mode` is `text`. Such a report has no video.
- **Where the proof lives:** the files are committed to the Brewery repository on the branch `foedrum/proof`, one folder per batch (`<batch>/<step>/<file>`), never on `main`. The engine writes them after the Lab tech's step succeeded, before the step ends: a file that is outside its folder, over 10 MiB, a link out of the folder, or a text that looks like a secret refuses the write and fails the attempt, retryably. A step's folder is replaced whole at its next write. Screenshots and video are not read as text; a text file is read for secrets before it is committed. The branch is pushed alone, never with force.
- **Links.** The merge brief gets a section that lists each claim as seen or not seen, with its screenshots and the video, every text of the brewer filtered as any model text is, and one line that only people with access to the Brewery see the files: a reader of a public pull request without access sees the links, not the files. The status comment's line of the step links the step's folder and counts the claims and those not seen.
- **Size.** A video stops at 60 seconds: the out doc's schema refuses a longer one. Rack deletes a batch's proof folder with its archive folder: it deletes the proof first, so a crash leaves both for the next run, and it keeps the archive when the proof branch cannot be reached.
- **A missing tool.** agent-browser is a tool the engineer installs, like the `claude` CLI, not an npm dependency. `foedrum doctor` names it as an optional problem with its install; a Lab tech's attempt on a machine without it ends at once, failed for good, with one line that names the install, and starts no brewer. The tool is asked for again at every start, so installing it lets the next attempt run.
- **No recipe names the Lab tech yet.** The first user, the review of another person's pull request, is a recipe that ships later.

## Consequences
- The proof branch is a second branch of Foedrum's own data in the Brewery repository, written by the engine alone, one writer at a time in a process. Two drivers of one Brewery at once are not kept apart by a lock.
- Only people with access to the Brewery see the files; a public pull request's brief links them and says so.
- The walk-through's real length is the brewer's word: the schema bounds the seconds the out doc states, and the prompt asks the brewer to stop the recording at 60 seconds.
- A proof push that fails (no network) fails the Lab tech's attempt and the attempt is retried within its attempts; the files are rewritten whole.
- **An existing Brewery:** nothing by hand. The branch is made at the first proof, from the remote's when it has one; install agent-browser (`foedrum doctor` says how) on the machine that runs a Lab tech's step.
