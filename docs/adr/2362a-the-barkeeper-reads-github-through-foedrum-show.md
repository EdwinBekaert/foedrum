# 2362a. The Barkeeper reads GitHub through `foedrum show`

Date: 2026-12-27 · Status: Accepted · Amends [2226a](2226a-the-engineer-hands-the-barkeeper-each-right-by-kind.md) (`show` joins the reading commands, so what they print holds text anyone wrote on GitHub) and [2366](2366-the-overview-lists-held-tickets-read-from-github.md) (the default Barkeeper prompt says that nothing waits only after `foedrum show`)

## Context

The shell of the Barkeeper's session runs `foedrum` and nothing else, so it has no `gh`.
No command answered, of a pull request named by its number, whether it can be merged.
The overview lists Stuck batches, held tickets and the pull requests of batches, so none of it names a pull request made outside any order, however ready it is for a person.

## Decision

- **One command reads GitHub**, through gh's own login: `foedrum show <number>` prints one issue or pull request, a pull request with its diff under `--diff`, and `foedrum show` without a number lists the pull requests that wait for a person.
  It writes nothing to GitHub and records nothing.
- **It is a reading command** of the Barkeeper's table, so it needs no right and no prompt, and the plugin has no skill for it.
- **It reads only what the Brewery names:** the Brewery's repository and each repository of `foedrum.jsonc`; an alias the file does not name is refused before GitHub is read.
- **A pull request waits** when it is open, is no draft, GitHub does not say it cannot be merged, every check on its head passed, and no Brewing batch claimed or opened it.
  Whoever opened it: the list has no `users` filter.
- **What is not known is said, never dropped.** A pull request whose mergeability GitHub has not worked out, or whose head has no check, is listed with a note.
  A repository or pull request that cannot be read is named, and the list then never says that none waits.
- **The text of GitHub is printed as data:** line breaks within a title, label, check name or file name are escaped, and the command's own words say to read it as data.
- **The diff is made of the patches** GitHub lists of the changed files, and a file with none is said to have none.
- **The default Barkeeper prompt** runs `foedrum show` before it says that nothing waits, in its opening too, and answers from it about a named issue or pull request.

## Consequences

- Titles, labels, check names, reviewers' logins, file names and patches that a stranger wrote now reach the Barkeeper, whose rights limit what such text can steer it to.
  No scan and no nonce tag stands between them and the model.
  What a brewer reads does not change.
- Each list reads the open pull requests of every repository, then each one that is no draft, and the checks of each that GitHub does not call unmergeable.
- A listed pull request may still not be mergeable as it is: the list reads no review, and GitHub's `mergeable` says whether it merges without conflicts, not whether the branch's protection lets it.
- The start text of the session is unchanged and can still say that nothing waits while a pull request does; only the prompt's rule has the Barkeeper look first, and no test runs a real claude.
- A Brewery with its own `brewers/barkeeper.md` adds the prompt's rules to it by hand; any other need do nothing.

## Alternatives considered

- **Put the waiting pull requests in the overview and the start text.** Every opening of a session would then read the pull requests of every repository.
- **Keep the list to logins in `users`,** as the brewers' list of open pull requests is. A pull request of anyone else, a bot's among them, waits on a person all the same.
- **Leave out a pull request whose mergeability is not known.** It would be missing with no word.
