# 2024. Serve's separator tells how to stop serve and how to leave it running inside tmux

Date: 2026-12-19 · Status: Accepted · Extends the separator row above serve's live lines (#2007) with a hint inside tmux

## Context
Serve now runs inside tmux on a remote box.
Someone who looks at the window cannot tell how to leave it without stopping serve: Ctrl+C stops it, and tmux's detach keys leave it running.
The separator row above the live lines is already part of their frame, is drawn again on a resize, and never reaches the day log, so it is the place that shows only while the lines do (#2024).

## Decision
- **Inside tmux** (the `TMUX` environment variable of serve's process is set) the separator carries `── Ctrl+C stops serve · Ctrl+B D leaves it running ──`: the words centred in the rule, at the separator's width, which is the width less one as before, with the extra character of an odd remainder on the right.
- **The prefix is tmux's own.** At its start, and only inside tmux, serve reads it once with `tmux show -gv prefix` through the process runner: an argument array, no shell, a short deadline of 2 s. `C-<letter>` is turned into `Ctrl+<LETTER>` (`C-a` becomes `Ctrl+A`). A failed read, a timeout, or any other answer gives `Ctrl+B`, tmux's default. It is never read again while serve runs.
- **Outside tmux** the separator is the plain rule, as before: only Ctrl+C would be true there, and it tells a person nothing new.
- **Too narrow:** when the words with a space and at least two rule characters on each side do not fit in the width, the separator is the plain rule. A resize draws it again at the new width, with the hint or without.
- **Where the rule is `-`** (the moving mark is ASCII) the hint's rule is `-` and its `·` becomes `-`, since a terminal that cannot show `─` may not show `·` either.
- **Unchanged:** the hint is never in the day log, never off a terminal, and part of the live lines' frame: it shows only while they do and takes one row of the height.
- **The decision is pure.** The hint text from the prefix, and the separator from the marks, the width and the hint, are plain functions in `src/cli/live-terminal.ts`; serve only reads `TMUX`, runs the one tmux read and passes the hint in.

## Consequences
- A person who attaches to the window sees how to leave serve running without reading its documentation.
- A tmux with another prefix is named right, and a tmux serve cannot ask names the default.
- Serve starts one process, `tmux`, at its start inside tmux, and none elsewhere.
- A prefix changed while serve runs is not followed: the hint shows the prefix at serve's start.

## Alternatives considered
- **A hint outside tmux too.** Only `Ctrl+C stops serve` would be true, and a person knows it already.
- **Reading the prefix on every redraw.** It starts a process for each frame, for a key that rarely changes.
- **Parsing every tmux key name** (`M-`, `C-Space`, a chord). The words of the hint are for the usual `C-<letter>`; anything else takes the default rather than a wrong key.
