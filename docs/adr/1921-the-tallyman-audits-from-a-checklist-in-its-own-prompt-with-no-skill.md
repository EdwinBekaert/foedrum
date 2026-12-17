# 1921. The Tallyman audits from a checklist in its own prompt, with no skill

Date: 2026-12-17 · Status: Accepted · Amends [1770](1770-an-order-of-text-a-model-reads-is-brewed-by-split-batch-which-measures-the-old-and-the-new-text.md) (the `audit` step no longer runs the `claude-api` skill)

## Context
[ADR 1770](1770-an-order-of-text-a-model-reads-is-brewed-by-split-batch-which-measures-the-old-and-the-new-text.md) had the Tallyman run Claude Code's built-in `claude-api` skill, `prompt-audit <path>`, through the `Skill` tool.
The runner starts every brewer with `--disable-slash-commands` ([ADR 0042](0042-the-claude-command-line-and-stream-contract.md)), which removes that tool, so the init check (`src/brewers/claude-init.ts`) stopped each Tallyman attempt before any work: "tools asked for but missing: Skill". Every split-batch run stopped at `audit`; the first real one, Brewery #378, did on 17 December.
Runs on the Brewery's machine that day (Claude Code 2.1.345) found that on a prompt with six planted defects, the Tallyman's task named the three questions and found all six with no skill, while loading the skill cost about 6 times the cache reads, 22 times the cache writes and 45% more time, and added a false finding in 4 of 6 runs. A skill also exists only in Claude Code.

## Decision
- **The Tallyman asks for no `Skill` tool** (`defaults/brewers/tallyman.md`, `tools.allow`: `Read`, `Grep`, `Glob`, `Edit(audit.md)`), and its prompt does not name the skill. Its `version` is 2.
- **Its prompt carries a checklist in Foedrum's own words:** dated prompt habits (capitals for emphasis, step-by-step scaffolds, role-play openers, the same rule said twice, examples far longer than their rule), references to files, commands or steps that no longer exist, checked with Glob or Grep, inside code blocks too, text that contradicts another changed file or the brewer files, recipes, lenses and pages it touches, a description of a tool, command or script that is vague, wrong about what it does or names a parameter or flag it does not take, checked against its code or docs, and a keep list of what it must not flag. A finding is kept only once the Tallyman has read the line and it holds.
- **The runner keeps `--disable-slash-commands`** and the init check stays as it is.

## Consequences
- The `audit` step runs on any agent that gives `Read`, `Grep`, `Glob` and the edit tool, not only on Claude Code.
- No test runs the audit with a real model (ADR 1669); the comparison of the old questions, the checklist and the skill on a harder test file, and a real split-batch run whose `audit` passes, are run by a person on the Brewery's machine and shown in its pull request (#1923).
- An existing Brewery need do nothing: a Brewery file named `tallyman.md` replaces the default and keeps whatever tools it asks for.

## Alternatives considered
- **Dropping `--disable-slash-commands`.** The skill then loads and the runner's other guards keep the repository's, the user's and the account's skills out, but the skill cost more, found no more and added false findings.
- **Keeping the skill as an optional extra.** A tool the session lacks stops it at init, so an optional skill cannot be asked for.
