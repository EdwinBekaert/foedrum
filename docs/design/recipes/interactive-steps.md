# Interactive steps

A brewer step that needs a person in the conversation says so in the recipe ([ADR 0222](../../adr/0222-a-recipe-s-brewer-step-may-be-interactive.md)):

```jsonc
{ "id": "lauter", "brewer": "maltster-survey", "interactive": true, "prompt": "Walk the plan through with me." }
```

```mermaid
flowchart LR
  S["interactive step scheduled"] -->|"foedrum brew on a terminal"| O["the agent's session opens in the foreground,<br/>session open since … (no deadline)"]
  S -->|"serve, or brew without a terminal"| W["Stuck: waiting for a session,<br/>reminder"]
  W -->|"foedrum brew --take on a terminal:<br/>the person's retry"| O
  O -->|"closed with a valid out doc"| N["the recipe goes on"]
  O -->|"closed without one, or lost"| W
  W -->|"the out doc was refused: the retry"| R["the same session resumes,<br/>told why it was refused"]
  R -->|"closed with a valid out doc"| N
```

- `interactive` is only `true`, and `prompt` is non-empty text of at most 4 KiB; each needs the other, and only a brewer step takes them.
  The load refuses an interactive step in a parallel group, or with a `lens` or `lenses`.
- The session runs with the step's brewer: its model, effort, tools, settings, system prompt file and out doc, as every attempt.
  Its brewer still never calls `AskUserQuestion` ([ADR 0006](../../adr/0006-no-mid-run-questions.md)); its out doc may say `needs_input`.
- The recipe's prompt follows the brewer file's body in the instructions, before the round texts and the out doc contract, with the inputs in their nonce tags after them.
  The runner writes the whole prompt to `prompt.md` in a folder of its own, `<attempt>.prompt/`, beside the attempt's settings file, and claude's first message is the engine's fixed line `Read <that file>: it is your task in this session.`
  The read block refuses a file outside the worktree whatever the allow rules say, so the settings add that one folder, `permissions.additionalDirectories` ([ADR 2017](../../adr/2017-an-interactive-session-reads-its-prompt-through-one-added-folder.md)); it holds nothing but the prompt, since a sandboxed command may work in it.
  The block stays on: any other file outside the worktree, the step's settings file included, is still refused.
  What the person types is never recorded; only the out doc reaches the log.
- A session opens and goes on through the agent's object (`AgentProgram`, `src/brewers/agent.ts`; [ADR 1600e](../../adr/1600e-a-session-with-the-engineer-opens-through-the-agent-object.md)), for brew and for `foedrum resume` alike.
  `openSession` takes the worktree, model, effort, rights, rules, first message, session, settings file and environment and gives the command line, settings file, system prompt file and environment.
  Brew and `foedrum resume` write that settings file through `writeAttemptSettings`: a text is written as the object gave it, and data is held to `claude`'s `AttemptSettings` first, so another program's object gives its text.
  The object is that of the plan's `kind`, or in resume of the agent the session ran on, and the program started is that object's; where it is not installed, no session opens and the reason names it ([ADR 2052a](../../adr/2052a-every-run-session-and-check-takes-the-object-of-the-agent-s-kind.md)).
  `takesSessionId` refuses an id from the log before it reaches a path or a command line, `hasSession` says whether the agent keeps a session on this machine, and `insideSession` says whether a process runs inside a session of that agent, whether that session keeps the terminal and under which id.
  `insideSession` is asked of every kind of agent Foedrum knows (`src/brewers/agents.ts`), not only the one in use.
- An agent that picks its own session ids has `sessionId`, and its new session opens with no id, which the line that opens it leaves out ([ADR 1600f](../../adr/1600f-an-agent-that-picks-its-own-session-id-gets-it-recorded-after-the-start.md)).
  While the session is open the runner asks for it every 5 seconds, with the session's folder and the time it took before the program started, and once more after it closes, until it has one.
  The first id that `takesSessionId` and the event log's [session id rule](../engine/events.md) both accept is recorded in an `attempt.session` event ([ADR 2376a](../../adr/2376a-a-session-id-in-the-event-log-is-one-path-segment.md)).
  A session whose id never came, or was not accepted, is neither closed nor failed, and its valid out doc counts.
  A retry that would have continued it (below) opens a fresh session, and the attempt line says why.
- Only `foedrum brew` on a terminal outside an agent's session that keeps it opens the session ([foedrum brew and the plugin](../humans/brew.md)), in the foreground, while brew's lines wait and Ctrl+C is the session's.
  claude's object opens it as `claude "<first message>" --session-id <the recorded id>` with resume's guards and no print-mode flag.
  Every other attempt of the batch runs headless, a `retryMode: resume` retry included.
  A retry of an interactive step opens a fresh session with the whole prompt, except after a session whose out doc was refused (below), and after one lost with its driver, which the same driver continues in its worktree when it can ([ADR 0529](../../adr/0529-an-attempt-lost-because-its-driver-stopped-counts-against-no-attempt-and-the-next-serve-starts-it-again.md)).
  The first `--take` in a repository's clone may show Claude Code's own workspace-trust question for the attempt's worktree: it asks whether the person trusts the files of that folder before claude works in it.
  Answering it is the person's choice; Foedrum never answers it, since that would mean writing Claude Code's trust record.
- A driver that opens no session (`serve`, `resume`, brew without a terminal) does not start the step's attempt: it issues `await_session`, and the batch is Stuck `waiting_for_session` with its reminder and the usual options.
  The status lines name `foedrum brew <issue> --take`, to run in a terminal.
- A session closed without a valid out doc, or an attempt lost when foedrum died, makes the batch wait for a session again, never a headless retry; with no attempt left the batch is Stuck `attempts_exhausted`.
  An attempt a Stuck abandoned before it started counts against no retry, for every step.
- A person leaves `claude` by pressing Ctrl+D twice, which the lines that open a session or a new window (naming the program from the agent's object), the lauter prompts, the default recipes' `panel` and `walk-through` prompts and the plugin's skills say ([ADR 2296](../../adr/2296-a-session-that-continues-a-lost-one-has-the-lost-out-doc-moved-aside.md)).
- A stop of `foedrum brew` (a closed terminal or a kill; Ctrl+C is `claude`'s while its session is open) does not end an open lauter session, that of the step the recipe marks `chosenBy: "lauter"`: brew waits up to 2 minutes for it, records its end and starts nothing after it ([ADR 2256a](../../adr/2256a-a-stopped-brew-records-its-lauter-session-s-end-before-it-closes.md)).
  A valid out doc then counts whatever `claude`'s exit code; without one the session ends as one brew did not stop.
  Brew writes nothing to GitHub for the end it recorded so: the next brew or serve that drives the batch does.
  Any other interactive step's session is not waited for.
  On Windows a closed console window gives less than the 2 minutes: Node raises `SIGHUP`, and Windows ends it about 10 seconds later, listener or not.
  Lost with the driver are the ends of those other sessions, of a lauter session still open after the 2 minutes, of one whose end brew has not recorded when Windows ends it so, and of every session when foedrum is killed with no signal it can handle.
- When brew opens an interactive step again after its attempt was lost with its driver, a line names the out doc left in that attempt's folder, if there is one; naming it records nothing.
  Before a session that continues the lost one in its worktree opens, that out doc is renamed to `<out doc>.lost-before-<attempt>` beside it, and the line names it there, so the session ends on what it writes itself ([ADR 2296](../../adr/2296-a-session-that-continues-a-lost-one-has-the-lost-out-doc-moved-aside.md)).
  The renamed file is untracked, so the cleanup keeps that worktree unless the repository ignores the file.
- When the session exited and its out doc was missing or invalid, the retry continues that session in its worktree, whatever the brewer's `retryMode`, so what the person settled in it is kept ([ADR 1977](../../adr/1977-the-retry-of-an-interactive-session-whose-out-doc-was-refused-continues-that-session.md)).
  The attempt's reason (`the out doc <file> is missing`, `is invalid: <reason>`) says it, and only the attempt right before the retry counts.
  The session opens with `claude --resume <the recorded id> "<first message>"`, the first message a line that says the out doc was refused and points at the prompt file, which holds the words for a refused out doc and the exact reason.
  It is told to fix the out doc and change nothing else unless the person says so.
  When its session or worktree cannot be got back, or the attempt ended any other way but lost with its driver (above), the retry opens a fresh session as above, and the attempt line says why when it could not resume.
- The end of an attempt records the house-yeast rules its plan gave the session, as `houseYeast`, and the highest comment id per issue its prompt told it, as `commentsHeard`, as a headless run's end does ([ADR 2242b](../../adr/2242b-an-interactive-session-s-end-records-the-rules-and-comments-it-was-given.md)).
  So the retry that continues the session hears only newer comments.
  It records no `read` ([ADR 1192a](../../adr/1192a-a-brewer-attempt-records-digests-of-the-brewer-file-inputs-and-rules-it-read.md)).
- The step's deadline, its own or its brewer's, holds until its session opens ([ADR 0222](../../adr/0222-a-recipe-s-brewer-step-may-be-interactive.md)).
  An open session has no deadline and no stall limit: the supervisor does not expire a started attempt of an interactive step, and its lease, renewed while foedrum runs, ends it when foedrum dies.
  `step.started` records `interactiveSince`, and the status comment says `session open since <time>` on the step's line, the time to the minute in UTC ([ADR 0386](../../adr/0386-findings-times-and-step-lines-read-in-plain-words.md)).
  A `stop` or `cancel` still ends the wait; what the session writes after that is not read.
  A pause's stop time does not close an open session, and a valid out doc it then ends with counts whatever `claude`'s exit code ([ADR 2256a](../../adr/2256a-a-stopped-brew-records-its-lauter-session-s-end-before-it-closes.md)).
  A stop that comes before the session opens, while its attempt is planned or set up, ends the attempt `cancelled` and opens no session; so it does for a session `foedrum resume` opens ([ADR 0251](../../adr/0251-foedrum-resume-s-runner-keeps-an-overrun-s-out-doc-and-opens-no-session-after-a-stop.md)).
  A stopped `foedrum brew` leaves that end of a lauter run unrecorded ([ADR 2256a](../../adr/2256a-a-stopped-brew-records-its-lauter-session-s-end-before-it-closes.md)).
- `foedrum resume` of an open interactive attempt is refused at once and takes nothing over: the session cannot be stopped from outside, and it must close with its out doc before the batch goes on ([ADR 0231](../../adr/0231-foedrum-resume-refuses-an-interactive-step-whose-session-is-open.md)).
  Its line names the driver whose session it is, by the attempt's lease (the batch's may be another driver's after a takeover), since when the session is open and until when the lease runs, asks to close it there so it reports, and names `foedrum brew <issue> --take` to open it again; with no live lease of the attempt, it says no driver holds the session, and the batch waits for a session again once that lease lapses.
- A step with `"chosenBy": "lauter"` runs only when a person chooses it: no step continues to it, and `foedrum lauter <issue>` on a batch Stuck as `plan_review` schedules a fresh attempt of it, taking the batch over as `brew --take` does, so its session opens as this page says ([ADR 0286](../../adr/0286-foedrum-lauter-corrects-a-plan-at-gate-1-in-an-interactive-session.md), [ADR 0329](../../adr/0329-one-number-per-piece-of-work.md)).
  Only an interactive step is chosen, and a recipe has one step per option.
  After it the recipe is done, so the batch waits for a review of its plan; the plan comment says the plan was changed in a session, by whom and when it opened.
  The status comment lists the step only once it has an attempt.

**Code, sessions with the engineer:** `SessionOpening`, `AgentSession`, `SessionMachine` and `InsideSession` in `src/brewers/agent.ts`; `claude`'s in `src/brewers/claude/sessions.ts`; the kinds Foedrum knows in `src/brewers/agents.ts`; `interactiveBrewerRunnerWith` in `src/brewers/interactive-runner.ts` and `runResume` in `src/cli/resume.ts`

## Waking a session with a message

An agent's object may have `tell(sessionId, text)`, which wakes that session with the text in the agent's own way ([ADR 1600i](../../adr/1600i-an-agent-object-can-wake-a-session-with-a-message.md)).
It answers delivered with what that means, or not delivered with the reason.
Doctor says of an agent without it that it cannot be woken by a message: its sessions read one only at their next turn.
`tell` neither stores nor routes a message, and nothing calls it yet: when #2229 comes, it will do both.

For `claude`, it writes to the session's own inbox socket:

- The session is the one whose record, `sessions/<pid>.json` in claude's config folder (`CLAUDE_CONFIG_DIR`, else `~/.claude`), has that `sessionId`.
  An id that is no session id is refused before a record is read, and it is only compared, never put in a path.
  An empty or invalid record is passed over.
  Where a dead process left a record of the same session beside the live one, each is tried until one takes the message.
- The record's `messagingSocketPath` is the address: on Windows only a local pipe `\\.\pipe\LOCAL\cc-msg-<32 hex>`, elsewhere only an absolute path of a socket that is the person's own and no link.
- The key is `peerToken` of `sessions/<pid>.<hex>.key`, whose start mark (`procStartFt` on Windows, `procStart` elsewhere) must equal the record's `procStart`, else the process id may have been reused.
  Windows needs a key; elsewhere it is sent when the session has a key file, and a key file that does not fit delivers nothing.
  The key is in no log, event or reason.
- It writes the auth line, where there is a key, and then the user message, one JSON line each, and closes.
  A message line over 1,048,576 characters is refused.
- A session that is gone, or whose connection fails or closes before the message is written, is not delivered to, and `tell` does not throw.
  It waits at most 10 seconds on each connection.

The object marks the text itself, whoever calls it: one line that says it is data from another session and not the engineer's words or consent, then the text between tags with a fresh nonce.
A text that holds the nonce, or a `cross-session-message` tag, is refused.
Claude Code puts its own frame around the message, whose paragraph asks the session to act on it.
The mark does not stop `claude` from doing what the text asks: what the session may do is held by its own permissions and sandbox.

**Delivered means that the inbox took the whole message**, not that `claude` read it: `claude` can hold or refuse it, and tells only a sender with an inbox of its own.

A session on Windows and one in WSL 2 on the same machine cannot reach each other: each keeps its records in its own home folder, and one listens on a named pipe, the other on a Unix socket.

**Code, waking a session:** `TellMachine` and `TellAnswer` in `src/brewers/agent.ts`; `claude`'s in `src/brewers/claude/tell.ts`

## A pilot's panel

The `panel` step of [`pilot-batch`](defaults.md) is an interactive step of the `panelist` brewer, the one kind of step whose answer in a session sends the batch back ([ADR 1982](../../adr/1982-a-pilot-s-panel-decides-with-a-person-what-follows-each-finding.md)).

```jsonc
{ "id": "panel", "brewer": "panelist", "interactive": true, "prompt": "…", "onSendBack": { "goto": "trial", "maxRounds": 2 } }
```

- The load asks a step whose brewer answers with the out doc schema [`pilotPanel`](out-doc.md) for `interactive`, `prompt` and `onSendBack`, and no `onBlocked`, and refuses `onSendBack` on any other step.
- Its one answer is filed first: each scaled-up point becomes a held Brewery sub-order, as [work breakdown](../intake/work-breakdown.md) says of a held one.
  Then the batch goes back to `goto` when the answer sends points back, else on to the next step.
- The attempt `goto` gets reads, as its `route` input, the points to go on with or redo and the panel's out doc.
  The panel after it is a new session.
- Rounds count per pass, as [recipes](recipes.md) says; past `maxRounds` the batch is Stuck, with the orders of that answer filed all the same.
- Where no session opens, the batch waits at `panel` as at any interactive step.
