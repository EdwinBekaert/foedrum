# 0498. `git commit` reads its message from no file: `--file` and `--template` are denied

Date: 2026-11-30 · Status: Accepted · Amends [0487](0487-a-committing-brewer-may-git-restore-and-its-pathspec-from-file-is-denied.md) (the deny rules the settings schema requires also gain, for each shell with a rule that may start `git commit`, the denies of its `-F`/`--file` and `-t`/`--template`)

## Context
[ADR 0487](0487-a-committing-brewer-may-git-restore-and-its-pathspec-from-file-is-denied.md) denied `--pathspec-from-file` of `git add`, `git rm`, `git commit` and `git restore`, because it reads a file the brewer names, outside the worktree too. `git commit` has two more options of that kind, still allowed by `Bash(git commit *)`: `-F <file>` / `--file=<file>` reads the commit message from any file, and `-t <file>` / `--template=<file>` reads a template from any file. The file's text lands in a commit message the engine pushes once its secret scan passes. The consultant found them in the read of #1295.

## Decision
- **`alwaysDenied` adds the denies of `git commit`'s `--file` and `--template`**, for each shell with a rule that may start `git commit` (the rule of ADR 0487: `Bash(git commit *)` and its other spellings, and PowerShell's), and the settings schema refuses settings without them. Like the deny of ADR 0487 they start with a star, so the program word may carry a folder or an extension. A brewer writes its message with `-m`, which the engine's rules already tell it; `-F -` (stdin) is denied with the rest.
- **Each spelling git reads is denied.** `-F` and `--file` (`-F msg.txt`, `-Fmsg.txt`, a cluster such as `-aF msg.txt`, `--file=msg.txt`, `--file msg.txt`, and the abbreviations `--fil` and `--fi`), `-t` and `--template` (`-t tpl.txt`, `-ttpl.txt`, a cluster such as `-at tpl.txt`, and the abbreviations `--tem` and longer, `--te`). `--fi`, `--fil` and `--te` are prefixes of `--fixup`, `--filter` and `--test` in a message too, so the deny takes each only with the `=` or the space that follows an option, while `--file` and `--tem` are denied with anything after them; `--fixup=<commit>` stays allowed, and so do `-C`, `-c`, `--reuse-message`, `--reedit-message` and `--trailer`.
- **The committing default brewers are told.** The Maltster survey brewer, the Gauger, the Cellarman and the Finer are told to write a commit message with `-m`. Their versions rise, as their prompts changed.

## Consequences
- Every committing attempt's settings gain the denies, and so does a resumed attempt, whose settings file is written again.
- The deny is a text match on the command as written, so its limits are those of ADR 0487: a quote inside the option name gets past it (ADR 0062). A star-only glob also cannot tell an option from the same letters in a message: a message that holds ` -F` or ` -t` after a space, or `--file` or `--tem` (`--template`, `--temporary`) anywhere, is denied too, and the brewer then writes it without them. A message with `--test`, `--filter` or `X-Forwarded-For` is not denied.
- A cluster of flags is denied when `-F` or `-t` directly follows one of the flags of `git commit` that take no value (`-aF`, `-at`): a cluster of three or more flags ending in `-F` or `-t` (`-asF`, `-aet`) gets past, since a star between the dash and the letter (`-*aF*`) would run into the message and deny `-m "Read the sourceFile once"` or any message that holds "at" after a dash.

## Alternatives considered
- **Leave it to the secret scan.** It reads the commit's content, not what the commit message file held, and a file outside the worktree is not content the scan can know.
- **Deny `-t` anywhere after a dash.** It denies `--trailer`, which `git commit` has and a brewer may use.
