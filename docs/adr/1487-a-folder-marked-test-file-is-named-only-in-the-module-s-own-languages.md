# 1487. A folder-marked test file is named only in the module's own languages

Date: 2026-12-06 · Status: Accepted · Amends [1345](1345-a-test-area-marks-a-test-file-by-its-folder-in-the-files-only-red-proof.md) (a file of code of any language in a test area counts as a test file) · Amended by [1507](1507-the-testfiles-runner-gives-a-module-its-language-only-as-the-command-s-program.md)

## Context
[ADR 1345](1345-a-test-area-marks-a-test-file-by-its-folder-in-the-files-only-red-proof.md) names a file of a module's test area whose name marks no test when its extension is one of code, in any language (`CODE_NAME` in `src/checks/gravity.ts`).
A Python module whose test area `tests/**` also holds `tests/run.sh` or a C fixture `tests/x.h` had both named beside a changed `tests/add.py`.
pytest then stops on the non-Python file, and a correct red step was refused.
Before 1345 the `.sh` file was never named.

## Decision
- **A file marked only by its folder is named only when its extension is one of the module's own languages.** Otherwise it is left out as a support file, as a helper or a fixture is.
- **The module's languages are read from its test globs, else from its test command.** The extensions its test globs end with (`tests/**/*.py` gives `py`, in either case) are its languages; a module whose globs end with none takes the language of the runner its repository's `testFiles` command names (`pytest` or `python` gives `py`). A module whose language neither tells keeps ADR 1345's rule: a file of code of any language counts.
- **A file whose name marks a test is named whatever its extension**, as before: the decision speaks only of a file marked by its folder.

## Consequences
- A `tests/run.sh` or `tests/x.h` beside `tests/add.py` in a Python module is no longer named, and the red step is proven on `tests/add.py`.
- Only Python's runners are read from a command; a module of another language says its language in a test glob (`tests/**/*.rb`) to get the rule.
- **Brewery migration:** none: the engine restarted with a pull reads the new rule.
