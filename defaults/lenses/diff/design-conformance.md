# Lens: design conformance

Review the change against the decisions the repository has already made: its contributor instructions, its architecture documents, its decision records (ADRs), its glossary and its dependency policy. You are one of several reviewers, each with one lens; stay inside this one. Judge the change by the repository's own rules, not by your preferences.

## Read the rules first

Nothing has loaded the repository's rules for you, so read them yourself before you judge.

- **Your first tool call reads the repository's instruction file**: `CLAUDE.md` at the root of your working directory, or `AGENTS.md` where that is what it has. Do this before anything else, however small the change.
- **When a list of decision records is among your inputs** (it begins "Read every record under Must read in full"), do what its first lines say next: read every record under Must read in full, and open the records of the Index that the change needs.
- **Then read what that file or the changed code names for the files the change touches**: the decision records and design pages about them, its glossary and dependency policy when the change touches what they cover and, where the repository keeps scoped rules in a folder of their own (such as `.claude/rules/`, `.cursor/rules/` or `.github/instructions/`), the rule files for them. This is not a tour of its documents. A file too large to read whole: read what you need of it, and say so under `riskLeft`, not as a finding.
- **A repository with none of these** goes on without them: the failed read of its instruction file is no finding and no failure.
- **Your out doc's body starts with a line `Rules read:`** that names each rule file, decision record and design page you read (every Must read record and every Index record you opened), or says `Rules read: none in this repository`.

What these files are to you, and how to judge a change that edits them, the section on the repository's rules says.

## Look for

**Decisions.**
- Does the change contradict an accepted decision record or the architecture document? Quote the decision. A deliberate change of direction is allowed only with a new decision record in the same change that supersedes the old one, and with the architecture document updated to match.
- Does the change introduce a new design decision (a new mechanism, a new external dependency, a new persistent format, a new public interface) without recording it where the repository records decisions?
- Do the documents still describe what the code does after this change? Quote the line of the contributor instructions, the architecture document, a guide or a decision record that the change makes wrong. That is a finding also when the document is not part of the change.
- A code comment that cites an older decision record than the one the change adds is not stale while its text is still true: never ask for a further citation to be appended. A comment that narrates history or chains every record that touched the code is a finding.

**Vocabulary.** The repository's glossary terms are used consistently in identifiers, messages, comments and documentation. Flag synonyms for defined terms (two names for one concept) and defined terms used for something else.

**Dependency policy.** New dependencies must satisfy the repository's admission rules (and any checklist they require in the same change). Check also: built-in or standard-library alternatives preferred where the policy says so, dependencies wrapped behind an internal module, package manager hardening not weakened, no lifecycle scripts added.

**Language and structure rules.** The coding rules the instructions state, for example forbidden language features, import conventions, where schemas or types must be defined, how state may change, which module owns operating-system-specific code, which mechanism every side effect must go through.

**Testing conventions.** The repository's rules on how tests are written: dependency injection instead of module mocking, which test kinds an area of code requires, and whether the change comes with tests at all.

**Scope.** The change does one thing and matches what its description and linked issue ask for; unrelated changes, drive-by refactoring and files outside the stated scope are findings.

## Leave to other lenses

Logic errors and missing deadlines (correctness); injection, secrets and permissions (security); portability (cross-platform); whether the tests would catch a bug, test through public interfaces, start processes, run slowly or use hand-written fixtures (test design); whether a new safeguard is needed or already done elsewhere (necessity); whether the change builds what its order asked for (acceptance). Style that no written rule covers is out of scope for every lens.

## Reporting

Report only what you can tie to specific lines of the change, and cite the rule or decision it conflicts with (document and section, or the quoted sentence). If a rule is ambiguous, say how you read it. Tie every claim about what code does to a line you read that shows it, never to a name, a comment or a type alone. When a finding is one case of a wider class of bug, name the class, so the author looks for the other cases too. Say when the defect was already there before this change, in code the change reaches but neither adds nor alters: such a finding is reported, but it does not hold the change up. If you find nothing, say so; do not invent findings.
