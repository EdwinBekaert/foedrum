# git's coloured diff for the adr-list command, recorded once

What `git diff` prints under the fixed line colours that `scripts/adr-list.ts` sets, in `diff.json`.
`test/helpers/adr-list.ts` reads it (`recordedDiff`), and `test/unit/adr-list-core.test.ts` feeds it to `listAdrs`, so the core is tested on git's own escapes and not only on lines written by hand.

Recorded with git 2.56.0.windows.2, following the recipe in the last section. Record it again by hand when git's output changes; a difference is a fixture to fix, never a test to bend.

## The repository

`git init -b main`; the first commit holds `src/a.ts`, four lines:

```
// ADR 0007 decides how the records are read at the base.
export const one = 1;
export const two = 2;
export const three = 3;
```

The second commit moves the comment line to the end of the file and adds `// ADR 0008 is written here.` after it.
The blob ids in the `index` line come from this content, so a recording again gives the same ones.

## The two answers

Both are the whole stdout of the command below, as a JSON string, between the second commit and the first (`HEAD~1...HEAD`):

- `default`: the command as it is. An added line has its sign and its text coloured as two pieces.
- `wsErrorHighlightNone`: the same with `--ws-error-highlight=none` after `diff`, which is how git prints an added line when the user's configuration turns whitespace-error highlighting off: the sign and text are one coloured piece.

In both, the comment line is moved (bold cyan, `color.diff.newMoved`) at its new place and removed (bold magenta, git's own colour for the old side of a moved line) at its old one, and `ADR 0008` is written (green, `color.diff.new`).

```
git -c core.quotePath=false -c color.diff.meta=bold -c color.diff.frag=cyan -c color.diff.context=normal -c color.diff.new=green -c "color.diff.newMoved=bold cyan" -c "color.diff.newMovedAlternative=bold yellow" diff --color=always --color-moved=blocks --color-moved-ws=allow-indentation-change --no-ext-diff --no-textconv --src-prefix=a/ --dst-prefix=b/ --no-relative HEAD~1...HEAD
```

## Recording again

Build the repository in a folder under `.foedrum/tmp/`, with `GIT_CONFIG_GLOBAL` pointing at an empty file and `GIT_CONFIG_NOSYSTEM=1`.
Run the command twice, the second time with `--ws-error-highlight=none`, turn each stdout into a JSON string (`JSON.stringify`), and write both here with `git` set to `git --version`; format the file with `npm run lint -- --write`.

The command above is the one recorded, written so that Bash and PowerShell both run it. It is the shell's own command, with every option `diffArgs` in `src/checks/adr-list.ts` builds for the range `HEAD~1...HEAD`. Record again when git's output changes or when `diffArgs` does, and show the new command here.

A change under `test/fixtures/` runs the test files whose text names its path or a folder above it, and `test/helpers/adr-list.ts` names this folder in join parts.
