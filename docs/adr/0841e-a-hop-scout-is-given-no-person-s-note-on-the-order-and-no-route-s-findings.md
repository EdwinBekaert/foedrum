# 0841e. A Hop scout is given no person's note on the order and no route's findings

Date: 2026-12-23 · Status: Accepted · Amends [0841b](0841b-only-the-hop-scout-reaches-the-web-and-it-is-given-the-outside-questions-alone.md) (a person's rewind note no longer reaches a Hop scout), [0128](0128-an-attempt-a-route-schedules-gets-what-sent-it-back.md) (a Hop scout a route schedules gets no `route` input), [0470](0470-foedrum-rewind-note-gives-the-rewound-step-s-brewer-what-a-person-wants-from-it.md) and [1638](1638-a-rewind-note-reaches-every-later-round-of-its-step-until-a-later-rewind.md) (a rewound Hop scout gets no `rewind` input) and [1679](1679-foedrum-answer-takes-a-note-on-every-answer-and-each-stop-names-its-exact-line.md) (a Hop scout gets no `answer-note` input, and no note of a fix answer)

## Context

A Hop scout reads web pages, and a page could get it to send on what it was told ([ADR 0841b](0841b-only-the-hop-scout-reaches-the-web-and-it-is-given-the-outside-questions-alone.md)).
A person's note on the order, and the findings a route sends back, are words about the order and its code.

## Decision

- **A brewer whose out doc schema is `scouting` gets no `rewind`, `answer-note` or `route` input**, whatever scheduled its attempt.
- **What its own attempts need still reaches it:** the outside questions, the answers to the questions it asked itself, with the note typed with them, and the reason an earlier attempt failed.
- **A route from a Hop scout reads its out doc in its session's folder** ([ADR 0841d](0841d-a-hop-scout-s-session-runs-in-a-folder-of-its-own-outside-every-repository.md)), not in its worktree.

## Consequences

- A person who wants a scout to look something else up cannot say so with `foedrum rewind --note`: the note reaches no scout, only the later steps that read the batch's `decisions`.
- A route to a Hop scout's step looks the same questions up again, without what sent it back.
- No default recipe routes to the scout's step or from it.
