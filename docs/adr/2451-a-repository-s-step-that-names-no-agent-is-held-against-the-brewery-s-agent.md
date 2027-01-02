# 2451. A repository's step that names no agent is held against the Brewery's agent

Date: 2027-01-02 · Status: Accepted · Amends [1599a](1599a-a-brewer-step-may-name-its-agent-which-wins-over-the-brewery-s.md) (a repository's own recipe is also broken by a step that names no agent and that the Brewery's agent cannot run)

## Context
A brewer step runs on the agent it names, else on `foedrum.jsonc`'s `agent`, and that agent and each of its backups must have a model for the step's level and an effort for its effort ([ADR 1599a](1599a-a-brewer-step-may-name-its-agent-which-wins-over-the-brewery-s.md)).
The Brewery's and default recipes were held to this for every step.
A repository's own recipe was held to it only for a step that named an agent, so a step that named none and asked for a level or effort the Brewery's agent lacked was found by no check of the repository's files.

## Decision
- **Every brewer step of a repository's own recipe is checked**, against the agent it runs on, named or not, and against that agent's backups.
- **A step that fails makes that repository's files broken**, as one that names an agent does: its new orders are not routed, serve starts, and no other repository is touched ([ADR 2269g](2269g-a-project-with-broken-files-gets-one-question-whose-answer-holds-until-they-change.md)).

## Consequences
- A repository with such a step changes the step, or the Brewery maps its level or effort for the agent in `models.jsonc`.
  `foedrum status`, `foedrum doctor` and `foedrum stuck` name the broken file.
  Any other Brewery need do nothing.
- A change of `foedrum.jsonc`'s `agent`, or of the agent's maps, can now break a repository's files.

## Alternatives considered
- **Leave the step to its attempt.** The order would be taken and brewed up to that step before anything said the step cannot run.
