# 2044. A pilot scope's plan_review offers no lauter

Date: 2026-12-20 · Status: Accepted · Amends [0286](0286-foedrum-lauter-corrects-a-plan-at-gate-1-in-an-interactive-session.md) (`plan_review` offers `lauter`, and a `lauter` of it schedules a session: neither for a pilot's scope)

## Context

ADR 0286 has every `plan_review` stop offer `lauter`, which corrects a plan in an interactive session.
ADR 1981a has a pilot's scope wait as `plan_review` too, with no lauter: a scope is approved or written again.

## Decision

A `plan_review` stop for a pilot's scope offers no `lauter`.
A `lauter` of it is refused, and the guard before append refuses a recorded `lauter` of it too.
A `plan_review` stop for a plan is as ADR 0286 has it.

## Consequences

A person who wants other points retries the scope.
