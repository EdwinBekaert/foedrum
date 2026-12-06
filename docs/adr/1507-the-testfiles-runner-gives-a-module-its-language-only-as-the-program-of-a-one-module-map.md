# 1507. The testFiles runner gives a module its language only as the command's program, in a map of one module

Date: 2026-12-06 · Status: Accepted · Amends [1487](1487-a-folder-marked-test-file-is-named-only-in-the-module-s-own-languages.md) (a module whose globs end with no extension takes the language of the runner its repository's `testFiles` command names)

## Context
[ADR 1487](1487-a-folder-marked-test-file-is-named-only-in-the-module-s-own-languages.md) gives a module whose test globs end with no extension the language `py` when the repository's `testFiles` command holds the word `pytest` or `python`.
The command is the repository's, not the module's, and the word was matched anywhere in it.
A repository with a Python module (`tests/**`) and a JavaScript module (`__tests__/**`) whose `testFiles` is `python tools/run_tests.py {files}` gave both modules `py`: the folder-marked `__tests__/add.js` was left out as a support file, the JavaScript module named nothing, and a correct red step was refused.
An argument such as `--dir packages/python-sdk` gave `py` the same way.

## Decision
- **The runner is the command's program.** The command counts as Python's only when its program, its first word, is `pytest`, `python` or `python3`, read as `foedrum init` reads a program: its file name in lower case, without a folder or a Windows extension (`.venv/bin/pytest`, `Python.EXE`). A word in an argument, a script name or a folder gives no language, and neither does a line of more than one command.
- **The runner gives a language only to a map of one module.** With two or more modules the one command serves them all and says nothing of which is Python; a module says its language in a test glob (`tests/**/*.py`). A map of one module is the module the command runs, so `pytest` or `python` there still gives `py`.
- A module whose language neither its globs nor the runner tell keeps ADR 1345's rule: a file of code of any language counts.

The simpler of the two rules the issue allowed was taken: a module's own Python globs are already read from its globs, so the runner adds nothing for a map of several, and no per-module judgement of the command is needed.

## Consequences
- The two-module example names `__tests__/add.js` and `tests/add.py`.
- A repository with several modules whose Python module has no extension in its test globs no longer gets the rule of 1487 for it, and names a `tests/run.sh` beside `tests/add.py` again until it writes `tests/**/*.py` in its globs.
- **Brewery migration:** none: the engine restarted with a pull reads the new rule.
