# git's answers for a repository's own files, recorded once

What git 2.56.0.windows.2 answered the reader of a repository's recipes, brewers and lenses (`src/workspace/project-files-git.ts`), recorded once by hand from a real commit.
`test/helpers/recorded-worktree-git.ts` answers its fake git with them, for `test/unit/project-files-git.test.ts`.

`project-files.json` holds:

- `commits`: the commit the recording read, `head`;
- `calls`: `git ls-tree -r -l -z <commit> -- .foedrum/recipes/ .foedrum/brewers/ .foedrum/lenses/` and `git cat-file --batch` of the three files the reader may read, each with its input on stdin when it had one, git's exit code, its whole stdout and its stderr.

Two things are written in place of what git printed: the folder of the recording as `/work`, and each object id as `<id-x>`, x one hexadecimal digit, which the helper puts back at run time as that digit 40 times, so no scanner takes a fixture for one that holds a key.
The submodule's `<id-1>` is such a placeholder too.

## The commit

Under `.foedrum/`:

- `brewers/big.md`: 1048577 bytes, one more than the reader's limit;
- `brewers/brewmaster.md`: `Brew.` and a line end;
- `lenses/diff/link.md`: a link (mode 120000), its target 11 bytes, added with `git update-index --add --cacheinfo 120000,<blob>,<path>`;
- `lenses/diff/security.md`: `Mind the doors.` and a line end;
- `recipes/pale.jsonc`: `{}` and a line end;
- `recipes/vendor`: a submodule (mode 160000).

## Recording again

Make a commit that holds those entries in a repository under `.foedrum/tmp/`, send it the two calls above, and write the answers here as JSON, with the folder and the ids replaced as above.
Format it with `npm run lint -- --write`.
