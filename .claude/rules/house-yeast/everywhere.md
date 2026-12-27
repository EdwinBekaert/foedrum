---
paths:
  - "**/*"
---

<!-- Generated from .foedrum/house-yeast/ by npm run house-yeast:rules; do not edit. -->

# House yeast

Rules learned from reviews of Foedrum's own pull requests (ADR 0122), for the files this session reads or changes (ADR 0271). Follow them where your change meets them: /brew-review looks for what they describe.

## a-new-adr-leaves-older-records-alone (semantic)

A decision record is never edited once merged: a change is a new ADR whose status line says what it amends or supersedes, and nothing else in `docs/adr/` changes, neither an older record's status line or text nor `docs/adr/README.md`'s table.

Because: A merged ADR is the record of what was decided at that moment; editing it hides the history later ADRs build on.
Do not apply when: the change is the index rebuild by scripts/adr-index.ts at a milestone's last call, which only writes the generated back links and the README table, never a record's decision text (case: that last call's index rebuild)

## comments-follow-the-change (semantic)

A change that alters what a run does or redefines a glossary term rewrites, in the same change, every comment and schema doc with the old count, name or meaning, found by searching for the old words; the new wording replaces the old and never adds to it.

Because: A reader of the source takes counts and terms from comments, so one left behind misleads.

## commits-carry-no-attribution (semantic)

A commit message, pull request, issue or comment carries no "Generated with" line and no `Co-Authored-By` or `Co-authored-by` trailer naming a tool or model: the author is the person or Foedrum, never the agent.

Because: The author of a change is the person or Foedrum, who answer for it, never the agent that typed it.

## no-compatibility-before-the-first-publish (semantic)

Before the first publish (M9) nothing old has to keep working: a changed format, field, file or name changes everywhere in the same change, with no optional field, alias, fallback, migration code or second reading kept for data written before it, and a new field is required unless the design itself makes it optional; an order's "Migration: none until the first publish" means exactly this, never "make it optional".

Because: Before the first publish there is no user whose data must keep working, so compatibility code only adds paths to maintain.

## public-text-never-names-the-maintainer (semantic)

Public text (code, comments, docs, ADRs, commit messages, pull requests, issues) never names the maintainer: it says "the maintainer".

Because: Public text stays published and copied, so a person's name does not belong in it where the role says as much.

## sandbox-lint-noise-is-no-finding (semantic)

Permission or read-only errors the lint run prints for the sandbox's placeholder files (untracked agent configuration files the change does not touch) are not findings: do not chase or hand them over, and judge the run by its other errors.

Because: The sandbox protects these files, so the errors show in every batch and say nothing about the code.

## scratch-files-in-the-checkout-tmp (semantic)

A scratch file, capture or script a change needs while it works goes in `.foedrum/tmp/` inside the checkout, never the system temp folder, a home folder or the repository's tracked tree.

Because: A scratch file elsewhere is left on the person's machine or ends up in a commit.

## script-option-through-a-tested-function (semantic)

A script's command line is read by a function in its core module that a unit test runs, with a red step: the script itself only passes `process.argv` to it and acts on its values or its refusal, so no option or its error path is left untested wiring.

Because: No unit test runs the script itself, so an option read there, or its error path, is untested.
