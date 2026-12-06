# 1507. The testFiles runner gives a module its language only as the command's program

Date: 2026-12-06 · Status: Accepted · Amends [1487](1487-a-folder-marked-test-file-is-named-only-in-the-module-s-own-languages.md) (a module whose globs end with no extension takes the language of the runner its repository's `testFiles` command names)

## Context
[ADR 1487](1487-a-folder-marked-test-file-is-named-only-in-the-module-s-own-languages.md) gives a module whose test globs end with no extension the language `py` when the repository's `testFiles` command holds the word `pytest` or `python`.
The command is the repository's, not the module's, and the word was matched anywhere in it.
A repository with a Python module (`tests/**`) and a JavaScript module (`__tests__/**`) whose `testFiles` is `python tools/run_tests.py {files}` gave both modules `py`: the folder-marked `__tests__/add.js` was left out as a support file, the JavaScript module named nothing, and a correct red step was refused.
An argument such as `--dir packages/python-sdk` gave `py` the same way.

## Decision
- **The runner is read from the command's program.** The command runs Python when pytest is the program of one of its words, read as `foedrum init` reads a program (its file name in lower case, without a folder or a Windows extension: `.venv/bin/pytest`, `PYTEST.cmd`), so `uv run pytest`, `poetry run pytest` and `py -m pytest` count; or when its first word is `python`, `python3` or a version of it (`python3.12`). A word in an argument, a script name or a folder (`python-sdk`, `python-tests`) gives no language, and neither does a line of more than one command. A leading environment assignment before `python` (`PYTHONPATH=. python run.py`) is read as the program and gives no language; before `pytest` it still does.
- **The runner gives its language to the module it serves.** In a map of one module the command runs that module, so it gives `py`. In a map of several the one command serves them all and says nothing of which is Python: a module gets `py` from it only when a `.py` file of the change lies in its test area, as a module with Python test globs (`tests/**/*.py`) already has it from them. A module with no `.py` file in the change keeps ADR 1345's rule: a file of code of any language counts.
- A module whose language neither its globs, the runner nor the change tell keeps ADR 1345's rule.

The module's files in the change were taken over the other choice the issue allowed (a language only for a module whose own globs are Python): with globs that end with no extension, a map of several Python modules would lose the rule of 1487 for every one of them.

## Consequences
- The two-module example names `__tests__/add.js` and `tests/add.py`; a map of several Python modules with no extension in their globs still leaves out a `tests/run.sh` beside a `tests/add.py`.
- A module of such a map whose only changed file is a `tests/run.sh` has it named, as nothing tells it is a Python module.
- **Brewery migration:** none: the engine restarted with a pull reads the new rule.
