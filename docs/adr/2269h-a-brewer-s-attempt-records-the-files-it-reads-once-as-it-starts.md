# 2269h. A brewer's attempt records the files it reads once, as it starts

Date: 2027-01-01 · Status: Accepted · Amends [0225](0225-a-ready-pull-request-gets-a-merge-brief.md) (the merge brief has a section that names the recipe, brewer and lens files the batch's attempts started with)

## Context

A recipe, brewer or lens of one name can be a repository's own, the Brewery's or a default of Foedrum, and each can change at any time.
`batch.recipe_chosen` records whose file the recipe is (ADR 2269e), and `attempt.read` records SHA-256 digests of what a brewer read, after the run (ADR 1192a).
Neither lets a person who merges open the text a step worked by.

## Decision

- **Once, at the start.** The `step.started` of a brewer's attempt holds `files`: the recipe, the brewer and each lens its session is given, those its step names and those its brewer reads through its inputs.
  The attempt keeps the setup it began with, so what the start records is what it runs with.
  Nothing reads the files again for the record: a resumed session's attempt takes the record of the attempt whose session it continues, and a prove attempt records the step it proves.
- **The version is the git blob id of the text read**, worked out from the text, for a project's, a Brewery's and a default file alike.
- **A commit only when it holds that text.** A project's file is recorded with the batch's recorded commit, which it was read from.
  A Brewery's file takes the commit of the Brewery's checkout, and a default that of the checkout Foedrum runs from, each only when that commit holds the very blob.
  A checkout's commit is recorded with its repository only when a branch of origin had it at the last fetch and origin is on the expected host: the Brewery's host for a Brewery's file, github.com for a default.
  When git cannot say what the commit holds, the attempt records no commit; when it cannot say which branch or origin has it, it records the commit with no repository; either way it still starts.
- **Both comments read the record alone.** The status comment and the merge brief name each file with its origin and version.
  The status comment links each file that has a commit and a repository.
  The brief stands on a target repository's pull request, so it links only a project's file and names no path of the Brewery.
- **A file's name is its committer's.** It is shown as plain text on one line, each part of a link's path is percent-encoded, and a name or path that looks like a secret is shown as neither.

## Consequences

- An existing Brewery need change nothing by hand: no setting or file of it changes.
- A later change of a file changes nothing the comments say of a step that ran.
- A file edited and not committed, or a commit not yet pushed, is named with its version and no link, and stays so.
- A Foedrum that runs with no checkout, such as an installed package, records no commit for a default.
- Each start of a brewer's attempt may start git in the Brewery's checkout and in Foedrum's.
- Each section of files takes at most 10,000 characters and counts the lines it has no room for.

## Alternatives considered

- **Reading the files again when a comment is written.** It would name the text as it is then, not the one the step worked by.
- **The digests of `attempt.read`.** They are written after the run, and name no blob that git or GitHub can find.
- **The checkout's commit with no comparison of blobs.** A link would show another text than the one read.
- **Linking the Brewery's files in the merge brief.** A link holds the file's path in the Brewery, on a pull request of another repository.
