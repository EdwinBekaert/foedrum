# 1881a. A stocktake rechecks the last stocktake of its repository

Date: 2026-12-17 · Status: Accepted · Amends [1888](1888-a-stocktake-reads-one-repository-at-one-commit-and-reports-what-a-sceptic-leaves-standing.md) (the findings file's folder, which no longer names the commit; the findings file's content, which gains `fixed`; the first attempt's record, which gains the earlier stocktake; the report, which leaves a fixed finding out of the comment)

## Context
A stocktake takes stock of a whole repository each time, and each one writes a findings file in a folder of its own commit, so nothing reads what the last one found: the same findings are made again, a finding that was fixed is never marked, and the Stocktakers read every file again although few changed.
The findings file sits on a branch that anyone with write access may change, and the commit it names goes to git.

## Decision
- **One findings file per repository.** The file is `<owner>.<name>/findings.json` on `foedrum/audits/stocktake`, with no commit in the path; a later stocktake of the repository replaces it, and git keeps the earlier ones. The file still names the first 12 characters of the commit it read, since the push's secret scan reads a full sha as a key (ADR 1888). Each finding gains `fixed`, which the file requires.
- **The first attempt records the earlier stocktake.** After it fetches the repository, the driver reads the repository's findings file from the audits branch as the remote holds it, and keeps it only when it is this repository's, every finding parses, and its commit is 12 lowercase hexadecimal characters. That name reaches git only through `resolveCommit` of the repository's own clone, which refuses anything else, fetches nothing and takes the answer only when it is a full commit sha that starts with the name. The batch records, once, in the same ledger effect as the commit it reads, the full sha and the findings that are neither refuted nor fixed, or `null`. A stocktake that cannot recheck (no file, another repository's file, an invalid commit, a commit the clone does not hold, a failed read or resolution, a shell with no clone of the Brewery) takes stock in full, as before, and fails nothing.
- **Two inputs, untrusted and cut.** A Stocktaker is given `earlier-findings`, the open findings numbered from 1 in the file's order, and `changed-files`, the names git lists between the earlier commit and the commit the batch reads, in the repository's clone with `-z`; the sceptic is given `earlier-findings`. Each is a list of whole lines cut at 256 KiB, saying how many it left out, with a line break in a name or a finding made a space. A batch that recorded no earlier stocktake gets neither, and git is not asked.
- **What each says.** A Stocktaker rechecks the earlier findings of its own lens and says in `earlier`, by number, whether each is `fixed` or `standing` and at which file and line; it reads in full only the changed files. The sceptic says in `earlier`, for each earlier finding a Stocktaker claimed, whether it confirms that the finding is fixed.
- **The rule.** An earlier finding is marked `fixed` only when every claim about it says fixed, at least one Stocktaker claimed it, and every answer of the sceptic confirms it, at least one given. Any other case leaves it open: a claim the sceptic denied or never answered, a sceptic that says fixed with no claim, a Stocktaker that found it standing, a finding nobody rechecked, and a claim or answer that names a number no earlier finding has. A finding found standing at another file and line keeps the new place. Each earlier finding is given once, in order, before the findings of this stocktake, with the sceptic's reason when it has one.
- **The report.** A fixed finding stays in the file and leaves the comment, which counts what the sceptic refuted and what was found fixed apart. The next stocktake carries forward the findings neither refuted nor fixed.

## Consequences
- A findings file written before this change has no `fixed`, so it is no earlier stocktake: the first stocktake after it takes stock in full and writes the new path. The old folders stay on the branch, unread.
- Rechecking is by lens: an earlier finding of a lens the order leaves out stays open with a reason that says nobody rechecked it.
- A model can word a claim to close a finding only with the sceptic's agreement, and the sceptic reads the code; a finding both are wrong about stays closed until a stocktake finds it again.
- A list past 256 KiB leaves its last lines out: the findings left out stay open unrechecked and the files left out are not named.
- A stocktake of a Brewery whose shell gives no clone of the Brewery rechecks nothing, as it writes no file.

## Alternatives considered
- **A Stocktaker alone closes a finding.** One model's word would close it; a second reading of the code costs one more step and is the check the stocktake already runs on new findings.
- **Keep the commit in the folder and look for the latest folder.** A listing of the branch would find the last one, but a path per repository is read with no listing and replaces itself.
- **Fetch the earlier commit when the clone lacks it.** The clone is fetched at the first attempt and holds the history the earlier commit was the tip of; a missing commit is a rewritten history, and a full stocktake is the safe answer.
- **Read the changed files from the Brewery's clone.** It holds no commit of the repository read (ADR 1888).
