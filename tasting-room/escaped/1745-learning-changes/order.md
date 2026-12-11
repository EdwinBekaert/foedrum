The accepted proposals become one change per repository and one in the Brewery

## Today

A person accepts the proposals of a learning list by number, and the store keeps what each is written with. Nothing yet turns an accepted proposal into a file. A proposal's id, repository and recipe become a path and a repository, and its text and evidence, a model's, become a pull request body posted on GitHub.

## What to build

- `planLearningChanges` in `src/engine/learning-changes.ts`, a pure function: it takes the stored proposals, the accepted numbers, the store, the date, the Brewery's files and each target repository's files at their base, and returns the files and pull request body of each repository and of the Brewery, and the accepted proposals it left out, each with why.
- A rule goes where its `repo` says: `house-yeast/<id>.md` of the Brewery, or `.foedrum/house-yeast/<id>.md` of a repository, or the Brewery's folder for a repository it lists with `houseYeast: brewery`. A rule of a repository the Brewery does not list is left out.
- A new rule never replaces a file: one whose file exists at the base, or is written by an earlier proposal of the answer, is left out and named.
- A curation goes to the Brewery's own layer: a merge keeps the first rule it names and retires the others, a retire retires each rule it names, a combine writes its new rule and retires the rules it joins. A curation naming a rule the Brewery does not hold is left out whole.
- A guidance line goes into one recipe file, through `editGuidance`.
- Each accepted proposal is parsed with the store's `Lesson` schema before it is placed.
- The pull request body quotes each written proposal: its kind, id and place, its text and the evidence of the attempts it cites, with `@` mentions and closing keywords removed, and with a text that looks like a secret left out (`withoutSecrets`).
- A decision record (ADR 1190d) says so.

Done when: the plan's tests pass, each branch of the placement is tested, and the body of a pull request holds no mention, closing keyword or secret of a model's text.
