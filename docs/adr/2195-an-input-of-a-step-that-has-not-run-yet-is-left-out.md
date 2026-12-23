# 2195. An input of a step that has not run yet is left out

Date: 2026-12-23 · Status: Accepted · Amends [0059](0059-attempt-plans-from-the-brewer-of-the-step.md) (a `step:` input of a step with no succeeded attempt no longer refuses the plan), [0305](0305-a-step-input-of-a-step-the-recipe-lacks-is-left-out.md) (a brewer's step with no succeeded attempt is left out too) and [1987](1987-a-security-stocktake-s-hunters-name-their-attack-classes-and-a-stocktake-keeps-findings-by-step.md) (a `group:` input leaves out a child with no succeeded attempt, as it does a skipped one)

## Context

ADR 0059 refuses the plan of an attempt whose `step:<id>` input names a step with no succeeded attempt, and ADR 0305 kept that as an ordering fault.
A step that reads the out doc of a later step, for the run that follows a round back, cannot be planned on its first run: a rerun's input from a pilot's panel would fail the first trial.
The `plan` input is already left out until there is a correction to make.

## Decision

- **An input of a step with no succeeded attempt is left out.** A `step:<id>` input of a brewer's step gives the brewer nothing until an attempt of that step has succeeded, as a skipped step's does: its prompt has no section for it.
- **A group input leaves out such a child** and reads the others, so it gives nothing while no child has succeeded.
- **A step no brewer runs is still refused**, as ADR 0305 has it: that is a mistake in the brewer's file.
- The `plan` input is unchanged.

## Consequences

- A brewer can declare an input of a later step and read it on the runs that come after that step.
- A step placed before the one it reads by mistake no longer fails: its brewer runs without that input.
- No default brewer declares an input from the panel.
- An existing Brewery need change nothing: an attempt that was refused for such an input is now planned without it.
