# One command layer

Every action (`brew`, `mash`, `status`, `show`, `stuck`, `answer`, `approve`, `lauter`, `retry`, `skip`, `rewind`, `cancel`, `merged`, `drop`, `order`, `pr`, `rank`, `takeover`, `pause`, `continue`, `wind-down`, `stop`, `concurrency`, `recipe`, `resume`, `doctor`, `notify`, `brewers`, `lenses`, `handover`, `decisions`, `picks`, `replay`, `grant`, `revoke`, `init`, `group`, `file`, `label`, `close`, `send-back`, `point`, `fix`, `ready`, `review`, `checkout`, `merge-after`, `barkeeper`, `discuss`, `note`, `todo`, `helper`, `not-now`, `talk`, `ticket`, `milestone`) is one typed command with one schema and one handler in the command registry (`src/cli/commands.ts`).
`bottle`, `refine` and `remember` are not built yet; ADR 0019's `session` step is gone, and triage and review discussions are to come as interactive steps ([ADR 0222](../../adr/0222-a-recipe-s-brewer-step-may-be-interactive.md)).
Every command but `serve` takes `--via <plugin|terminal>`, the surface its events record, and `--as <name>` (one word of letters, digits, `-`, `_` and `.`, at most 40 characters, else refused with one line and exit code 2), the name of who typed it for the user, which records `by` as `<user> as <name>`, such as `ada as foedrum-consultant`; `brew`, `mash`, `lauter` and `takeover` keep their own `--as`, the driver's, and record `by` as the user alone ([ADR 1873](../../adr/1873-as-names-who-typed-a-command-for-the-user-and-by-records-it.md)), and so does [`ready`](#the-verdict-and-the-review), whose own `--as` is the name its verdict is posted under; [the Barkeeper](#the-barkeeper) passes neither option.
A word that starts with a dash and holds a space or a line break is read as text, not as options, so a note or an issue's body may begin as a list does; one of the form `--<name>=<value>` is still an option.
A command's reply, serve's lines and the lines of `foedrum status` for a stop, an approved plan, a cancelled batch and a closed report end with ` by <name>` for a command typed with `--as <name>`, and name nobody without it, but for a command of the Barkeeper, whose lines [say so](#foedrum-once); a pause still names who paused, a stopped batch's `stopped by <who>` names the user when there was no `--as` ([pause](pause.md)), and the events keep `by` and `via` ([ADR 1947](../../adr/1947-command-replies-and-status-name-only-the-agent-and-the-text-foedrum-outputs-names-no-adr.md)).
A command that changes state is recorded by its events, which carry who issued it and from where, those of [`fix`](#a-small-fix) on its entries in its batch's ledger, those of `group`, `file`, `label` and `close` on their one entry in the ledger ([ADR 2330](../../adr/2330-a-person-s-command-on-an-issue-records-who-gave-it-and-from-where-and-serve-says-it.md)), as are those of [`not-now`](#not-now), of a [discussion](#a-discussions-commands)'s `talk comment`, `rewrite` and `done`, and of [`ticket rewrite`, `size`, `milestone` and `milestone close`](#tickets-and-milestones); `ticket read` and `ticket list` append nothing, and `ticket read` writes only what was read, to a file of the Brewery's checkout; read-only commands (`doctor`, `notify`, `status`, `show`, `stuck`, `brewers`, `lenses`, `handover`, `decisions`, `picks`, `replay`, `checkout`, `barkeeper` and `discuss`) append nothing, and neither does [`note`](#the-barkeepers-notes) without a text, [`todo`](#hand-steps) without an action, `not-now` without an issue or `talk read`; [`helper`](#helpers) appends only `helper.ran`, on no batch; `resume` changes state, since on a running batch it takes the batch over and records the attempt that continues its session, as a driver (ADR 0127), and on a finished attempt it appends nothing and holds only that attempt's lease while its session runs (ADR 0126); `rank` with no place only prints the order's place in the intake's queue and appends nothing ([ranking](../intake/ranking.md)), and `review --show` only prints what was recorded ([ADR 0030](../../adr/0030-only-commands-that-change-state-are-recorded.md)).
**One number per piece of work** ([ADR 0329](../../adr/0329-one-number-per-piece-of-work.md)): every command on a batch or an order takes the Brewery issue's number (`<n>` or `#<n>`), read from the fold by one resolver (`namedWork`, `src/engine/claim-orders.ts`), and a number means its issue's latest batch.
A target issue's `<alias>#<n>` works until its Brewery issue is open, and is then refused with the number, unless a person deleted that issue.
No command takes a batch id: it is refused with the number to use, `foedrum-1163 is Brewery issue #32; foedrum recipe 32`, or with `<alias>#<n>` while the Brewery issue is not open, by one resolver beside `namedWork` (`namedBatchId`), and no line Foedrum prints offers one, so an older batch of an issue is named by no command ([ADR 0450](../../adr/0450-no-command-takes-a-batch-id-and-no-line-offers-one.md)).
The registry says which is which; the terminal has `retry`, `skip`, `answer <issue> <answers>... [--note <text>]` (one per question, in the order `stuck` numbers them; the answered brewer goes on in the session that asked, in its worktree with its commits, and a person who wants it to start over instead rewinds the batch to the same step with `rewind` and a note, [ADR 0486](../../adr/0486-an-answer-resumes-the-session-that-asked-for-every-brewer.md); to a findings stop that lists every open finding, `fix 1,3 ignore 2` instead: each open finding by its number in exactly one list, either list left out when empty, a number missing, given twice or not open refused with the line to type, a `fix` on a finding under `.claude/` refused with "no brewer can change a file under .claude/: ignore it" and the line to type ([ADR 1756](../../adr/1756-a-taster-s-report-gives-no-numbers-a-fix-under-claude-is-refused-and-next-gives-the-forms-its-options-give.md)), and a `--note` for the fix round, given as a rewind's note is, and after that round to every later attempt of the batch in its `decisions` input, as every answer's note is ([ADR 1832](../../adr/1832-a-person-s-answer-and-rewind-notes-travel-with-the-batch-as-decisions.md)); `fix` sends the batch back along the step's findings route whatever rounds it used, with only those findings as its route input, and `ignore` records each finding as ignored by that person, with the terminal's user name as `by`, which stays in the Brewery: the pull request description, the merge brief and the status comment name who answered by the GitHub login `serve` runs gh as, else `a person`, never that user name, [ADR 0469](../../adr/0469-a-person-answers-the-open-findings-of-a-findings-stop-with-fix-and-ignore-by-their-numbers.md), [ADR 0497](../../adr/0497-public-text-names-the-github-login-of-who-answered-never-the-terminal-user-name.md)), `approve <issue> [--blocked-by <issue>]...` (the sign-off of the plan a batch Stuck for its review waits with, which puts it on tap, [ADR 0281](../../adr/0281-foedrum-approve-signs-off-a-plan-by-its-hash-and-puts-the-batch-on-tap.md); with `--blocked-by`, once or more and at most 20 issues, `#<n>` of the Brewery or `<alias>#<n>` of a repository foedrum.jsonc names, the plan is [built once each is closed](../intake/work-breakdown.md): each is read on GitHub first, and one that does not exist, cannot be read, is closed, is a pull request, is the order itself or is in a repository foedrum.jsonc does not name refuses the command, saying which and why, with nothing recorded, as the option does at an approval that opens no sub-order (a human gate, a pilot's scope, a sub-order's own plan), [ADR 2370](../../adr/2370-approve-blocked-by-signs-off-a-plan-that-waits-for-issues.md); at a human gate, the go that lets the batch on to its next step, [ADR 0383](../../adr/0383-rack-archives-finished-batches-and-deletes-old-archive-folders-and-temporary-files.md); of a pilot's scope, the sign-off that lets the batch on to its next step, [ADR 1981a](../../adr/1981a-a-pilot-scope-waits-for-its-review-and-its-approval-goes-on-to-the-next-step.md)), `lauter <issue> [--as <name>]` (the plan of a batch Stuck for its review corrected with the Brewmaster in an interactive session: recorded, then brewed as `brew --take` brews its issue, so the session opens on a terminal and the batch waits for a review of the session's plan, [ADR 0286](../../adr/0286-foedrum-lauter-corrects-a-plan-at-gate-1-in-an-interactive-session.md); refused for a pilot's scope, [ADR 2044](../../adr/2044-a-pilot-scope-s-plan-review-offers-no-lauter.md)), `recipe <issue> <recipe> <reason>` (its latest batch: an ended one, or none, is ordered again with the recipe, under the same refusal as `order`, a Brewing one refused until `stop`, and a person's choice labels the issue as [On GitHub](github.md) says, [ADR 0240](../../adr/0240-order-and-recipe-work-by-the-brewery-issue-on-both-surfaces.md); once recorded, the batch's due effects, its recipe label and status comment among them, go out before the command returns, through a driver of its own that drives nothing and lets the batch go, or a line says they go up at the next tick of the driver that holds the batch, or at the next `brew` or `serve` when they could not go out, [ADR 0355](../../adr/0355-a-recipe-choice-and-a-brew-s-start-show-on-the-brewery-issue-at-once.md)), `rewind <issue> <step> <owner/name=commit>... [--note <text>]` (a commit is at least 7 hex characters or a full sha, as a Stuck reason, `git log --oneline` or a pull request page shows it; before anything is recorded each is resolved in its repository's clone with `git rev-parse`, and `batch.rewound` keeps the full sha, so an unknown or ambiguous commit, or a repository with no clone yet, is refused with git's reason and records nothing, [ADR 0459](../../adr/0459-a-rewind-takes-a-short-or-full-commit-and-resolves-it-in-the-clone.md); the note is what the person wants from the step: recorded on `batch.rewound` and given to every attempt of that step from the one the rewind schedules until a later rewind: a later round a route sends back, a fresh retry or answer, and the attempt a continue, an allow or a sibling's retry or answer schedules in its place, as an input of its own, after the route's, cut and filtered as any person's text is, a commit hash passing; every later attempt of the batch, of any step, also reads it among the batch's decisions, newest last, a later one replacing an earlier one it contradicts ([ADR 1832](../../adr/1832-a-person-s-answer-and-rewind-notes-travel-with-the-batch-as-decisions.md)); a rewind may go forward to a step the batch never reached once the work before it on the recipe's line is finished (each step before it was skipped or had an attempt that succeeded, though a later one failed; a human gate counts once a person approved its latest attempt), and is otherwise refused with a line that names the first unfinished step; a Cellarman a rewind schedules gets, as its route input, the findings of the latest taste round of a step that reviews the change before the rewind that ended with findings, each with what a later round did with it so far, the rewound Cellarman's own answers among them, and none when no such round ran, [ADR 1935](../../adr/1935-a-rewind-goes-on-to-a-step-the-batch-never-reached-and-gives-a-rewound-cellarman-the-last-taste-s-findings.md); a rewind to a check step or an action takes none and is refused, [ADR 0470](../../adr/0470-foedrum-rewind-note-gives-the-rewound-step-s-brewer-what-a-person-wants-from-it.md), [ADR 0481](../../adr/0481-a-rewind-note-passes-a-commit-hash-and-follows-a-resume-of-its-round.md), [ADR 1638](../../adr/1638-a-rewind-note-reaches-every-later-round-of-its-step-until-a-later-rewind.md)), `cancel`, `merged <issue>... <pull-request>` (the sub-orders named did their work in that pull request, which none of their batches opened: it reads the pull request through gh as serve does and refuses one that is not merged; then it records one `sub_order.merged` per sub-order, or nothing when one is refused (no sub-order of its order's latest breakdown, a person's entry, merged already, a live batch to end first with `cancel`, the pull request in another repository, named twice), and each then counts as merged wherever a batch's merged pull request does, [ADR 1496](../../adr/1496-foedrum-merged-records-a-sub-order-s-work-merged-in-a-pull-request-no-batch-opened.md)), `drop <issue>... <reason>` (a person decided the sub-orders named are not built: it reads no pull request, and records one `sub_order.dropped` per sub-order with the reason, or nothing when one is refused (no sub-order of a split order, merged or dropped already, a live batch to end first with `cancel`, named twice, no reason); each then keeps no order open, is never ordered, and keeps what depends on it held, and its Brewery issue is closed with a comment that says why, [ADR 1570](../../adr/1570-foedrum-drop-records-that-a-sub-order-is-not-built-and-no-longer-keeps-its-order-open.md)), `order <alias>#<n>` (or `#<n>` for a Brewery issue, the first order or an ended one's next, never while a Brewery issue on tap has a pull request on its lane with no recorded end (a [learning batch's](states.md) pull requests are on no lane), [ADR 0339](../../adr/0339-an-issue-has-one-live-batch-no-second-batch-while-its-pull-request-is-open.md); a claimed order's Brewery issue orders its claimed issue, [target-repository issues](../intake/target-issues.md)), `pr <alias>#<n> [--head <sha>]` (a pull request someone else opened, claimed as an issue is and ordered as `<alias>-<n>`: refused unless it is open and, with `--head`, at that head, and refused, naming the batch, when a Brewery batch opened it (one the store holds with that pull request, else the batch its head branch `foedrum/<brewery>/<batch>/<owner>.<name>` names), and held to the head it had, which `batch.ordered` records with its base and author; at a new head of a pull request whose earlier guest brief was posted it orders a later round, [GitHub](github.md); [target-repository issues](../intake/target-issues.md), [ADR 1208a](../../adr/1208a-foedrum-pr-claims-an-open-pull-request-and-holds-its-batch-to-the-head-a-person-approved.md), [ADR 1209](../../adr/1209-a-later-round-of-a-guest-tasting-judges-the-earlier-findings-and-reads-the-new-commits.md)), `brew <issue> [--as <name>] [--take]` (an issue with no recipe label brewed with the Brewery's default recipe, `mash-in` unless `foedrum.jsonc`'s `defaultRecipe` names another of type `mash`, [ADR 0370](../../adr/0370-foedrum-brew-runs-the-brewery-s-default-recipe-on-an-issue-with-no-recipe-label.md)), `mash <issue> [--as <name>] [--take] [--override]` (a Brewery issue, routed to the default recipe, `defaultRecipe` or else `mash-in`, and brewed to the Innkeeper's question, [ADR 0232](../../adr/0232-foedrum-mash-routes-an-issue-to-the-innkeeper-whose-question-the-answer-chooses-the-recipe-by.md), [ADR 2339](../../adr/2339-each-role-is-a-setting-and-rack-is-a-schedule.md); a default that asks no such question is refused, naming the setting; a batch that has a recipe is refused, naming `--override`, which asks again: an ended issue is ordered again under the same refusal as `order`, an Ordered, Conditioning or Stuck batch restarts on that recipe's first step, a Brewing one is refused until `stop`, and an order whose approved plan has a sub-order not ended or with an open pull request is refused, naming them, [ADR 0374](../../adr/0374-foedrum-mash-override-asks-the-innkeeper-again-for-an-issue-with-a-recipe.md)), `rank <order> [<n> | first] [--why <reason>]` ([ranking](../intake/ranking.md)), `takeover <issue> [--as <name>]`, `pause [<order> | --all] [--by <time>] [--why <reason>]`, `continue [<order> | --all]`, `wind-down` (nothing new starts, what brews goes on and serve then stops; refused unless serve runs, [ADR 0472](../../adr/0472-foedrum-wind-down-holds-what-is-new-lets-what-brews-go-on-and-has-serve-stop-itself.md)) and `stop <order> [--why <reason>]` ([pause, continue, wind-down and stop](pause.md)), `concurrency <count> [--checks <count>] [--open-orders <count>] [--reviews <count>]` (sets `concurrency`, and with `--checks` `checkConcurrency`, with `--open-orders` `openOrders` and with `--reviews` `reviewConcurrency`, in the Brewery's foedrum.jsonc in place with its comments, line ends and layout kept, after checking that the edited file still passes its schema; a person's appends no event, [the Barkeeper](#the-barkeeper)'s records its decision ([what `settings` covers](#what-settings-and-nipper-cover)), and a running serve takes the new counts over with no restart, as [while serve runs](../recipes/configuration.md#while-serve-runs) says, [limits](../intake/limits.md), [ADR 1758](../../adr/1758-limits-hold-answers-and-continued-stuck-orders-held-pushes-retry-ci-step-named-counts-live.md), [ADR 2235](../../adr/2235-serve-takes-over-changed-brewery-files-while-it-runs.md)), `grant [<kind>...]` and `revoke <kind>...` ([the Barkeeper](#the-barkeeper)), `group <title> <issues>...`, `file <title> <body> [--repo <alias>] [--missed-in <pull-request>]`, `label <issue> <labels>...`, `close <issue>` and `send-back <pull-request> <note> [--points <number>...]` ([issues and pull requests](#issues-and-pull-requests)), `point <pull-request> <number>... (--fix | --leave <why>) [--always]` ([the outcome of a problem](#the-outcome-of-a-problem)), `ready <pull-request> --head <sha> --reviewed <what> [--left-out <what and why>] [--as <name>]` and `review <pull-request> [--files <paths>...] [--follow-up] [--show]` ([the verdict and the review](#the-verdict-and-the-review)), `merge-after <pull-request> <other> [--clear]` ([merge after another pull request](#merge-after)), `barkeeper [--json] [--new-window]` ([the Barkeeper's session](barkeeper.md), or with `--json` [the overview](#the-overview)), `discuss <issue> [--new-window]` and `talk <action> [<text>] [--title <title>]` ([a discussion's commands](#a-discussions-commands)), `ticket <action> [<issue>] [<value>] [--title <title>] [--part <n>] [--milestone <name>]` and `milestone close <name>` ([tickets and milestones](#tickets-and-milestones)), `note [<text>]` ([the Barkeeper's notes](#the-barkeepers-notes)), `todo [<action>] [<value>] [--issue <issue>]` ([hand steps](#hand-steps)), `helper <question> [--in <path>]... [--with <reading command>]...` ([helpers](#helpers)), `not-now [<issue>]` ([not now](#not-now)), `show [<number>] [--diff]` ([what GitHub holds](#foedrum-show)) and `resume <issue> [<step>[#<n>]]`, each with a schema in `src/schemas/commands.ts`.
`recipe`, and an `answer` at the recipe question, refuse a recipe the Brewery [turned off](../recipes/configuration.md#turning-a-file-off), with the reason its label is refused with.
They refuse every recipe for an order of a repository whose [own files](../recipes/recipes.md) count and do not load, naming each file and its problem, though a batch already on its recipe goes on ([ADR 2269e](../../adr/2269e-a-repository-s-own-files-count-for-its-orders-at-the-commit-its-batch-records.md)), and so does one that [an answer about the broken files](#broken-files-of-a-repository) covers.
`retry`, `skip`, `answer`, `approve`, `rewind`, `cancel`, `send-back` and `fix` read the files their batch recorded of its repository before they decide, and one that refuses when they cannot be read also says why they could not.
Every command is decided against every committed event inside the transaction that appends its events (`createCommandLog`, `src/engine/command-log.ts`), so the supervisor, the drivers and a terminal command can write to one store at once ([ADR 0044](../../adr/0044-batch-leases-held-by-the-driver-and-one-command-log.md)).
A command that reads or changes the Brewery (`readBrewery` and `writeBrewery` in `src/cli/command-parts.ts`, and `foedrum resume`'s own read) draws the live line's moving mark with `reading the Brewery…` on standard error while it reads and folds every event, only where standard error is a terminal under the live line's gate (a TTY, `TERM` not `dumb`, `CI` unset), and clears it before it returns its result, so what it prints is the same on and off a terminal (`waitMark`, `src/cli/wait-mark.ts`); the read and the fold give the event loop back every `SLICE` events (`foldStore`, `src/engine/fold-slices.ts`) so the mark turns, and the maps of the state are copied once for the whole read, not once for each slice.
`foedrum status --watch` marks the read of its first board, and `foedrum lauter` the read that finds its batch, the same way; a stop signal (Ctrl+C, a kill, a closed terminal) while the mark is up clears it and ends the process with exit code 130 (`clearedOnStop`, `src/cli/wait-mark.ts`) ([ADR 1676](../../adr/1676-a-command-shows-a-moving-mark-on-standard-error-while-it-reads-and-folds-the-store.md)).
`foedrum serve` is a program that runs until stopped, not a command of this layer, so it is not in the registry ([ADR 0063](../../adr/0063-foedrum-serve-its-configuration-and-wiring.md)); `brew`, which drives one batch until it stops, is one, for the terminal and the plugin, and opens the store as `serve` does ([ADR 0123](../../adr/0123-foedrum-brew-drives-one-batch-under-an-owner-of-its-own.md)).
`foedrum --version` prints the version in Foedrum's own `package.json`, never the Brewery's, alone on its first line, then the copyright line, with the licence of [ADR 0009](../../adr/0009-agpl-and-cla.md), and the source line, which `--help` also ends with, and is an option before any command, like `--help`, not a command of the registry ([ADR 0377](../../adr/0377-the-package-ships-the-javascript-tsc-emits-and-ci-starts-the-installed-tarball.md)).
On a terminal `foedrum serve` keeps one live line for each batch it drives at the bottom of the terminal, in the columns [foedrum brew and the plugin](brew.md) gives them, redrawn in place and ended with `and <k> more batches` when they are more than the height has rows for, or one line `waiting for work` when it drives none, and says what the driver is doing while it spends time on it: an effect during a tick, or an ended batch's worktree cleanup, which runs beside the tick ([ADR 0427](../../adr/0427-foedrum-serve-keeps-a-live-line-on-a-terminal.md), [ADR 1661](../../adr/1661-serve-names-the-parts-of-a-slow-tick-and-its-live-line-says-what-the-driver-does.md), [ADR 1821](../../adr/1821-an-ended-batch-s-cleanup-runs-beside-the-tick-and-an-attempt-start-fetches-once.md), [ADR 1667](../../adr/1667-foedrum-serve-keeps-one-live-line-for-each-batch-on-a-terminal.md)).
While a batch's order waits for its evaluation issue, its line says `waits for #<n>` in place of a step and its timer, and serve prints one lasting line when the wait starts, for example `#429  deep-brew  waits for its evaluation issue #430`, and none on the later passes ([ADR 2006](../../adr/2006-a-wait-for-an-evaluation-issue-is-not-a-failed-effect-and-serve-says-what-the-order-waits-for.md)).
A frame of those lines goes to the terminal in one write, and a burst of lasting lines clears them once and draws them again once, 50 ms after the burst's first line, the lines' own redraws in the meantime waiting for it and none coming after serve clears them to stop ([ADR 1771](../../adr/1771-a-burst-of-serve-s-lasting-lines-redraws-its-live-lines-once-in-one-write.md)).
When the window gets narrower so that rows of the lines may go above the screen, the next frame or clear also clears the terminal's scrollback, because tmux keeps the cursor on its screen row and pushes the rows above it where the cursor cannot reach them; lasting lines serve printed above the lines far enough down are left alone, and the lines are cleared from a column on when they may start at row 0, where tmux would move the screen into the scrollback ([ADR 1993](../../adr/1993-serve-clears-the-scrollback-when-a-narrower-window-pushes-its-live-lines-into-it.md)).
The terminal knows only the least row the lines can start on, so a clear also starts a column on with no narrower window, as for a serve started on the window's top row, until serve has printed lasting lines enough to show that the lines start below row 0 ([ADR 2091e](../../adr/2091e-serve-clears-its-live-lines-from-the-second-column-whenever-they-may-start-at-row-0.md)).
A separator row sits above the live lines, `─` across the width less one, or `-` where the moving mark is ASCII: it is part of their frame, so it shows only while they do, is redrawn at the new width on a resize, never reaches the day log, and takes a row of the height, so `and <k> more batches` comes one batch earlier.
Inside tmux (`TMUX` set) the separator carries `── Ctrl+C stops serve · Ctrl+B D leaves it running ──` centred in the rule, the extra character of an odd remainder on the right, so a person who looks at the window sees how to stop serve and how to leave it running ([ADR 2024](../../adr/2024-serve-s-separator-tells-how-to-stop-serve-and-how-to-leave-it-running-inside-tmux.md)).
The prefix in the hint is tmux's own, read once at serve's start with `tmux show -gv prefix` (`C-a` reads `Ctrl+A`), and `Ctrl+B` when the read fails, times out or gives anything but `C-<letter>`.
Where the rule is `-` the hint's rule is `-` and its `·` becomes `-`, and a window too narrow for the hint with two rule characters on each side gets the plain rule, as does a terminal outside tmux.
Where no live line is drawn, after 60 s with no line of its own it prints `foedrum serve: still running for <brewery>` (a stream that is no terminal has the prefix on every line, below), which holds whether or not anything brews ([ADR 0346](../../adr/0346-the-live-line-runs-from-a-brew-s-first-second-to-its-last-with-gh-s-moving-mark.md)).
It also prints a lasting line for each change a person must know, found by comparing each batch's state from tick to tick, each leading with the batch and its recipe (`-` before one is chosen) in two aligned columns, as the live line's recipe cell does ([ADR 1970](../../adr/1970-serve-s-lines-about-a-batch-show-its-recipe-in-a-column-after-the-batch.md)): a step that ended (its time and tokens), a batch Stuck (what happened in one line, ending with `(foedrum stuck)`, and starting with `new kind: ` when no earlier stop had its fingerprint, [ADR 1308e](../../adr/1308e-a-stop-of-a-kind-never-seen-is-marked-new-kind-on-serve-s-line-and-the-watch-board.md)), a pull request opened, merged or closed, and a batch's cleanup in a person's words; a failed read of GitHub is one line that says the next pass tries again, with its reason on a screen with no live line and in the serve log always ([ADR 0434](../../adr/0434-foedrum-serve-prints-a-lasting-line-for-what-a-person-must-know.md), [ADR 1954](../../adr/1954-the-serve-log-keeps-the-reason-of-a-failed-intake-read-where-a-live-line-is-drawn.md)).
The line of a blocking Brett attempt whose survivors the batch [only recorded](../recipes/tasting.md) says `mutants #2 went on, noted 2 survivors` in place of `mutants #2 failed` ([ADR 2241c](../../adr/2241c-a-brett-run-that-only-records-its-survivors-reads-as-gone-on.md)).
A batch that waits because its repository's [own files](../recipes/recipes.md) cannot be read gets one line for each reason, such as `batch <id> waits: its files at <commit> cannot be read: <why>` ([ADR 2269e](../../adr/2269e-a-repository-s-own-files-count-for-its-orders-at-the-commit-its-batch-records.md)).
`foedrum status` reads those files for each batch it lists that is not done, and the row of one that cannot be read says `waits: its files at <commit> cannot be read (<why>)`, with an order too; the `--watch` board does not ([ADR 2399](../../adr/2399-a-batch-that-waits-for-its-repository-s-files-says-so-in-its-status-comment-and-in-foedrum-status.md)).
The end of a claimed pull request, which the intake records in each of its rounds that is not cancelled ([target-repository issues](../intake/target-issues.md)), gets one line and not one per round, at the first tick a round records it: it leads with the latest round on tap that has recorded it by then, or with the latest round that has when none is on tap, and a round that records the same end at a later tick, after a restart of serve too, adds none (`saysEnd`, `src/cli/serve-lines.ts`).
It prints one more for each command a person types while it runs (a rewind, retry, skip, answer, approval, cancel, pause, continue, wind-down, rank, recipe, merge, drop, grant, revoke, `group`, `file`, `label` or `close`), found from the events the command wrote and not from the states, within a few seconds of the command, also while a poll or a tick runs, by a timer beside the loop that reads them every 2 s with the same cursor as the end of each pass, so each line comes once: the batch, what was done, `by <name>` only when the command was typed with `--as <name>`, or, for a command of [the Barkeeper](#the-barkeeper), [what says so](#foedrum-once), and the note or reason on one line and cut at 120 characters, for example `#254 (foedrum#1667)  mash-in  rewound to gauge: "<note>"` or `#367 (foedrum#1208)  brew     plan approved by foedrum-consultant` (the approval of a human gate, which has no plan, reads `go given at <step>`); a command typed before serve started, what serve itself wrote, and a person's `send-back` print nothing ([ADR 1680](../../adr/1680-foedrum-serve-prints-a-lasting-line-for-each-command-a-person-types.md), [ADR 1908](../../adr/1908-serve-s-live-lines-are-columns-and-its-command-lines-name-only-an-as.md), [ADR 1939](../../adr/1939-serve-prints-a-command-line-within-a-few-seconds-from-a-timer-beside-its-loop.md)).
The line of a person's `group` says `takes over #3, #5` and that of a `file` says `filed`, each about the issue it opened, and the line of a `label` or a `close` says `labelled`, naming no label, or `closed`, about its issue ([ADR 2330](../../adr/2330-a-person-s-command-on-an-issue-records-who-gave-it-and-from-where-and-serve-says-it.md)).
The line of a [`ready`](#the-verdict-and-the-review) says `verdict that the pull request is ready to merge, as <name>, given by <by>` and that of a `review` `review of the pull request asked for by <by>`, each with `by` whether or not the command named one, and serve prints none when a review starts or ends.
The line of a [`merge-after`](#merge-after) says `the pull request waits for <url> to merge, set by <by>`, or with `--clear` `the pull request's wait for <url> taken back by <by>`, and serve prints none when it reads how the awaited pull request stands.
Each problem given an [outcome](#the-outcome-of-a-problem), by `point` or by `send-back --points`, gets one line, `problem <n> of the pull request marked fix by <by>`, or `marked leave by <by>: <why>`, where `<by>` is `the Barkeeper` for one it gave on its own, and serve prints none when it records a miss.
A command of a kind from [the Barkeeper](#the-barkeeper) that is accepted and run gets one more such line, after any line for what it did, with the reason of its decision, for example `the Barkeeper's retry: <reason> by barkeeper` ([ADR 2226b](../../adr/2226b-the-log-keeps-each-decision-of-the-barkeeper-and-what-a-person-decided-stands.md)).
A [note](#the-barkeepers-notes) the Barkeeper keeps gets one line, with no batch to lead it and its text on one line and cut at 120 characters, as in `the Barkeeper's note: <text> by barkeeper`.
A [hand step](#hand-steps) added gets one, `hand step <n> added: <text>`, with its text cut the same way, one taken off `hand step <n> done`, and a [helper](#helpers) whose tokens were recorded `a helper ran`.
A [pick](#what-the-barkeeper-would-have-done) of the Barkeeper, which ran nothing, gets one line too, as in `the Barkeeper's pick recipe porter: <reason>`, and the comparison recorded with the engineer's command gets none ([ADR 2226e](../../adr/2226e-the-barkeeper-picks-before-the-engineer-answers-and-foedrum-counts-agreement.md)).
A command's line about one batch leads with the same two columns as a step's line, and a pause, continue or rank of one order, the Barkeeper's decision about one, or a person's command on an issue, leads with its latest batch ([ADR 2005](../../adr/2005-serve-s-command-lines-lead-as-step-lines-do-and-the-screen-groups-a-batch-s-lines.md), ADR 2330).
A line about no batch, such as `paused all`, `wind-down started`, a rank of an order with no batch or a command on an issue with none, has no such lead (ADR 2005).
A notify command that fails or is stopped is such a line too, `the notify command failed with exit code 1` ([drivers](../engine/drivers.md), [ADR 1062](../../adr/1062-serve-tells-what-waits-through-a-command-the-engineer-chooses.md)).
It prints one too, about no batch, for each change of the Brewery's files it takes over, such as `agent claude_sub -> claude_api`, for each change that needs a restart, and for each problem that keeps it on the last good settings ([while serve runs](../recipes/configuration.md#while-serve-runs), [ADR 2235](../../adr/2235-serve-takes-over-changed-brewery-files-while-it-runs.md)).
On a terminal's screen no line has the prefix `foedrum serve: `, and of the lines of one batch under one recipe that follow each other, only the first shows the batch and its recipe, and each after it shows blank padding of the width of that lead alone, then its text (ADR 2005, [ADR 2018](../../adr/2018-serve-s-terminal-screen-drops-its-prefix-and-a-stream-that-is-no-terminal-gets-the-log-s-lines.md)):

```
#426 (foedrum#1993)  deep-brew  recipe set to deep-brew by foedrum-consultant
                                red #5 succeeded
```
The group goes on across ticks and command lines, and ends at a line of another batch or recipe, or at a line about serve as a whole, such as a notice, a cleanup, the line of a wait for an evaluation issue, the state branch's own line, `still running` or the slow loop line (ADR 2005).
Each lasting line is also appended, with its UTC time, to the file of the day in `.foedrum/serve-log/` of the Brewery's checkout, whole, with `foedrum serve:`, the batch and its recipe on every line of a group, and a stream that is no terminal (a pipe, a file, `nohup`) gets exactly the same lines, with no grouping (ADR 2018), and a failed read keeps its reason there on a terminal too, never the live line, so a second terminal or a watcher can follow it with `tail -f`; a start writes a line naming the version, and the last seven days are kept ([ADR 1666](../../adr/1666-foedrum-serve-appends-its-lasting-lines-to-a-daily-log-file.md), [ADR 1954](../../adr/1954-the-serve-log-keeps-the-reason-of-a-failed-intake-read-where-a-live-line-is-drawn.md)).
At its start, once it holds the Cellar's lock, `foedrum serve` fetches origin's main into the checkout Foedrum's code runs from (not the Brewery's folder; an installed package has none and fetches nothing), and says how far that checkout is behind: `this checkout is 41 commits behind origin/main: pull and restart serve to run them` on a terminal's screen, and the same with `foedrum serve: ` before it in the day log and on a stream that is no terminal, nothing when it is not behind, and a fetch that fails is one line, `could not fetch origin's main: <git's reason>`; it never refuses, and goes on; Ctrl+C stops the fetch too ([ADR 1376](../../adr/1376-serve-and-status-say-that-no-serve-runs-and-that-the-checkout-is-behind-origin-main-and-refuse-neither.md)).
At each tick, and every 30 s by a timer beside its loop while a tick runs, it records the time in the store, which is what `foedrum status` reads as a serve that runs ([ADR 1376](../../adr/1376-serve-and-status-say-that-no-serve-runs-and-that-the-checkout-is-behind-origin-main-and-refuse-neither.md), [ADR 1753](../../adr/1753-a-merged-tree-check-holds-a-place-only-while-serve-runs-and-serve-renews-its-heartbeat-beside-its-loop.md)).
`foedrum status` and the watch board start, above the batches, with `serve is not running (last seen 2026-12-03 15:28 UTC)` (no time when none was ever seen) when the last such time is more than two minutes old, then with the same behind line, counted in the same checkout from the ref serve's last fetch left, with no fetch of their own; a folder with no store yet says `serve is not running` on the board, and `foedrum status` alone says `No batches yet.` (ADR 1376).
Run from an installed package that names its commit, `foedrum serve` asks GitHub's compare on github.com at its start how far Foedrum's `main` is past it, records the count in the store, and says `this installed package is 41 commits behind main: install the newest package and restart serve` when it is behind; when the commit file cannot be read, GitHub cannot be asked or the count cannot be recorded, it says so in one line, keeps the count recorded before and goes on, and Ctrl+C stops the request ([ADR 2316a](../../adr/2316a-ci-keeps-the-package-of-a-commit-of-main-and-an-installed-package-says-how-far-it-is-behind.md)).
`foedrum status` and the watch board of an installed package say that same line from the recorded count, only for the commit it was recorded for, and ask GitHub nothing.
`foedrum status` also says, last above the batches, one line for each schedule of foedrum.jsonc with its next time to the minute in UTC, `schedule repitch every 28d: next 2026-12-29 12:00 UTC` (with ` in <repository>`, ` on <weekday>` and ` at <HH:MM>` when the entry has them), counted from the entry's last issue, which it reads from the Brewery's issues on GitHub; an entry never opened says now, an entry whose last issue is open says `waits for #<n> to close` in place of a time, an entry `after` another says which issue it waits for, `waits for the repitch issue #<n>` or `waits for the next repitch issue` ([ADR 2339](../../adr/2339-each-role-is-a-setting-and-rack-is-a-schedule.md)), and when the issues cannot be read it shows no such line and lists the batches all the same ([ADR 1893](../../adr/1893-foedrum-jsonc-schedules-are-run-by-serve.md)); the watch board shows none.
`foedrum status` lists each open batch, every one whose state is not done (a Stuck batch included, as it waits for you), and also a done batch with a failing mark and a batch whose state cannot be read, and under the list one line, `2 finished batches (foedrum status --all)`, left out when no batch finished; when no batch is open it says `No open batches.` and then that line; `foedrum status --all` lists every batch, the finished ones too, with no such line, and is refused with an order, as `--watch` is, and with `--watch`; `foedrum status <order>` lists the order's batches, finished ones too.
Each row of `foedrum status` has the batch's state, what it is doing, waiting for or how it ended ([what a person reads a batch as](states.md)), and, after `batch total:`, the sum of its receipts, in ASCII: the attempts, the wall time from the order to now while an attempt of the brewing batch runs, else to its attempts' last start or end, or to its last Stuck, reminder or cancel when that is later, split into brewers and the engine's work, the turns, the tokens by kind and the denials, never a cost ([ADR 0172](../../adr/0172-an-attempt-s-receipt-from-its-stream.md), [ADR 0181](../../adr/0181-receipts-show-no-cost.md), [ADR 0436](../../adr/0436-the-engine-s-own-work-gets-receipts-and-the-receipts-end-with-the-batch-s-total.md)); the watch board's column shows it without the splits.
A waiting check says `waits for a check slot (2 of 2 running)`, counted as the driver counts, Brett's runs among them, and under the cap the running `foedrum serve` records in its holder file, with `; checkConcurrency 4 takes effect at serve's next tick` when foedrum.jsonc names another (`no checkConcurrency takes effect…` when it names none now); a serve with no cap counts none, and a line above the list says `serve runs with no checkConcurrency; checkConcurrency 2 takes effect at serve's next tick` when foedrum.jsonc names one now; another line says `serve runs with concurrency 3`, the count it follows now ([ADR 1399](../../adr/1399-foedrum-status-counts-the-check-slots-as-the-driver-does-and-names-the-cap-serve-runs-with.md), [ADR 1758](../../adr/1758-limits-hold-answers-and-continued-stuck-orders-held-pushes-retry-ci-step-named-counts-live.md)).
`foedrum status` and `foedrum stuck` write each time to the minute in UTC, `to be routed by 2026-11-12 13:36 UTC`, and so do `brew`, `replay` and `resume`, which share those lines ([ADR 0386](../../adr/0386-findings-times-and-step-lines-read-in-plain-words.md)).
Of a batch on tap it names each pull request with no recorded end that is one to merge after `merge a pull request:`, one beside them that is not ready after `not ready to merge yet:`, then each that `merged:` or `closed without merging:`; no end recorded can lag a merge until `foedrum brew <n>` or `foedrum serve` records it.
While none is ready, what [the first one waits for](states.md#a-pull-request-that-is-not-ready-to-merge) takes the place of `merge a pull request`, before all of them ([ADR 2263](../../adr/2263-no-surface-says-to-merge-a-pull-request-that-is-not-ready.md)).
One that [waits for another](#merge-after) is named apart as `<url> waits for <other's url> to merge`, or `<url> waits for <other's url>, which was closed without a merge: it waits for a decision`.
Of a batch whose approved plan [waits for an issue](../intake/work-breakdown.md) it says `plan approved, waits for web#12`, with `, sub-orders (#2, #3)` once they are opened, in place of `the sub-orders brew`, and after what keeps the order open while something does; once such a plan waits no more, the line is `the sub-orders brew (#2, #3), plan approved`; `foedrum status` and `foedrum status <order>` read each such issue on GitHub as they run, record nothing, and keep naming one they cannot read, while the `--watch` board reads the ledger alone ([ADR 2370](../../adr/2370-approve-blocked-by-signs-off-a-plan-that-waits-for-issues.md)).
Of a batch Stuck it shows one line: the sentence of what happened, with why, cut at 120 characters, then `(foedrum stuck)`, where the rest is, as the watch board and serve's lasting line do, except that the `new kind: ` mark shows only on those two and never on this row ([ADR 0467](../../adr/0467-a-stuck-batch-says-what-happened-what-you-decide-and-each-option-in-foedrum-stuck-and-the-status-comment.md), [ADR 1308e](../../adr/1308e-a-stop-of-a-kind-never-seen-is-marked-new-kind-on-serve-s-line-and-the-watch-board.md)).
`foedrum stuck` and the Brewery issue's status comment say the whole of it, in this order: what happened, what you decide, each option the stop offers with its command, the batch's number filled in and `<step>`, `<recipe>` or `"..."` where a person chooses, and what it does, and then what Foedrum recommends, or that it cannot tell which option is right, with what to read.
`foedrum stuck` ends with one line that says how many kinds of past stops the store holds, a kind being one fingerprint, such as `80 kinds of past stops: foedrum stuck --history`, shown with no Stuck batch too and absent when the store holds no stop ([ADR 2197](../../adr/2197-foedrum-stuck-counts-the-kinds-of-past-stops-and-history-lists-them.md)).
`foedrum stuck --history` ends instead with the counts of stops by fingerprint: for each fingerprint, its stops, its batches, how many a person resolved and how many of those worked, and under it each batch named as `foedrum status` names it with its stops there ([ADR 1308d](../../adr/1308d-foedrum-stuck-ends-with-the-counts-of-stops-by-fingerprint.md), ADR 2197).
Foedrum recommends only from facts it recorded, by a fixed list of rules, never by asking a model, and the list grows only with a rule and its test ([ADR 0494](../../adr/0494-a-stuck-batch-recommends-from-a-fixed-list-of-rules-over-the-facts-foedrum-recorded.md)).
The first rule: when a step's last two attempts of its run (since the latest rewind or recipe choice) failed for the same reason, retry is not recommended, since it runs the same step on the same code, unless an attempt's deciding reading was killed at the step's deadline, which a retry can pass; each child of a parallel group counts on its own.
The second rule, after the first: when earlier stops with the stop's fingerprint, of batches that brewed its recipe when they were resolved, were resolved by a retry or a rewind the stop offers and it worked, it recommends the one that worked most often, the one resolved first in the log when two worked as often, with the rewind's step and what its option line takes after it, as `Foedrum recommends foedrum rewind 9 implement <owner/name>=<commit>: it resolved a stop like this one and the batch got past it 1 of 1 times before.`, where the second number counts the resolutions of that command known to have worked or failed, and a stop still open is in neither ([ADR 1308c](../../adr/1308c-a-stuck-batch-recommends-the-command-that-resolved-its-stop-most-often-before.md)).
Of a batch Stuck at a findings stop that offers `answer` it numbers each open finding at its file and line with its why, and says the `foedrum answer` line to type, as `foedrum stuck`, serve's line and the watch board's row do ([ADR 0469](../../adr/0469-a-person-answers-the-open-findings-of-a-findings-stop-with-fix-and-ignore-by-their-numbers.md), [ADR 0491](../../adr/0491-a-findings-answer-is-kept-past-a-recipe-choice-and-a-resume-and-a-stop-that-offers-none-says-why.md)); a control character in a finding's text is a space on those lines.
A batch Stuck at a step that chooses proposals asks one question, an option numbered from 1 for each proposal, then `none`: `foedrum answer <n> 1,3` accepts the proposals numbered 1 and 3, `foedrum answer <n> none` accepts none, and a number past the last proposal, a number twice, or any other word is refused with why and the line to type; the accepted numbers are recorded on the answer, and the batch goes on to the step after ([ADR 0908a](../../adr/0908a-a-learning-batch-lists-proposed-rules-and-guidance-changes-a-person-accepts-by-number.md)).
A batch Stuck at a step that chooses a verdict says the check's verdict, each line of its evidence and two lines to type: `foedrum answer <n> brew [--note "<text>"]` goes on to the step after, as an accepted proposal does, and gives that step's attempt the note, and `foedrum answer <n> close` records the verdict and evidence on the answer and puts the batch on tap with no pull request, whatever the recipe's `openPullRequest` says; the release then comments the verdict and the evidence on the report, closes it and its Brewery issue, and `foedrum status` shows the batch as `closed the report with the verdict <verdict>`, and ` by <name>` after it when the answer was typed with `--as <name>`.
A `close` takes no note, and on a batch that is no claimed order, which has no report to close, or that has opened a pull request, it is refused with `foedrum cancel <n>` to type instead (the second with `brew` as well); a `brew --note` is refused when the step after is no brewer's, as a rewind's is; any other word is refused with both lines to type, and nothing is recorded ([ADR 1730](../../adr/1730-a-check-of-a-bug-report-that-says-no-stops-with-its-evidence-and-a-person-closes-the-report-or-brews-it-anyway.md)).
`--note` is accepted on every answer a brewer reads: with a question's answers the note is recorded on the answer and the resumed session is told it after the answers; with a choice of proposals it is recorded on the answer with the numbers and given to the attempt of the step after, and to no later round or step as an input of its own; with findings it goes to the fix round (ADR 0469).
Every later attempt of the batch also reads, among the batch's [decisions](../recipes/brewers.md), each such note and each answer to a step's question that is one of them.
The answer to a changed order or a held proof, to a secret in the issue, to a refused push and to a recipe choice is read by no brewer, so a note there is refused with why, and nothing is recorded ([ADR 1679](../../adr/1679-foedrum-answer-takes-a-note-on-every-answer-and-each-stop-names-its-exact-line.md)).
`foedrum answer <n> post|stop` answers a batch whose guest tasting of a claimed pull request ended: `post` comments the brief on the pull request once, and puts the batch on tap, `stop` ends the batch as a cancel does and posts nothing; a later round's brief waits for the same answer, and only a round answered `post` is carried into the next ([ADR 1209](../../adr/1209-a-later-round-of-a-guest-tasting-judges-the-earlier-findings-and-reads-the-new-commits.md)).
A note is refused, since no brewer reads the answer.
`foedrum answer <n> continue|keep|stop` answers a batch whose claimed issue holds what looks like a secret.
`continue` scans the issue again before the attempt, once the engineer edited it out.
`keep` records the parts shown as checked as they stand, when the engineer judges what the scan found to be no secret, edits nothing and brews.
`stop` ends the batch as a cancel does.
Any other word is refused with the three lines to type ([ADR 1727](../../adr/1727-a-claimed-issue-s-text-is-scanned-for-secrets-before-any-brewer-reads-it.md)).
`foedrum answer <n> continue|stop` answers a batch whose claimed issue held text aimed at an AI agent, which Foedrum edited out on GitHub, or could not edit: `continue` goes on to the attempt (the parts that needed no edit count as checked, and so do the parts Foedrum edited, as its edit left them, unless GitHub refused an edit: then every part that needed one is checked again), `stop` ends the batch, and `keep` is refused ([ADR 1729](../../adr/1729-the-sanitizer-cleans-a-claimed-issue-s-text-of-what-is-aimed-at-an-ai-agent-and-foedrum-edits-it.md)).
A brewer does not see a line of a note that looks like a secret, nor the part of a note past the route input's limit, so `foedrum answer --note` and `foedrum rewind --note` record the note as typed and say on their output how many lines were left out or that the note was cut, and, when no line is left, that the brewer gets no note at all ([ADR 1710](../../adr/1710-answer-and-rewind-say-which-lines-of-a-note-the-brewer-will-not-see.md)).
A Hop scout gets no rewind's note and no note of a choice of proposals, only the note typed with the answers to its own questions, and no command says so ([ADR 0841e](../../adr/0841e-a-hop-scout-is-given-no-person-s-note-on-the-order-and-no-route-s-findings.md)).
`foedrum --help`, `foedrum stuck` and a refused or missing answer show the exact form of the stop the batch waits at, each with `--note`: `foedrum answer <n> "<answer 1>" "<answer 2>" [--note "<text>"]` for questions (one quoted answer each, in order), `foedrum answer <n> fix <numbers> ignore <numbers> [--note "<text>"]` and `fix all` for findings, `foedrum answer <n> 1,3 [--note "<text>"]` and `none` for proposals, `foedrum answer <n> brew [--note "<text>"]` and `close` for a verdict; `foedrum answer` with no issue shows the forms of every stop, and with an issue but no answer the stop of that batch; a refused answer records nothing (ADR 1679).
`foedrum answer <n> fix all` marks every open finding of the stop fix and `ignore all` marks every one ignore, with `--note` as with numbers; `all` beside the other list (`fix all ignore 2`) is refused with why and the line to type, and `all` inside a list (`fix 1,all`) as any other word that is not a number ([ADR 0533](../../adr/0533-fix-all-and-ignore-all-answer-every-open-finding-of-a-findings-stop.md)).
A fix number may carry a word for where its fix goes, `foedrum answer <n> fix 1:call,3:context ignore 2`: `context` (what the brewer was given lacked it), `call` (it had what it needed and judged wrong) or `engine` (Foedrum's own machinery blocked a right move).
A fix number with no word stays allowed; an unknown word, a word on an ignored number or two words on one number are refused with the three words named ([ADR 0837](../../adr/0837-a-person-gives-each-finding-they-mark-fix-one-of-three-words-for-where-the-fix-goes.md)).
An `answer` to a findings stop that lists only some of its open findings is refused with how many it has and the `foedrum skip` and `foedrum rewind` lines to type instead (ADR 0491).
A `fix` on a finding about a test file the batch's Gauger committed goes to the Gauger, not along the step's findings route to the Cellarman, who may not change that test: `foedrum answer` reads the Gauger's commits in the repository's clone and its test map, and compares each finding's file with them, in one form of slashes and case.
When the answer fixes a code finding too, the Gauger's round runs first and the code round follows it with the code findings.
When the batch skipped its Gauger step, or its recipes have none, such a `fix` is refused with the lines to type: `ignore` the finding, `rewind` the batch, or choose another recipe; nothing is recorded ([ADR 0506](../../adr/0506-a-fix-on-a-finding-about-a-test-the-gauger-committed-goes-to-the-gauger-first.md)).
It shows a batch's failing mark, what failed and since when, and shows a batch whose own rendering throws as `cannot be read`, with its mark, and the others as ever ([ADR 0335](../../adr/0335-a-batch-that-keeps-failing-is-marked-after-an-hour-and-stuck-when-a-reading-hides-its-deadline.md)); `foedrum stuck` does the same, and also lists the marked batches that are not Stuck.
A command that changes a batch and throws refuses in one line, naming the batch and what failed, and that `cancel` and `recipe` still work if its recipe is what failed ([ADR 0335](../../adr/0335-a-batch-that-keeps-failing-is-marked-after-an-hour-and-stuck-when-a-reading-hides-its-deadline.md)).
`foedrum status <order>` (an order as `order` takes it) lists only that order's batches and its sub-orders', each row with the check-slot wait and the times `foedrum status` shows for that batch, and none of the lines above that list, then a line `#<n> merged by hand: <pull-request> (<by> via <via>)` for each sub-order a person recorded merged ([ADR 1496](../../adr/1496-foedrum-merged-records-a-sub-order-s-work-merged-in-a-pull-request-no-batch-opened.md)), and a line `#<n> dropped: <reason> (<by> via <via>)` for each a person dropped (ADR 1570), then a `planning:` and a `brewing:` line: the tokens of the attempts of a recipe of type `mash`, by the type its choice recorded ([ADR 0321](../../adr/0321-mash-and-decoction-review-a-plan-through-the-plan-lenses-apart.md), [ADR 0365](../../adr/0365-a-recipe-has-a-type-mash-or-brew.md), [ADR 0372](../../adr/0372-the-deep-planning-recipe-is-called-deep-mash.md)), and of every other attempt, each as a total and its four counts or `none reported`; an issue no batch brews, or `--watch` with an order, is refused with one line and exit code 1 ([ADR 0295](../../adr/0295-foedrum-status-order-shows-planning-tokens-apart-from-brewing-tokens.md)).
`foedrum status --watch` keeps a board of the live batches on a terminal, redrawn in place about once a second from the store as `status` reads it, with no lease, each row led by the Brewery issue's number, a line under it for the rest of what `status` says of the batch, such as a Stuck reason, and a line per running attempt ([ADR 0475](../../adr/0475-the-watch-board-leads-with-the-brewery-issue-s-number-and-puts-a-batch-s-message-on-a-line-under-its-row.md)); off a terminal it refuses with one line and exit code 1, and it is run by the terminal the command layer is given, as `brew` is, and a read of the store that fails keeps the last board with one line that says so until the next read ([ADR 0188](../../adr/0188-foedrum-status-watch-redraws-a-board-of-the-live-batches.md), [ADR 0189](../../adr/0189-the-status-board-outlasts-a-failed-read-and-counts-rewrapped-rows.md)).
The board opens the store once, read-only, and each frame folds only the events after the last it folded onto the state it keeps, folding from the first again when the store holds fewer events up to that id than it folded, since rack's archive forgot some; it reads `foedrum.jsonc`, the recipes and the brewers once per watch, so an edit to them shows only in a new `--watch`, while the holder file of the running serve and the leases are read each frame (`src/cli/status-watch-reads.ts`, [ADR 1523](../../adr/1523-the-status-board-folds-only-the-new-events-and-reads-the-brewery-s-files-once.md)).
`foedrum init` asks the Brewery's name for a new Brewery (default `<login>/foedrum-brewery`; in a Brewery it reads it from `foedrum.jsonc`) and its target repositories, reads each new target's default branch and, for Node, its checks from `package.json` through gh's own login, proposed for the user to confirm (ADR 0023), writes `foedrum.jsonc`, `models.jsonc`, `.gitignore` and `.claude/settings.json`, each checked against its schema first, and asks before changing a file that is there (so a second run lists what it would change) ([ADR 0199](../../adr/0199-foedrum-init-writes-a-brewery-s-files-in-its-clone.md)).
The `test` line it proposes or is given saves a test report where it knows the runner, read from the line by `readTestLine` (`src/checks/test-line.ts`): a `node --test` script becomes the line itself with node's JUnit and LCOV flags right after `--test`, unless npm runs a `pretest` or `posttest` script around it, which keeps `npm test` and a note naming the flags, or names a `--test-reporter` of its own, which keeps it as it is and a note that every reporter needs a destination of its own, since node refuses a line where they do not pair up, a vitest script `npm test --` with vitest's JUnit flags, and a typed pytest line gets `--junit-xml=junit.xml`, each report at the worktree's root; under the line it prints `test line:` notes naming what it could not set up, the coverage package for vitest and pytest, JunitXml.TestLogger and coverlet.collector for `dotnet test`, and for a runner it does not know, or a line of two commands, that the first test-first order's survey checks it ([ADR 0376](../../adr/0376-foedrum-init-writes-a-test-line-that-saves-its-reports-and-doctor-and-the-maltster-read-it.md)).
First it asks git where it is (`git rev-parse --show-cdup`): inside a Brewery, a repository with `foedrum.jsonc` at its top, from any depth, it works on that Brewery at its top and reads the name from `foedrum.jsonc` instead of asking it; anywhere else, after saying so inside a repository that is not a Brewery, it asks whether to create one (`--create`) and in which folder (`--folder`, default `.` outside any repository, `foedrum-brewery` beside the repository inside one), takes a Brewery's clone as it is, and its own earlier clone, a repository that holds nothing but `.git`, when its origin is the repository then named and taken, and asks again for a folder inside another repository, or a missing one whose nearest folder is in one, for one that holds files or is a file, and for a missing one on a drive that is not there ([ADR 0393](../../adr/0393-foedrum-init-finds-where-it-is-and-asks-where-the-brewery-goes.md)), and on Windows for a network or device path ([ADR 0401](../../adr/0401-foedrum-init-refuses-a-windows-network-or-device-path-as-the-brewery-s-folder.md)).
For a new folder it asks the name, refusing one no folder can have on Windows; a name GitHub has asks whether it is the Brewery meant (`--existing`), clones it at once after a yes and stops in 1 when it holds files but no `foedrum.jsonc`, and asks another name after a no; for any other name it asks private or public (default private) and, once every question about the files is answered, creates the repository through gh's login, under the login or the organization that owns the name, and clones it into the folder, where it writes the files ([ADR 0207](../../adr/0207-foedrum-init-creates-the-brewery-s-repository-labels-the-targets-and-pushes.md), ADR 0393).
When the Brewery is not the working folder, init ends with the `cd <folder>` line to type next, double-quoted for a name with a space and left out for a name a shell would read more of (ADR 0393).
Then it offers the intake label `foedrum:brew` in each target repository that lacks it (a no prints the `gh label create` command), says that an issue is brewed once someone in `users` adds it, whoever opened it, and that a team adds its colleagues to `users` ([ADR 0359](../../adr/0359-the-intake-takes-an-issue-only-when-someone-in-users-added-its-labels.md)), lists the files git sees as new or changed and the commits origin does not have yet and, after a yes, commits only those files and pushes the branch, with no token anywhere: gh answers git as its credential helper (ADR 0207).
Then, run from a checkout, it offers the `foedrum` command, a shim that runs this checkout's `src/cli/main.ts` with the `node` on the PATH (`foedrum`, mode 0755, on Linux and macOS; `foedrum.cmd` on Windows, when PATHEXT has `.CMD`, with the same `foedrum` script beside it for Git Bash, the two kept, completed and re-pointed together, [ADR 0212](../../adr/0212-foedrum-init-takes-every-answer-as-an-option-and-foedrum-init-asks-them-in-a-session.md)), in a folder of the PATH inside the user's home that it can write: it lists them numbered, `~/.local/bin` and `~/bin` first and the folders a tool manages (npm's, nvm's, Python's, cargo's) last, never `WindowsApps`, and an empty answer takes the first ([ADR 0210](../../adr/0210-foedrum-init-writes-the-foedrum-command-into-a-user-folder-on-the-path.md)).
A shim of init's that runs this checkout is kept, one that runs another is named in a question (default no), and any other `foedrum` there is left as it is; a no, or a PATH with no such folder, prints the shim for the user to write by hand, the second with the folder to create and the line that adds it to the PATH, or only to create it or make it writable when the PATH names it already, and with no folder at all for a home that is a root folder; a file there it cannot read or write is named with the system's message, and the shim is printed the same way (ADR 0210).
After writing it, init says whether `foedrum` runs that shim in this terminal, naming the other `foedrum` an earlier folder of the PATH runs instead (ADR 0210).
Run from the installed package (`main.js`), init asks nothing about the shim and writes none; when no `foedrum` is on the PATH, or only the one npx puts first on it for the run, it says one line, to run `npm install --global foedrum` or `npx foedrum <command>`, and otherwise nothing ([ADR 0390](../../adr/0390-foedrum-init-offers-the-shim-only-from-a-checkout.md)).
It runs `doctor` in the clone and ends with its exit code, or 1 when a git call of the push failed; it appends nothing.
Every question has an option whose value is the answer as typed, keyed `<repository or file>=<answer>` for a question about one (`--create`, `--folder`, `--brewery`, `--existing`, `--visibility`, `--targets`, `--alias`, `--use-checks`, `--check`, `--change`, `--label`, `--push`, `--shim`, `--repoint`); a question its option answers is not asked, and a value that does not pass the typed answer's checks ends init in 2 with one line naming the option ([ADR 0212](../../adr/0212-foedrum-init-takes-every-answer-as-an-option-and-foedrum-init-asks-them-in-a-session.md)).
With `--no-input` a question without its option ends init in 2 with one line, `no answer to "<question>" [<default>]; add --<option> …`, before anything is created or written, except the clone of a repository GitHub has after `--existing y`, which the refusal names (ADR 0393): the questions init asks after creating the repository are checked first, `--push` is always needed, and a yes or no never takes its default (ADR 0212).
`/foedrum:init` runs `foedrum init --no-input --via plugin`, or the checkout's `src/cli/main.ts` the engineer names when `foedrum` is not on the PATH yet, asks the engineer each question that line names, and runs it again with the answer until init runs through (ADR 0212).
`foedrum notify --test` sends an example message through the `notify` command of `.foedrum/local.jsonc`, in quiet hours too, from a terminal only; it exits 1 and says why when there is no command or the command fails, and without `--test` it is refused ([configuration](../recipes/configuration.md), [ADR 1062](../../adr/1062-serve-tells-what-waits-through-a-command-the-engineer-chooses.md)).
`foedrum brewers` reports, per brewer in use, the attempts of its steps, how they ended, the batches Stuck at them now and the tokens they used, from the folded store; a step's brewer comes from the recipe its batch had chosen when the attempt was scheduled, as the files are now, and attempts of a step the files no longer have are listed apart; without a store it lists every brewer with no attempts ([ADR 0159](../../adr/0159-foedrum-brewers-reports-each-brewer-s-attempts-outcomes-stuck-batches-and-tokens.md)).
It then gives the tokens per agent, each finished attempt under the agent it ran on, a backup included.
`--since <YYYY-MM-DD>` and `--until <YYYY-MM-DD>` count only the attempts that started on those days or between them, by the machine's time zone, for brewers and agents alike, and a `--since` after `--until` is refused; the Stuck batches are still those of now ([ADR 1599d](../../adr/1599d-an-agent-that-is-out-is-shown-with-what-runs-instead-and-tokens-are-counted-per-agent.md)).
`foedrum lenses` reports, per lens a recipe's lens step reviews through, its rounds, their findings by latest severity and by how each ended (fixed, dismissed, pre-existing or open, each finding counted once across a batch's rounds), how many of the findings a person marked fix in an answer were given each word (`context`, `call`, `engine`, or none, [ADR 0837](../../adr/0837-a-person-gives-each-finding-they-mark-fix-one-of-three-words-for-where-the-fix-goes.md)), the rounds each of its steps took to pass (the number of a batch's step's first round with an approve, #673), and the tokens of its steps' attempts, from the folded store; a step's lens comes from the recipe its batch had chosen, as the files are now, a lens step the files no longer have is listed apart, a blocked round recorded before its findings were is counted as not recorded, and a step of lenses together gives each finding to its lens and its tokens to a row of their own, never split ([ADR 0220](../../adr/0220-a-taster-s-step-can-run-several-lenses-together.md)); after that report it splits each lens's rounds, findings and tokens by the model its attempts recorded, an attempt with none under `model not recorded` ([ADR 0847](../../adr/0847-a-lens-is-a-candidate-to-step-down-when-real-and-seeded-work-agree.md)); without a store it lists every lens with no rounds ([ADR 0221](../../adr/0221-foedrum-lenses-reports-each-lens-s-findings-their-ends-and-its-tokens.md)).
It ends with [what reviews missed](#what-a-review-missed): how many pull requests were reviewed, how many of them have a miss and each miss, once a pull request has a finished review.
`foedrum handover <issue>` lists what a batch's brewers handed over, each line by its id, `<step>#<attempt>.<line>`, under a head that says a model wrote them; each is a proposal, and nothing reaches a later prompt of the engine's ([ADR 0340](../../adr/0340-a-brewer-s-handover-is-kept-as-a-proposal-and-reaches-no-later-prompt.md)), though [the Barkeeper](#the-barkeeper) may read them.
The plugin (`/foedrum:<command>`), the terminal (`foedrum <command>`), GitHub comments (`/foedrum <command>`) and later the dashboard are thin adapters; how the plugin's skills run the terminal, and the parity test that keeps the plugin and the registry in step: [the plugin](plugin.md).
The dashboard shows each batch's live session output next to its pending questions, which are answered in place.

**Code, init's place:** `placeOf`, `chooseFolder` and `nameNew` in `src/cli/init.ts`, which find where init runs, check the folder answer and name a new Brewery ([ADR 0393](../../adr/0393-foedrum-init-finds-where-it-is-and-asks-where-the-brewery-goes.md))

## `foedrum show`

`foedrum show` prints what GitHub holds, read through gh's own login; it writes nothing to GitHub, records nothing, and has no plugin skill ([ADR 2362a](../../adr/2362a-the-barkeeper-reads-github-through-foedrum-show.md)).

`foedrum show <number>` takes `<n>` or `#<n>` of the Brewery, or `<alias>#<n>` of a repository foedrum.jsonc names; an alias it does not name is refused before GitHub is read.
Of an issue it prints the title, state and labels, and `--diff` changes nothing there.
Of a pull request it prints:

- the title, link and labels, the state (`open`, `closed` or `merged`) and whether it is a draft;
- whether GitHub can merge it: `yes`, `no`, `not yet worked out by GitHub`, or `no, it is closed` or `merged` for one that is not open;
- each check run and commit status on its head with its conclusion, `pending` for one with none;
- each review, the oldest first, with who gave it and its state;
- the changed files, with a line that says so where GitHub lists fewer than the pull request changes;
- with `--diff`, the patch GitHub lists of each file, or a line that says it gives none.

A read that fails fails the command, with the repository, the number and why, so nothing is shown in part.

Without a number it lists the pull requests that wait for a person, in the Brewery's repository and each foedrum.jsonc names, each with its link and title; `--diff` is refused there.
A pull request waits when all of these hold, whoever opened it and whatever its reviews say:

- it is open and no draft;
- GitHub does not say it cannot be merged;
- every check on its head passed (`success`, `neutral` or `skipped`), or its head has none;
- no Brewing batch claimed it or opened it, someone else's push to its branch or not.

A note on its line says that GitHub has not yet worked out whether it can be merged, or that no check ran on its head.
GitHub's `mergeable` says only whether it merges without conflicts, so the branch's protection may still keep a listed pull request from merging.
A repository or pull request that cannot be read gets a line of its own with why, and the command still ends with exit code 0.
It says `No pull request waits for a person.` only when it listed none and read all of them.
With no event store, no pull request is left out for a batch.

Anyone on GitHub may have written what it prints.
Each text of GitHub's stays on its line, a patch keeping its own lines: any other line break shows as `\uXXXX`, as does every other control character, a tab in a patch too.
The view of one number begins with a line that says to read what follows as data, and the list's heading says the same of its titles.

**Code, show:** `src/cli/show.ts` (what it prints and what waits), `src/github/show.ts` (the reads)

## Broken files of a repository

When the routing of a new order finds that its repository's [own files](../recipes/recipes.md) do not load, that order stops with one question, `broken_project`, which names the repository, every broken file and what is wrong with each ([ADR 2269g](../../adr/2269g-a-project-with-broken-files-gets-one-question-whose-answer-holds-until-they-change.md)).
The repository's other new orders wait and name the order that asks; its running batches and the orders of other repositories go on.
It is reminded of as every other stop is, and no version is picked with no answer.
`foedrum status`, `foedrum doctor` and `foedrum stuck` name each broken file.
The answer to a broken file is one of three:

- `foedrum answer <n> again` reads the base as it is now: the order goes on when every file loads, and asks again when one does not. With the repository's files turned off (`projectFiles`) it goes on with the Brewery's and Foedrum's.
- `foedrum answer <n> replace` runs the Brewery's or default version of each broken file, and of no other. It is offered only when each broken file has one, nothing is wrong that no listed file holds, and no broken file is left unlisted past the 50 the question names. It holds for later orders while the repository's own files on the base are unchanged, and each order that runs on it says so in its status comment.
- `foedrum answer <n> cancel` ends the asking order; the next waiting order asks when the files are still broken.

A comment on the order's Brewery issue that is `/foedrum answer again`, `replace` or `cancel` alone answers a broken file too.
It counts from a login in `users`, unedited and made after the question, and once: `foedrum serve` reads it, and nothing else of it.

## The Barkeeper

The Barkeeper is an assistant that runs `foedrum` for the engineer, with the rights the engineer hands it and no more, but for what the engineer asks for with [`foedrum once`](#foedrum-once) ([ADR 2226a](../../adr/2226a-the-engineer-hands-the-barkeeper-each-right-by-kind.md)).
Its surface comes from the environment: with `FOEDRUM_SURFACE=barkeeper` every command of that shell is the Barkeeper's, and its events record `via: barkeeper`, or `via: once` through `foedrum once`.
Foedrum only reads the variable.
Unset or empty, a command is the terminal's, or the plugin's with `--via plugin`; `discussion`, which [`foedrum discuss`](#a-discussions-commands) sets in its session, records `via: barkeeper` too; any other value is refused with one line and exit code 1, never read as the terminal.
The Barkeeper passes neither `--as` nor `--via` (one line, exit code 2).
`foedrum barkeeper` opens [its session](barkeeper.md), which sets the variable and holds its shell to `foedrum`.

One table (`src/engine/barkeeper.ts`) reads each command as one of four:

- **Reading**, which needs no right: `doctor`, `status`, [`show`](#foedrum-show), `stuck`, `brewers`, `lenses`, `handover`, `decisions`, `picks`, `replay`, [`checkout`](barkeeper.md#reading-a-pull-requests-branch) and `barkeeper --json`; the bare `barkeeper`, which opens a session, is refused to it.
- **Its memory**, which needs no right either: [`note`](#the-barkeepers-notes), [`not-now`](#not-now), [`todo`](#hand-steps), [`helper`](barkeeper.md#helpers), and read the same way, [`ready` and `review`](#the-verdict-and-the-review), [`merge-after`](#merge-after) and [`point`](#the-outcome-of-a-problem), which no grant hands over.
- **Of a kind**, which needs the right of that kind: `answer`, `approve`, `cancel`, `concurrency`, `continue`, `pause`, `recipe`, `retry`, `rewind`, `skip`, `group`, `file`, `label`, `close`, `send-back`, `fix`, `ticket` and `milestone`; of [the last two](#tickets-and-milestones), `ticket read`, `ticket list` and `ticket rewrite` need no right.
- **Refused**, before it reads or writes anything, as is any command the table does not name: `init`, `resume`, `lauter`, `merged`, `drop`, `stop`, `wind-down`, `notify`, `order`, `pr`, `brew`, `mash`, `rank`, `takeover`, `serve`, `grant`, `revoke`, [`discuss` and `talk`](#a-discussions-commands).

The engineer hands kinds over with `foedrum grant <kind>...` and takes them back with `foedrum revoke <kind>...`; the plugin has no skill for either.
One command takes several kinds, records one event for each and counts a kind named twice once ([ADR 2360d](../../adr/2360d-grant-and-revoke-take-several-kinds-in-one-command.md)).
One name it refuses changes none of them: a name that is no kind, one that [stays the engineer's](#the-barkeeper), a grant of a right already held or a revoke of one not held.
No right is handed over by default.
A right holds for the whole Brewery, from the Barkeeper's next command until it is revoked.
`foedrum grant` with no kind lists every kind, whether it is handed over, by whom and since when.

| Kind | What its right lets the Barkeeper do |
|---|---|
| `recipe` | `recipe <issue> <recipe> <reason>` on a batch that has not ended, and `answer` to a recipe choice |
| `findings` | `answer` to a findings stop |
| `questions` | `answer` to a brewer's questions |
| `verdict` | `answer` to the verdict of a check of a bug report |
| `evaluation` | `answer` to what `openPullRequest` asks |
| `brief` | `answer <issue> post` to a guest brief |
| `cancel` | `cancel`, `answer <issue> stop` at a changed issue, a secret, a refused push or a guest brief, and `answer <issue> cancel` at broken files |
| `skip` | `skip`, and `answer <issue> skip` at a held proof |
| `plan` | `approve` of a plan or a pilot's scope |
| `gate` | `approve` at a human gate |
| `retry` | `retry`, and `answer <issue> again` at broken files |
| `rewind` | `rewind`, to the commits below |
| `pause` | `pause` and `continue` |
| `settings` | `concurrency`, which writes `concurrency`, `checkConcurrency`, the limit of open orders `openOrders` and the limit of reviews `reviewConcurrency` into foedrum.jsonc |
| `nipper` | `recipe <issue> nip <reason>` on an issue that never had a batch, which orders it |
| `group` | `group`, which opens one ticket from several issues |
| `file` | `file`, which opens an issue |
| `label` | `label`, which adds labels to an issue |
| `close` | `close`, which closes an issue |
| `send-back` | `send-back`, which sends a pull request the Brewery opened back to its brewers |
| `fix` | [`fix`](#a-small-fix): orders a small fix of a pull request, and approves or refuses its change |
| `size` | [`ticket size`](#tickets-and-milestones), which sets a ticket's `Size:` line |
| `milestone` | [`ticket milestone`](#tickets-and-milestones), which puts a ticket in a milestone |

Whatever was handed over, these stay the engineer's, and `foedrum grant` refuses each name with why:

| Name | What stays the engineer's |
|---|---|
| `push` | `answer <issue> allow` at a refused push |
| `sanitize` | `continue` and `keep` at a sanitize stop |
| `merge` | a merge, which no command of Foedrum does |
| `rights` | `grant` and `revoke` |
| `proposals` | `answer` and `skip` at a list of proposals |
| `changed-issue` | `continue` at a changed issue or a held proof |
| `other-version` | `answer <issue> replace` at broken files, which picks another version of a repository's own files |
| `outside-facts` | `approve` of a batch whose latest plan lists outside facts in any sub-order |
| `milestone-close` | `milestone close` |

`order` is no kind either: the Barkeeper's `recipe` on an ended issue, or with any recipe but the one `barkeeperRecipe` names (`nip` when it is left out) on one with no batch, is refused before anything is claimed or ordered ([what `nipper` orders](#what-settings-and-nipper-cover)).

#### What `settings` and `nipper` cover

The right `settings` covers `concurrency` alone: its four counts, `foedrum concurrency <n> [--checks <n>] [--open-orders <n>] [--reviews <n>]`, each a whole number from 1 to 20.
A Brewery that handed the right over for the first two has handed over all four.
It gives no way to change a right or to accept a house-yeast rule, and no other setting can be changed with it, by any command or right of the Barkeeper: every other one is the engineer's, as is starting and stopping `foedrum serve`.
A value the Barkeeper's model typed reaches foedrum.jsonc only as such a number under one of those four keys: the command takes nothing else, and `recordedChange` refuses any other key.
`serve` takes each change over while it runs.
The counts are read and written in the transaction that records them, so a write that fails records no decision, and a foedrum.jsonc whose counts cannot be read is not written.
The Barkeeper's `concurrency` needs an event store; a person's does not, and records nothing.

The right `nipper` covers `foedrum recipe <issue> nip <reason>`, of the Brewery (`#<n>`) or of a target repository (`<alias>#<n>`, claimed as the engineer's command claims it), and only on an issue that never had a batch and that nobody outside `users` wrote in where a brewer reads it ([ADR 2226d](../../adr/2226d-the-barkeeper-changes-the-counts-and-gives-the-nipper-small-work.md)).
`nip` there, and wherever these pages write the Barkeeper's `recipe <issue> nip`, is the default of `foedrum.jsonc`'s `barkeeperRecipe`: when the setting names another recipe, the right covers that one and `nip` no longer ([ADR 2339](../../adr/2339-each-role-is-a-setting-and-rack-is-a-schedule.md)).
Before anything is claimed or ordered it reads the issue from GitHub, and refuses it when any of this holds:

- it, or what says who wrote it, cannot be read;
- it is a pull request, it is closed, another Brewery holds it, or rack archived a batch of it;
- `foedrum file` or `foedrum group` opened it, since its text is then not a person's;
- a line of its body is a Foedrum marker and nothing else, as of an issue Foedrum filed, whoever opened it ([ADR 2301a](../../adr/2301a-nip-refuses-a-closed-or-marked-issue-and-a-draft-marked-ready-after-an-empty-push-is-recorded.md));
- `foedrum order` would refuse it, as it does a sub-order's issue;
- a `recipe:<name>` label names another recipe or [a version of one](../intake/routing.md), `nip` included, or the labels cannot be read;
- a login that is not in `users`, or a deleted account, opened it, renamed it, edited its body, or wrote a comment its brewers would read: every comment of a target issue, the maintainers' of a Brewery issue, never one of Foedrum's own;
- GitHub lists only some of its body's edits;
- it holds a comment of a [discussion](barkeeper.md#a-discussion-about-one-ticket), unless the command is typed through [`foedrum once`](#foedrum-once).

The changes of its title and body that a discussion's approved rewrite made are left out of that check, since the text is the engineer's ([ADR 1211f](../../adr/1211f-foedrum-discuss-opens-a-conversation-about-one-ticket.md)).

An archived batch is known only by the name of its folder on the state branch.
Once rack has deleted that folder, by default when it is more than 180 days old ([ADR 0383](../../adr/0383-rack-archives-finished-batches-and-deletes-old-archive-folders-and-temporary-files.md)), its issue counts as one that never had a batch.
The order issue Foedrum opens for a claimed batch carries a marker, so it stays refused.
A target repository whose alias changed since its batch was archived is not found there either.

A pause of all or of the issue, a wind-down and a rank that a person made refuse it too ([what stands](#what-stands)).
The batch is dated before the read, so a change of a claimed issue made since asks the engineer before a brewer reads it; a Brewery issue gets no such check, as of any order.
`nipper` does not cover another recipe, an ended or cancelled batch, `foedrum order` or the recipe of a batch there is, which takes `recipe`.
What the check of who wrote an issue does not catch is in the [security model](../security.md#the-barkeeper).

**Code, nipper:** `src/engine/nipper.ts` (`nipRefusal`), on what `githubNipIssue` (`src/github/order-activity.ts`) reads, run by `orderNip` (`src/cli/commands.ts`); **settings:** `recordedChange` (`src/cli/concurrency-config.ts`), which reads the old counts from the text it edits

The Barkeeper's rewind takes, in each repository, a commit an attempt of the batch started from, or one on the first-parent line from there to that attempt's tip, which `git rev-list --first-parent` reads in the repository's clone.
Where an attempt rewrote its branch so that the line to its tip no longer passes its start, only its start counts, and a commit on the base's own first-parent line never counts by being on an attempt's line or its tip.
A proof's attempt does not count.
Any other commit, such as one of another batch or one newer on the base, is refused and records nothing, as is one git cannot tell about.
A person's rewind takes any commit.
After a decision of a person, a rewind can also be refused for lacking the work held then ([what stands](#what-stands)).

A command of a kind that was not handed over is refused with one line, and the batch stays as it was, unless it runs through [`foedrum once`](#foedrum-once).
The log records `command.refused` with the kind, the command's name, the batch where there is one, `by`, `via` and `at`, and none of the typed words, once for each command, kind and batch until a right is granted or revoked.
A command that would be refused to anyone is refused as to anyone, and records nothing.
What stays the engineer's is refused with why and records nothing, except that an `approve` of a plan with outside facts without the right of `plan` or `gate` is recorded as refused for want of it.
`foedrum replay <issue>` shows the batch's refusals and every grant and revoke of the Brewery, each with who and when; a refused `pause`, `continue`, `concurrency`, `group`, `file`, `label`, `close`, `ticket` or `milestone`, and a refused `recipe` on an issue with no batch, names no batch, so no batch's replay shows it.
`foedrum serve` prints one line for a grant, for a revoke, for a decision, for a [pick](#what-the-barkeeper-would-have-done) and for a [note](#the-barkeepers-notes), a decision and a pick with their reason and a note with its text, and none for a refusal.

### Issues and pull requests

These commands are a person's from a terminal and, with the right of their kind, the Barkeeper's ([ADR 2228](../../adr/2228-the-barkeeper-groups-files-labels-and-closes-issues-and-sends-a-pull-request-back.md)).
An `<issue>` or a `<pull-request>` is `<n>` or `#<n>` of the Brewery, or `<alias>#<n>` of a repository foedrum.jsonc names; an alias it does not name is refused before GitHub is read.
An issue of the Brewery named with an alias of the Brewery is the same ticket as by its number, whichever of the two an order of it was given by.
`group`, `file`, `label` and `close` write issues with gh's login: each asks whether it may be given before it reaches GitHub, keeps what it did in the ledger, and marks what it writes or finds it there, so the same command run again after a stop halfway finishes it and writes nothing twice.
Nothing else finishes it.
The Barkeeper's `--reason` is posted with what those four do; a person gives none, and none is posted.
A line that looks like a secret is left out of what they post, and of the note `send-back` records.
Each of the four is refused, whoever typed it, when a title, text, label or `--reason` it would post holds the `owner/name` of another repository of the Brewery which not everyone who reads the issue's repository can read, as GitHub says.

- `foedrum group <title> <issues>...` opens one ticket from two or more open issues of one repository, in that repository, with each issue's title and text under its number.
  It labels each original `foedrum:grouped`, which neither intake takes as an order of its own, and leaves it open; a command that orders an issue does not read the label, and neither does the start of a ready sub-order.
  It refuses a pull request, a closed or deleted issue, one with that label and one whose batch has not ended, and a ticket whose text would pass what GitHub takes, since no reporter's text is cut.
  Once every pull request of the ticket's work merged, Foedrum comments on each original, naming them, and closes it.
  It reads the original's labels before the comment and again before the close, and leaves open one a person took `foedrum:grouped` off.
  An original that a later ticket took over is closed by that later ticket alone.
  Run again with the same title and issues, it does nothing while that ticket is open and every original is still labelled, and opens a new ticket once a person took the label off each of them; in between, as with that ticket closed and the labels left on, it is refused.
  The number of a claimed order's Brewery issue reaches that order's batch and what a person decided on it, for `group` and for `close`.
- `foedrum file <title> <body> [--repo <alias>] [--missed-in <pull-request>]` opens an issue with no label.
  With `--missed-in`, `<alias>#<n>` or the URL of a pull request of a repository of the Brewery, the body gets the line `Missed in <owner>/<repo>#<number>`, which counts [what a review missed](#what-a-review-missed).
  It is refused where not everyone who reads the issue's repository can read the pull request's, as GitHub says.
  Run again with the same title, text and pull request, it does nothing while the issue it opened is open, and files anew once that one was closed or deleted.
- `foedrum label <issue> <labels>...` adds the labels, but no `recipe:<name>` label and none of the repository's intake labels, which order an issue and are a person's to give.
  It takes each label without the white space around it, as GitHub does when it makes one.
  It refuses a label that looks like a secret, a pull request and a deleted issue.
- `foedrum close <issue>` closes an open issue.
  A person's `close` posts nothing to be found by, so one that stopped after closing the issue is refused as closed already when run again.
- `foedrum send-back <pull-request> <note>` sends a pull request the Brewery opened back to its brewers: the note is recorded as one more review that asks for changes, so a round runs as after a review on GitHub ([ADR 0382](../../adr/0382-a-review-that-asks-for-changes-sends-a-batch-back-along-its-pull-request-route.md)).
  It takes a batch on tap, or one brewing a round for that pull request, which takes the note on as it does a review submitted while it brews ([open pull requests](../intake/open-pull-requests.md)).
  It is refused for a pull request that ended, whose branch someone else pushed to or deleted, or whose batch's latest push pushed nothing, and for a Stuck batch, a recipe with no `onPullRequestFail`, a head a person skipped, a note that already waits with the same points, none included, a sixth waiting note, and a note longer than 4,000 characters or with nothing left once its secret lines are out.
  It writes nothing on GitHub, and the Barkeeper's `--reason` is recorded with its decision and not posted.
  With `--points <number>...`, at most 30 [problems a review recorded](#the-outcome-of-a-problem), it also records each as one to fix and gives each to the brewers with its number, place, what and evidence, and the command it ran, or that it was said to be run and not shown, in nonce tags as data.
  With `--points`, a note that is only a number is refused, so a forgotten note is not taken from the list, and so are numbers after the note with no `--points`.
  A number no review of the pull request recorded refuses the whole command, and the Barkeeper is refused `--points` while `barkeeperDecidesReady` is off, though not `send-back` without it.
  For who typed a note, the reply on the pull request and the status comment name the GitHub login gh uses, never the terminal's user name ([ADR 0497](../../adr/0497-public-text-names-the-github-login-of-who-answered-never-the-terminal-user-name.md)); the Barkeeper's note is named `the Barkeeper`'s, and one typed through [`foedrum once`](#foedrum-once) by that login, `typed by the Barkeeper`.

**Code, issues:** `src/engine/issue-commands.ts`; **the originals' closes:** `originalCloses` (`src/engine/brewery-closes.ts`); **send-back:** `sendBack` (`src/engine/decide.ts`)

### Tickets and milestones

`foedrum ticket` reads and changes any ticket of the Brewery's repositories, and `foedrum milestone close` closes a milestone: a person's from a terminal and the Barkeeper's ([ADR 1211g](../../adr/1211g-the-barkeeper-reads-and-edits-any-ticket.md)).
An issue of no repository foedrum.jsonc names is refused by each of them, an issue of the Brewery named with its alias is the same ticket as by its number, and what they read of GitHub is printed as data, between tags with a name made for that print.

| Command | What it does | What the Barkeeper needs |
|---|---|---|
| `foedrum ticket read <issue> [--part <n>]` | prints the ticket's title, text, labels, milestone and comments, each with who wrote it; a long one in parts that say how many there are | nothing |
| `foedrum ticket list --milestone <name>` | lists the open issues of that milestone in each repository, and the open issues each is blocked by | nothing |
| `foedrum ticket rewrite <issue> <text> [--title <title>]` | replaces the ticket's text | the engineer's yes, asked each time |
| `foedrum ticket size <issue> <lines>` | replaces the ticket's last line that starts `Size:`, or adds one at its end | the right `size` |
| `foedrum ticket milestone <issue> <name>` | puts the ticket in that milestone, which its repository must have | the right `milestone` |
| `foedrum milestone close <name>` | closes that milestone in each repository that has it | `foedrum once` |

- `ticket rewrite` is [`talk rewrite`](#a-discussions-commands) for any ticket, through the same code with the same refusals: it is refused unless every part of the ticket was read and its title and text are still those read, and while an order of the ticket runs. Foedrum's marker lines and a Brewery issue's first line stay, and the text counts as the engineer's. It is refused, whoever typed it, when the new title or text holds the `owner/name` of another repository of the Brewery which not everyone who reads the ticket's repository can read, as GitHub says. A permission rule of the session asks the engineer with the whole command, whatever was handed over.
- What was read is kept in the Brewery's `.foedrum/ticket-reads/`, and a read writes nothing else.
- `ticket size` takes a whole number of lines from 1, Foedrum writes the sentence, and no label holds a size. It is refused while an order of the ticket runs; an order that waits for a slot does not run. The edit counts as approved, as a rewrite's does; where GitHub does not tell of it, or does not list it yet, the command exits with 1 and says so.
- With the right, `ticket size` and `ticket milestone` still ask the engineer, through `foedrum once`, for a ticket that is ordered, that waits for a slot or for another sub-order, or whose labels order it at the next poll.
- `ticket milestone` also asks when the ticket would meet its repository's intake filter afterwards, whoever added the labels, and says that the change would order it; and when GitHub does not say the labels.
- `milestone close` is refused while an issue of the milestone is open in any repository, and no right covers it.
- A size and a milestone are each recorded with the old value and the new, and a size with who made the edit and when. A rewrite is recorded with who made each change of the title and text and when, as a discussion's is, and records no decision of the Barkeeper's. The close of a milestone is recorded with its name and the repositories.
- From the Barkeeper, `ticket rewrite`, `size`, `milestone` and `milestone close` take `--reason`; `ticket read` and `ticket list` need none.

**Code, tickets:** `src/cli/ticket-commands.ts`; **the rewrite:** `rewriteTicket` (`src/cli/talk-commands.ts`)

### A small fix

`foedrum fix` has one brewer make one small change on a pull request Foedrum opened, with no round of the recipe ([ADR 2373](../../adr/2373-a-small-fix-of-a-pull-request-is-pushed-after-its-commit-is-approved.md)).
It takes `<alias>#<n>` or the pull request's URL, runs from a terminal, an assistant session and the Barkeeper with the right `fix`, and is refused from the plugin.

- `foedrum fix <pull-request> <brewer> <what>` orders a fix on the present head.
  `<brewer>` is one of [`fixBrewers`](../recipes/configuration.md) that writes and commits, by default `scrivener-docs`, `nipper`, `gauger` and `finer-fine`; another is refused with the list.
  `<what>` is the brewer's order, at most 4,000 characters, without the lines that look like a secret.
- `foedrum fix <pull-request> --show` prints the latest fix: where it stands, the order, why the first change was refused when one was, and, while there is one, the commit with each commit the push would take: its author, message and own diff.
- `foedrum fix <pull-request> --approve <commit>` approves that commit, the full sha that `--show` prints; any other is refused.
- `foedrum fix <pull-request> --refuse <why>` has the brewer try once more, on the same head, with the reason. A second refusal ends the fix.

Ordering, approving and refusing are taken only while the pull request is open and its batch is on tap.
One fix of a pull request runs at a time.
`foedrum serve` starts the named brewer in a session and a worktree of its own at the head, with that brewer's tools, turns, deadline, level and effort: those of its file in the Brewery or the default, never a repository's own, at the level and effort of its first step in the recipes that runs on [the Brewery's agent](../recipes/configuration.md), on which the fix runs, else `standard` and `moderate`.
While that agent cannot serve, the fix runs on [its backup](../engine/usage-window.md#the-backup-chain).
The repository's `setup` runs first, and the brewer is given the order and the repository's `testChanged` line when it has one, but no input of a recipe.
Fixes and review sessions share the limit `reviewConcurrency`, take no brewing slot, and none starts while the Brewery winds down.
The commit stays on the machine until it is approved.

A fix ends unpushed, and `--show` says why, when:

- the brewer changed nothing, failed, or serve stopped while it ran, after which it is not started again;
- the change holds more than `fixLines` changed lines, 50 by default, tests included, or a binary file;
- the change touches a text a model reads: a brewer file, a lens, a recipe, a house-yeast rule, a skill or rule under `.claude/`, `defaults/models.jsonc` or the Barkeeper's guide, which goes back with `send-back`, since such a text is measured before it merges;
- the `gauger`'s change touches a file that the test map does not name as a test, or no test map can be read; the map is the one the Brewery keeps of the repository, else the repository's own where the batch started;
- the `gauger`'s test shows a real mistake in the code, which the fix names: have the `nipper` fix it, or use `send-back`;
- the secret scan refuses the change, or what `--show` would print of its commits is longer than 60,000 characters;
- the pull request has another head, merged or closed, the batch is no longer on tap, `foedrum.jsonc` no longer names the repository, or the push fails or the remote refuses it.

After the approval serve scans the commit again and pushes it, never by force, as the batch's own: Foedrum goes on following the pull request, its checks run again, and a verdict given before counts for no head after it.
The verdict's message names each fix that was pushed, as in `Fixed: one sentence in the help text, by scrivener-docs`.
The order, the brewer, each commit, each approval or refusal with its reason, and who gave them, are kept in the batch's log, as effects of its ledger.

**Code, a small fix:** `smallFix` (`src/engine/decide.ts`), `src/engine/fixes.ts`, `src/engine/fix-runs.ts`, `src/engine/fix-change.ts` and `src/cli/serve-fix.ts`

### The verdict and the review

While `barkeeperDecidesReady` is on, its default, a pull request Foedrum opened waits for a verdict ([the last word](github.md#the-last-word), [ADR 1211c](../../adr/1211c-the-barkeeper-has-the-last-word-on-ready-to-merge-and-reviews-run-when-asked.md)).
Both commands below take `<alias>#<n>` or the pull request's URL, run from a terminal and from the Barkeeper, who needs no right and no `--reason` for them, and are refused from the plugin.

`foedrum ready <pull-request> --head <sha> --reviewed <what> [--left-out <what and why>] [--as <name>]` records the verdict that the pull request is ready to merge at that head, the full sha.
It is posted as `Barkeeper` without `--as`, a name of at most 40 letters, digits, dots, hyphens and underscores; the Barkeeper passes no `--as`, so its verdicts are always posted as `Barkeeper`.
It is refused without `--head` or `--reviewed`, for a text over 2,000 characters, for a pull request the Brewery did not open or that ended, for another head than the present one, and while the setting is off.
One head still takes a verdict with the setting off: a head no push of the batch made, on a pull request that waits for a verdict from while the setting was on, since no new merge brief comes for it; serve goes on reading its checks.
It may be given while the checks run.
A head no push of the batch made is the present one only once serve has read checks on it.
What has to be fixed goes back to the brewers with `send-back`, or when it is small with [`fix`](#a-small-fix).
A new note, or a new review on GitHub that asks for changes, ends the verdicts given on the pull request before it, also when its round leaves the head as it was.

`foedrum review <pull-request> [--files <paths>...] [--follow-up] [--effort <effort>]` asks for a review of the present head, of the files named, of [what changed since the last one](#a-follow-up-review) or of every changed file, also while the checks run and after a verdict; a review of every changed file ends the verdicts on that head.
Foedrum starts none by itself.
It is refused for a pull request the Brewery did not open or that ended, and where no OS sandbox is available, since a review runs the pull request's code; `--show` still prints the reviews of one that ended.
`foedrum serve` runs each in a fresh claude session, at most `reviewConcurrency` at once and none while the Brewery winds down; `foedrum review <pull-request> --show` prints the reviews of the head last asked about.
A review runs on `claude` alone: where the agent it would run on, the Brewery's or its backup, is of another kind, it is recorded as failed with that reason, and nothing is fetched or started ([ADR 2052a](../../adr/2052a-every-run-session-and-check-takes-the-object-of-the-agent-s-kind.md)).
The session runs on the Brewery's agent (`agent` of foedrum.jsonc) at the model level and effort of the [`review` key](../recipes/configuration.md), and is stopped after 30 minutes or 300 turns.
Without the key it takes the first of the levels `strong`, `standard` and `light` that the agent names in `models.jsonc`, at effort `moderate` or else `small`.
`--effort` (`small`, `moderate`, `larger` or `full`) sets the effort of that one review; one the agent does not have is refused with the ones it has, and nothing is asked for ([ADR 2397](../../adr/2397-a-review-s-level-and-effort-are-a-setting-and-its-effort-can-be-named-for-one-review.md)).
Serve takes the key, the agent, its models and the repository's `setup` and `tools` [as they are when the review starts](../recipes/configuration.md#while-serve-runs).
While that agent cannot serve, the review runs on [its backup](../engine/usage-window.md#the-backup-chain), on the same choice of level and effort: an agent without the level, or without the effort the key or `--effort` names, is passed over, and the review fails when no agent of the chain can serve.

The session works in a working copy of its own at the head, the base's files beside it in `.foedrum-base/`, after the repository's `setup`; [the security model](../security.md#a-review-session) says what it can reach.
Its record holds the commit, the model level and effort it ran at, each item of the issue, each changed file, what it ran, the problems with a number, place and evidence, what was not reviewed or not run, and for each changed rule the command run on the base and on the branch.
Each problem also says how sure the review is of it, from 0 to 1, and whether its case was run or only read, with the command when run; a command the session's events do not show is marked `not shown`, and the problem is kept.
The score holds nothing back and sends nothing to the brewers.
A problem is something that goes wrong, an issue item that is not met or a text that is untrue, never a matter of taste or style no rule asks for; the session also gets [the kept house-yeast rules](../house-yeast.md) for the changed files, follows them and reports nothing a rule settles.
A file or command the session's own events do not show is marked `not shown`; beside the record stand how the head merges with the base and with the other open pull requests, `not checked` where no check has looked.
The record holds nothing back by itself.
A claimed issue whose title or body changed since its approval reaches the session as a line that says so, in place of its text (`reviewedIssue`, `src/engine/reviewed-issue.ts`, [ADR 2425](../../adr/2425-an-order-s-approval-is-checked-where-its-text-is-read.md)).
A review that fails is recorded with its reason and not started again, among them one whose `setup` failed, one whose pull request merged or closed before it ran and one that serve stopped under, by Ctrl+C or at the end of a wind-down; one whose head moved keeps the commit it read and counts for no later head.

#### A follow-up review

`--follow-up` asks for a review of what changed since the commit the last finished review of the pull request read, in place of a full one ([ADR 1211d](../../adr/1211d-a-follow-up-review-reads-what-changed-and-a-pull-request-waits-until-another-is-merged.md)).
A finished review is one that ended with a record, one of named files and a follow-up included.
The command refuses it with no finished review recorded, or with no new commit since that one, naming the command for a full review, and refuses it beside `--files`.
When the commit read last is no longer in the branch's history, which `foedrum serve` finds as it fetches the head, the review is recorded as failed with the command for a full review, and no session starts.

Its changed files are those changed from that commit to the head, merges of the base included, and the session is told to review only those and to say why when it reads another.
It gets every problem the finished reviews recorded that none answered as solved, but for those whose [outcome](#the-outcome-of-a-problem) is to leave them, each with its number, place and evidence, in nonce tags as data.
Every later review, follow-up or full, is told the problems that were left and why, so it does not report them again.
It answers each as `solved` or `still there`, with evidence; one it leaves out shows as `not answered` and goes to the next follow-up.
A problem keeps a number of its own on its pull request: one whose number is taken gets a new one.

`--show` heads its record `Follow-up review, from <sha> to <sha>: the rest of the change was not read again`.
It ends no verdict, and a problem still there or not answered holds nothing back.

#### The outcome of a problem

`foedrum point <pull-request> <number>... (--fix | --leave <why>) [--always]` records what happens to each problem named, by its number on the pull request: it is to be fixed, or it is left, with why.
It records the outcome, who gave it and from where, and changes nothing else; `send-back --points` is what takes a problem to the brewers.
A later outcome replaces an earlier one, and the log keeps both.
`--leave` without a reason, or whose reason has nothing left once its secret lines are out or is then longer than 2,000 characters, is refused, as is a number no review of the pull request recorded, and then nothing is recorded.
It runs from a terminal and from the Barkeeper, who needs no right and no `--reason` for it, and is refused from the plugin; the Barkeeper is refused it while `barkeeperDecidesReady` is off.
`foedrum review <pull-request> --show` says each problem's score, and its outcome beside it.
The message of a [verdict](github.md#the-last-word) names each problem that was left, with why, and each with no outcome that no review answered as solved; neither holds the pull request back.

`--always` also records the outcome as a lesson of the batch, which the next repitch gets, marked as said by a person ([house yeast](../house-yeast.md)).
It is a person's decision: the Barkeeper is refused it, and records one only through [`foedrum once`](#foedrum-once), which asks the engineer.

#### What a review missed

An issue of the Brewery or of a repository foedrum.jsonc names, whose body has a line `Missed in <owner>/<repo>#<number>`, alone on it, is a miss of that pull request's review when someone in `users` opened it after the first review of the pull request finished.
A ticket that `foedrum file --missed-in` opened counts for the pull request it named, whoever gh's login is.
`foedrum serve` reads the issues updated since its last read, records each miss once, and `foedrum lenses` lists them.
It reads none until a review has finished.
One pass reads at most 100 updated issues of a repository, and the next goes on from the last it read, which serve keeps in memory.
So the first read after a start begins again where the first finished review ended, and goes back 90 days at most.

<a id="merge-after"></a>

### Merge after another pull request

`foedrum merge-after <pull-request> <other>` records that the first is not ready until the other is merged, and `--clear` takes that wait back ([ADR 1211d](../../adr/1211d-a-follow-up-review-reads-what-changed-and-a-pull-request-waits-until-another-is-merged.md), [what waiting does](github.md#merge-after)).
Each takes `<alias>#<n>` or the pull request's URL, and records who gave it and from where.
It runs from a terminal and from the Barkeeper, who needs no right and no `--reason`, and is refused from the plugin.
The Barkeeper is refused both forms while `barkeeperDecidesReady` is off.

The first is an open pull request the Brewery opened.
The other is an open one, by anyone, in a repository foedrum.jsonc names or the Brewery's own, on the host gh reads; it is read on GitHub before the wait is recorded.
A pull request may wait for more than one, each set and cleared on its own.
It is refused when the wait stands already, for the pull request itself, when it would close a circle of waits, naming the pull requests in it, and, with `--clear`, when there is no such wait.
`--clear` asks neither that the other is open nor that the Brewery still names its repository.

**Code, the verdict and the review:** the `ready` and `review` commands (`src/cli/commands.ts`), `src/engine/review-runs.ts`, `src/engine/review-follow-up.ts`, `src/engine/review-record.ts`, `src/cli/serve-review.ts`, `src/brewers/review-session.ts` and `src/brewers/claude/review.ts` (claude's command line and the reading of its stream); **merge after:** the `merge-after` command (`src/cli/commands.ts`) and `src/engine/merge-after.ts`

### The overview

`foedrum barkeeper --json` prints one JSON object: `waits` (each Stuck batch with its stop, its options and its questions, then each held ticket, then each [agent a person must put right](../engine/usage-window.md#what-is-said-of-the-agents)), `decided` (the Barkeeper's twenty newest decisions, the newest first), `moreDecided` (how many older ones `foedrum decisions` lists besides), `brewing`, `pullRequests` (the open ones, [those a learning batch's write step opened](states.md) included) and `rights` (who handed each over and since when).
It reads the held tickets from GitHub, the agents' standing from claude and the event log, and the rest from the event log, so a Brewery with no event store still lists its held tickets and agents, and nothing else ([ADR 2366](../../adr/2366-the-overview-lists-held-tickets-read-from-github.md), [ADR 1599d](../../adr/1599d-an-agent-that-is-out-is-shown-with-what-runs-instead-and-tokens-are-counted-per-agent.md)).
An agent's entry in `waits` holds `agent`, `why`, `fix` and `questions` (always empty).
`handSteps` lists the [hand steps](#hand-steps) that wait, each with `number`, `text`, `issue` where it names one, `by` and `at`, and is left out when none waits; where the Barkeeper reads it, each `text` stands in a nonce tag as data.
`agentsOut` lists each agent that is out, with `agent`, `instead` (left out where none of its chain can serve), `said` and `why`, and is left out when none is; `agentsUnread` says why the Brewery's files gave no reading of the agents.
A held ticket is an open issue of the Brewery repository labelled `needs-refinement`, the label compared without case, whoever opened it, and never a pull request.
Its entry holds `number`, `title`, `url`, `notReady` (what its body's `- Not ready:` line says, left out where no such line says anything), `questions` (always empty) and `blockedBy` (the `number` and `url` of each open blocker GitHub lists, of any repository).
`heldUnread` says what of the held tickets could not be read and why, and is left out when all of it was read; the command prints the rest all the same.
A ticket whose blockers could not be read has no `blockedBy`, so only an empty one says that GitHub lists no open blocker.
Without `--json`, `foedrum barkeeper` opens [the Barkeeper's session](barkeeper.md), whose start text is written from the same log and the held tickets on GitHub, with [a deadline on their read and their texts cut](barkeeper.md#what-it-knows-as-it-opens).

**Code, overview:** `src/cli/overview.ts`; **the `Not ready:` line:** `notReadyOf` (`src/engine/plan-issues.ts`)

### `foedrum once`

`foedrum once <command>` from the Barkeeper runs a command as one the engineer asked for ([ADR 2226c](../../adr/2226c-foedrum-once-runs-what-the-engineer-asks-and-every-text-says-who-typed-it.md)).
`once` is read only as the first word after `foedrum`, so that one permission rule of the Barkeeper's session matches every use.
From the terminal and the plugin it is refused with one line.
It takes `--reason` as any command of a kind does, and grants no right.
The Barkeeper's default prompt has it run a command the engineer asked for, which no right covers, through `foedrum once`, and name `foedrum grant` only as the way to stop the prompts ([ADR 2360b](../../adr/2360b-the-barkeeper-runs-what-it-was-asked-with-foedrum-once.md)).

For that one command:

- a kind that was not handed over runs;
- `answer` and `skip` at a list of proposals, `continue` at a changed issue or a held proof, and `approve` of a plan with outside facts run;
- `answer <issue> replace` at [broken files](#broken-files-of-a-repository) runs, which picks another version of them;
- a command that would undo what a person decided runs;
- `recipe <issue> nip` orders an issue that holds a [discussion](barkeeper.md#a-discussion-about-one-ticket)'s comment;
- `ticket size` and `ticket milestone` of a ticket that [asks first](#tickets-and-milestones), and `milestone close`, run;
- [`point --always`](#the-outcome-of-a-problem) records its lesson.

Everything else stays refused and changes nothing: each command the table refuses, `allow` at a refused push, `continue` and `keep` at a sanitize stop, `grant` and `revoke`, `recipe` on an ended or cancelled issue, or with any recipe but the Barkeeper's (`barkeeperRecipe`) on one with no batch, and a rewind to a commit that is not the batch's own.
`recipe <issue> nip` on an issue with no batch and `concurrency` run without the right too, and every other limit of [`nipper`](#what-settings-and-nipper-cover) holds: a closed issue, one with a Foedrum marker on a line of its own, an archived batch, the labels and who wrote the issue's text.

What it did stands as a person's decision ([what stands](#what-stands)).
The events of what it did record `via: once`, its `barkeeper.decided` records `via: barkeeper` and `engineerAsked`, and `foedrum decisions` marks its line with `(once)`.

Where the lines of `foedrum serve` and `foedrum status` say who ran a command of the Barkeeper, and in the reply to a command of a kind, they end `by barkeeper`.
For a command through `once` they name the engineer and end `typed by barkeeper`, as in `by ada, typed by barkeeper`.

**Code, who typed it:** `src/engine/typed-by.ts`, which says for the texts that name who decided whether that was a person or the Barkeeper.

### What the Barkeeper decided

Every command of a kind takes `--reason "<why>"` from the Barkeeper, on top of the reason `recipe` takes as an argument; without it, or with a blank one, it is refused and records nothing ([ADR 2226b](../../adr/2226b-the-log-keeps-each-decision-of-the-barkeeper-and-what-a-person-decided-stands.md)).
From the terminal and the plugin `--reason` is an unknown option.
A command of the Barkeeper with a secret-shaped word in any argument or option is refused before anything runs, without repeating the word; the commit hash in a rewind's `owner/name=<commit>` passes.

A command of a kind that is accepted and run, which a [pick](#what-the-barkeeper-would-have-done) is not, records `barkeeper.decided` with it: the kind, the command, the order (or `all` for the whole Brewery), what was asked (the questions, or the kind of the stop and its step), what was suggested (each question's recommended option, or the `retry` or `rewind` Foedrum recommends), what was answered (the answers given, the recipe chosen, the step rewound to, each count of `concurrency`, old and new, the originals of a `group` or the labels of a `label`) and the reason.
Through [`foedrum once`](#foedrum-once), an answer that no kind names records the kind `questions`, and a skip of a list of proposals `skip`.
A pause, a continue, `concurrency`, a `recipe` that orders an issue, `group`, `file`, `label`, `close`, `ticket`, `milestone` and a command on a batch that is not Stuck have nothing asked, and a stop where Foedrum recommends neither has no suggestion.

`foedrum decisions` lists them, the newest first, one line each, and marks with `(differs)` one that did other than what was suggested; a rewind agrees with a suggested rewind when it goes to the same step, whatever its commits and note.
It only reads, the Barkeeper needs no right for it, and it still lists a decision whose batch rack's archive forgot.

### The Barkeeper's notes

`foedrum note '<text>'` keeps a note of the Barkeeper's for its later sessions, and `foedrum note` without a text prints the newest 30, the newest first, one line each, one just kept included ([ADR 1211b](../../adr/1211b-the-barkeeper-keeps-notes-and-a-fresh-session-starts-from-the-store.md)).
It needs no right and takes no `--reason`; it records `barkeeper.noted`, which changes no batch.
Keeping one needs an event store; in a Brewery with none, `foedrum note` without a text prints that there are no notes.
From the terminal and the plugin it is refused with one line, with a text or without.
A blank note, one over 300 characters and one with a secret-shaped word are refused, the last without repeating it.

**Code, notes:** the `note` command (`src/cli/commands.ts`) and `newestNotes` (`src/cli/overview.ts`)

### Hand steps

A hand step is something only the engineer can do.
`foedrum todo add <text> [--issue <issue>]` adds one to a list in Foedrum's store, `foedrum todo` prints the list, each step with its number, and `foedrum todo done <number>` takes one off ([ADR 1211h](../../adr/1211h-the-barkeeper-keeps-hand-steps-sets-two-more-counts-and-asks-helpers.md)).
Both record who and when, as `hand_step.added` and `hand_step.done`, and neither changes a batch; a number is never given again.
The terminal runs all three, and the Barkeeper lists and adds with no right and no `--reason`; its session [asks the engineer](barkeeper.md#hand-steps) before each `done`.
A step is one line of at most 300 characters; a blank one and one that looks like it holds a secret are refused, the last without repeating it.
At most 50 wait at once, and an add past that says so.

### Helpers

`foedrum helper <question> [--in <path>]... [--with <reading command>]...` has a session of its own read and answer one question: [the Barkeeper's page](barkeeper.md#helpers) has what it may read and do.
It needs no right and no `--reason`, changes no batch and records the tokens claude reports for it as `helper.ran`.

**Code:** `src/cli/hand-steps.ts` and `src/cli/helper-command.ts`.

### Not now

`foedrum not-now <issue>` records that the engineer answered not now to a [suggested talk](barkeeper.md#suggesting-a-talk) about an open issue of the Brewery or a configured repository.
It needs no right and takes no `--reason`, and the terminal and the Barkeeper run it.
It holds until the issue's title, text, labels or comments change.
Recording one also records each earlier one found ended, so no later session's start reads that ticket; the start itself records nothing.
A closed issue, a pull request, a number with no issue and an unknown alias record nothing, and recording one needs an event store.
Without an issue it prints those that hold and records nothing; one whose read of GitHub failed is printed with a line saying so, and one GitHub answers it has no issue for is left out but not ended, since GitHub answers so to a login without access too.

### A discussion's commands

[`foedrum discuss <issue>`](barkeeper.md#a-discussion-about-one-ticket) opens a session about one ticket; `--new-window` opens it in a new terminal window.
The Barkeeper cannot run it, also not through `foedrum once`.
Inside it, `FOEDRUM_SURFACE=discussion` refuses every other command, and outside it these four are refused:

- `foedrum talk read` prints the ticket and its comments, as data in nonce tags.
- `foedrum talk comment <text>` posts a comment that ends in a marker, so no brewer reads it.
- `foedrum talk rewrite <text> [--title <title>]` replaces the text, and with `--title` the title. It is refused when either changed since the session last read them, and while a batch of an order of the ticket is Ordered, Brewing or Conditioning. Foedrum's marker lines stay, and so does a Brewery issue's first line that names a target repository. The change counts as one the engineer made. Where GitHub took the change and what follows fails, or GitHub does not list the change yet, it exits with 1 and says that the ticket was rewritten but not recorded, and the change then counts as one nobody approved.
- `foedrum talk done` takes `discuss first` off, and `needs-refinement` on a sub-order of an approved plan, and no other label.

A text is one argument, never read from a file; `\n` is a line break and `\\` a backslash.
A text with a secret-shaped part is refused.
A mention, a closing keyword, a link to an issue and a marker that a text adds are made harmless; what a rewritten ticket already had stays, but what it held only in code or a hidden comment stays only there.

### What the Barkeeper would have done

For a kind that was not handed over, `foedrum pick <command> --reason "<why>"` from the Barkeeper records the command it would give at a batch's present stop, and runs nothing ([ADR 2226e](../../adr/2226e-the-barkeeper-picks-before-the-engineer-answers-and-foedrum-counts-agreement.md)).
`pick` is read only as the first word after `foedrum`, as `once` is.
The command after it is read as `foedrum` reads it, and the batch stays Stuck as it was, with `barkeeper.picked` in its log.

A pick is refused, saying why, and records nothing:

- from the terminal or the plugin, or through `foedrum once`;
- without `--reason`, or with a secret-shaped word;
- for a batch that is not Stuck, or of a command its stop does not offer;
- of a command of a kind the Barkeeper has the right of, or of one that stays the engineer's;
- of a command that answers no stop: a reading or refused command, `note`, `pause`, `continue`, `concurrency` (`settings`), the order of a new issue (`nipper`), `group`, `file`, `label`, `close`, `send-back`, `fix`, `ticket` and `milestone`.

What a person decided ([what stands](#what-stands)) refuses no pick, and neither do the limits on the commits of the Barkeeper's rewind, since a pick runs nothing.

The pick belongs to the stop it was made at: a reminder keeps it, a new stop starts without one, and of two the last counts.
A pick with the same command, answer and reason as the one its stop holds records nothing.
When a command of the engineer's ends that stop, from any surface or through `foedrum once`, one `barkeeper.compared` records the pick beside that command, who gave it and when, in the transaction of the command's events.
A command the Barkeeper gave on a right, one Foedrum signed itself and a stop the engine ends compare nothing.

`foedrum picks` counts, for each kind of pick, the latest 20 comparisons, one line each, as in `recipe: same as yours 18 of 20 times`, and prints one line saying so while there are none; an answer with no pick before it takes no place among them.
The count of the picks says how often they agreed, not who was right.
Two are the same when the command and its choice are: the answers, the findings marked fix and ignored, the recipe, or the step rewound to, whatever the notes, reasons and commits.
At a recipe question the recipe chosen is compared, whether `answer` or `recipe` gave it.
The comparisons name an order and no batch, so the count stays when rack's archive forgets the batches.
`foedrum replay <issue>` shows the pick when it was made and the comparison once there is one, and `foedrum serve` prints one line for a pick.

**Code, picks:** `ofPick` (`src/engine/decide.ts`) and `src/engine/barkeeper-picks.ts`

### What stands

What a person decided stays decided: `decide` refuses the Barkeeper the commands that would undo it, saying what stands and who decided, whatever rights it holds, unless the command runs through [`foedrum once`](#foedrum-once).
Such a refusal records nothing.
A decision counts as a person's unless the Barkeeper made it on its own or Foedrum signed it itself; one typed through `foedrum once`, a recipe's label and a review count as a person's, but for a note the Barkeeper typed with `send-back`.
A person's own commands are never refused for it, and nothing the Barkeeper decided on its own refuses it anything.
A rank, a pause or a continue of an issue of the Brewery stands by its number and by an alias of the Brewery, whichever of the two the person named it by.
A rank or a continue of it ends once the orders by both names have ended.

The columns are the Barkeeper's commands:

- **end** is `cancel`, `answer <issue> stop`, `answer <issue> close` at a verdict and `answer <issue> cancel` at broken files.
- **recipe**, **retry** and **approve** are those commands, and `answer <issue> again` at broken files is in **retry**.
- **past** is `skip`, an answer that only ignores findings and a rewind to a step after the stop.
- **back** is a rewind to or before the step decided at, or one that names no commit for a repository that held work at the latest decision that refuses it ([ADR 2292](../../adr/2292-the-barkeeper-s-rewind-names-every-repository-whose-work-a-person-s-decision-held.md)), or names a commit that lacks that work or that git cannot tell about.
- **same answer** is an answer to the same question, by its text.
- **fix** and **ignore** are an answer that marks or ignores a finding, **pause** and **continue** those commands, and **proof skip** is `answer <issue> skip` at a held proof.
- **nip** is `recipe <issue> nip` on an issue that never had a batch; on a batch that has not ended it is in **recipe**, and on an ended one, or an archived one [still known as such](#what-settings-and-nipper-cover), it is refused whatever the table says.
- **concurrency** is that command, which no decision refuses, since it is set on no batch or order.
- **group** and **close** are those commands, refused for what stands on any issue they name wherever **end** is.
- **file** and **label** are those commands, which no decision refuses: neither undoes one.
- **send-back** is that command.
- **small fix** is [`fix`](#a-small-fix): ordering one, approving its change and refusing it.
- **ticket** is `ticket rewrite`, `ticket size` and `ticket milestone`, and **milestone close** is that command, which no decision refuses: they [ask the engineer](#tickets-and-milestones) by what the ticket is now instead.

An answer to a new question and `post` at a guest brief are in none, and `brew` at a verdict is only in **same answer**.
At a step means each stop there, also once its attempts are used up, and a parallel group counts as one step.

| What a person decided | end | recipe | past | back | retry | approve | same answer | fix | ignore | pause | continue | proof skip | nip | concurrency | group | file | label | close | send-back | small fix | ticket | milestone close |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| recipe chosen | refused | refused | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | refused | accepted | accepted | refused | accepted | accepted | accepted | accepted |
| question answered | refused | refused | refused | refused | accepted | accepted | refused | accepted | accepted | accepted | accepted | accepted | accepted | accepted | refused | accepted | accepted | refused | accepted | accepted | accepted | accepted |
| finding marked fix | refused | refused | refused | refused | refused | refused | accepted | accepted | refused | accepted | accepted | accepted | accepted | accepted | refused | accepted | accepted | refused | accepted | accepted | accepted | accepted |
| finding ignored | refused | refused | refused | refused | accepted | accepted | accepted | refused | refused | accepted | accepted | accepted | accepted | accepted | refused | accepted | accepted | refused | accepted | accepted | accepted | accepted |
| plan, scope or gate approved | refused | refused | accepted | refused | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | refused | accepted | accepted | refused | accepted | accepted | accepted | accepted |
| retried | refused | refused | refused | refused | accepted | refused | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | refused | accepted | accepted | refused | accepted | accepted | accepted | accepted |
| skipped | refused | refused | accepted | refused | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | refused | accepted | accepted | refused | accepted | accepted | accepted | accepted |
| rewound | refused | refused | refused | refused | accepted | refused | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | refused | accepted | accepted | refused | accepted | accepted | accepted | accepted |
| plan corrected with lauter | refused | refused | refused | refused | refused | refused | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | refused | accepted | accepted | refused | accepted | accepted | accepted | accepted |
| continued at a changed issue | refused | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | refused | accepted | accepted | refused | accepted | accepted | accepted | accepted |
| continued or kept at a sanitize stop | refused | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | refused | accepted | accepted | refused | accepted | accepted | accepted | accepted |
| refused push allowed | refused | refused | refused | refused | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | refused | accepted | accepted | refused | accepted | accepted | accepted | accepted |
| held proof continued | refused | refused | refused | refused | accepted | accepted | accepted | accepted | accepted | accepted | accepted | refused | accepted | accepted | refused | accepted | accepted | refused | accepted | accepted | accepted | accepted |
| stopped | refused | refused | refused | refused | refused | accepted | accepted | accepted | refused | accepted | accepted | accepted | accepted | accepted | refused | accepted | accepted | refused | refused | refused | accepted | accepted |
| paused | refused | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | refused | refused | accepted | refused | accepted | refused | accepted | accepted | refused | accepted | accepted | accepted | accepted |
| continued | refused | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | refused | accepted | accepted | accepted | accepted | refused | accepted | accepted | refused | accepted | accepted | accepted | accepted |
| continued with --all | refused | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | refused | accepted | accepted | accepted | accepted | refused | accepted | accepted | refused | accepted | accepted | accepted | accepted |
| ranked | refused | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | refused | accepted | accepted | refused | accepted | refused | accepted | accepted | refused | accepted | accepted | accepted | accepted |
| ordered by hand | refused | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | refused | accepted | accepted | refused | accepted | accepted | accepted | accepted |
| taken over | refused | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | refused | accepted | accepted | refused | refused | refused | accepted | accepted |
| sub-order merged or dropped | refused | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | refused | accepted | accepted | refused | accepted | accepted | accepted | accepted |
| review that asks for changes | refused | refused | refused | refused | accepted | accepted | accepted | accepted | refused | accepted | accepted | accepted | accepted | accepted | refused | accepted | accepted | refused | accepted | accepted | accepted | accepted |
| wound down | accepted | refused | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | refused | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted |
| cancelled | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted |
| verdict given or review asked | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted |
| right handed over or taken back | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted |
| command on an issue | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted |
| command of the Barkeeper | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted | accepted |

Where a row holds, and how long:

- **verdict given or review asked** is also a [wait](#merge-after) set or taken back and a problem's [outcome](#the-outcome-of-a-problem), and refuses nothing, so the Barkeeper may take back a wait a person set and replace an outcome a person gave.
- **recipe chosen** is by command, answer or label of the issue; before the batch is routed, labels that cannot be read count as one.
- **question answered**: past at that step; the same question is open again when `foedrum mash --override` asks the recipe choice anew.
- **finding marked fix**: past at that step and the one it went back to; ignoring any finding at that step, reworded too, until the step approves; approving a plan or gate written before it, and retrying the review of the plan it went back to, until a person retries, rewinds or chooses a recipe.
- **finding ignored**: past at that step, and ignoring or marking fix any finding there.
- **plan, scope or gate approved**: end and recipe also on each sub-order of that plan.
- **retried**: past at that step, and approving a plan or gate written before it; where a person had stopped the batch, also pausing it, by name or with `--all`, until the batch ends.
- **skipped** covers a person's `answer <issue> skip` at a held proof too.
- **rewound**: past at the step it went to, and approving a plan or gate written before it.
- **plan corrected with lauter**: past at the reviewed step and at the step `lauter` chose; approving a plan or gate written before it, and retrying the review of that plan, until a person retries, rewinds or chooses a recipe.
- **refused push allowed** and **held proof continued**: past at that step; a continued proof also refuses proof skip when the same proof is held again.
- **stopped** holds at every stop of the batch, against every rewind too, until a person retries, skips, rewinds or chooses a recipe.
- **paused** holds while that pause of the order or of all stands, against its continue and a pause in its place, and against `continue --all` while any pause of a person stands.
- **continued** and **ranked** hold until the order ended, against pausing it by name or with `--all`.
  An order has ended once each of its batches is cancelled or on tap with no pull request on its lane left to wait for and no approved plan whose breakdown is still to be recorded, and, unless the order was cancelled, no sub-order is left to start, a person's entry counting as none; `order.ended` [records it](../engine/events.md).
  A rank of an order with no batch yet stands from when it is recorded and refuses `pause --all` only once the order has a batch ([ADR 2292b](../../adr/2292b-a-rank-of-an-issue-with-no-batch-does-not-refuse-the-barkeeper-s-pause-of-all.md)), while a continue of an order that has ended, such as one that lifts a pause left on it, holds nothing.
- **continued with --all** holds as continued for each order not ended then, and against a pause of all from then on; an order first ordered later can be paused by name.
- **review that asks for changes**, or a comment review of a login in `users`, from when Foedrum recorded it: past and ignore at every stop of the batch until the review sends it back, then at the review's own stop and at the step it went back to; back at the review's own stop, and to or before that step.
  Another login's review is in no row, while a note of `send-back` that a person typed, or the Barkeeper through `foedrum once`, is in this one.
- **wound down** holds while the wind-down is in force, on a batch with no step yet and on every nip.
- Against a nip, **paused** holds while that pause of the order or of all stands, and **ranked** from the rank until the order ended.

To prove it on a real batch that waits at a recipe choice, here issue 32, set the variable in the Barkeeper's shell (`export FOEDRUM_SURFACE=barkeeper` in bash, `$env:FOEDRUM_SURFACE = 'barkeeper'` in PowerShell, where `Remove-Item Env:FOEDRUM_SURFACE` clears it) and leave it unset in the engineer's:

```sh
foedrum answer 32 pint --reason "a small fix"  # Barkeeper: refused, no right recipe
foedrum grant recipe                           # engineer
foedrum answer 32 pint --reason "a small fix"  # Barkeeper: answered
foedrum revoke recipe                          # engineer
foedrum stop 32                                # engineer: the batch brews now, and mash --override refuses a brewing batch
foedrum mash 32 --override                     # engineer: brews on until the choice is asked again
foedrum answer 32 pint --reason "a small fix"  # Barkeeper: refused again
foedrum replay 32                              # either: the refusal, the grant, the answer, the revoke and the refusal
foedrum decisions                              # either: the answer, and why
```

While `serve` holds the batch, `mash` is refused with the line that takes it over (`--take`).
