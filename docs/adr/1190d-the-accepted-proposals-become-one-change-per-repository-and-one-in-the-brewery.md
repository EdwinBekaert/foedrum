# 1190d. The accepted proposals become one change per repository and one in the Brewery

Date: 2026-12-10 · Status: Accepted · Amended by [2060](2060-a-curation-names-the-layer-of-its-rules-and-the-cropper-reads-every-layer.md)

## Context
A person accepts the proposals of a learning list by number (ADR 0908g), and the store keeps what each is written with (ADR 1190a).
Nothing yet turns an accepted proposal into a file.
A proposal's id, repository and recipe become a path and a repository, and its text and evidence, a model's, become a pull request body posted on GitHub.

## Decision
- **`planLearningChanges` in `src/engine/learning-changes.ts` is a pure function.** It takes the stored proposals, the accepted numbers, the store, the date, the Brewery's files and each target repository's files at their base, and returns the files and pull request body of each repository and of the Brewery, and the accepted proposals it left out, each with why.
- **A rule goes where its `repo` says.** A rule of `brewery` goes to `house-yeast/<id>.md` of the Brewery. A rule of a repository goes to its `.foedrum/house-yeast/<id>.md`, or, when the Brewery lists the repository with `houseYeast: brewery`, to the Brewery's `house-yeast/<owner>/<name>/<id>.md`, the folder named in lower case as the Brewery reads it. A rule of a repository the Brewery does not list is left out.
- **A new rule never replaces a file.** A rule, or a combine's new rule, whose file exists at the base, or is written by an earlier proposal of the answer, is left out and named. The base is compared without regard to case, since a case-insensitive checkout holds one file for `Foo.md` and `foo.md`.
- **A curation goes to the Brewery's own layer.** A merge keeps the first rule it names and retires the others, a retire retires each rule it names, and a combine writes its new rule and retires the rules it joins. A curation that names one rule twice is left out, so a merge never retires the rule it keeps. A retirement sets `status` to `retired` and keeps the rule's text. A curation that names a rule the Brewery layer does not hold, or cannot read, is left out whole, so none of its changes is applied. A curation reads a rule an earlier curation of the answer made or changed as that curation left it.
- **A guidance line goes into one recipe file.** The Brewery's own `recipes/<name>.jsonc` is edited when it has one, else the first repository that holds `defaults/recipes/<name>.jsonc`; when neither exists the proposal is left out. The edit is `editGuidance` (ADR 1190c), and a line or a file it refuses leaves the proposal out.
- **A stored value is checked again.** Each accepted proposal is parsed with the store's `Lesson` schema before it is placed, so an id, a repository or a recipe that is not a path segment or an `owner/name` reaches no path.
- **The body quotes each proposal.** Each written proposal is one entry: its kind, id and place, its text quoted as one JSON string with its `@` mentions and closing keywords removed, and the evidence of the attempts it cites as the learning list's option shows it, with the same removal. A text or an evidence line that looks like a secret is replaced by `[left out: a text that looks like a secret]` in the body, as `withoutSecrets` does elsewhere; the rule file keeps the proposal's text.

## Consequences
- The function has no caller yet; nothing changes for an existing Brewery until one uses it, so it has nothing to change by hand.
- Several proposals that write one file are one file entry, each applied on the one before.
- The evidence is quoted as the option quotes it, and each line has its `@` mentions and closing keywords removed as the proposal's text does, since quotes alone do not stop GitHub reading them.

## Alternatives considered
- **A brewer step turns the accepted lines into files:** a model's second copy of what the person accepted could drift from it.
- **Retire a rule by deleting its file:** the rule schema has a `retired` status, which keeps the text a person may want back.
