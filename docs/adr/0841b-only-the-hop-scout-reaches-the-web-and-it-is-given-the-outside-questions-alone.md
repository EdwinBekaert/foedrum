# 0841b. Only the Hop scout reaches the web, and it is given the outside questions alone

Date: 2026-12-23 · Status: Accepted · Amends [0845](0845-a-step-can-take-only-the-house-yeast-rules-of-every-file.md) (a Hop scout gets no house-yeast rule, whatever its step says), [1832](1832-a-person-s-answer-and-rewind-notes-travel-with-the-batch-as-decisions.md) (a Hop scout gets no `decisions`) and [1981d](1981d-the-pilot-batch-recipe-researches-an-approved-scope-read-only.md) (a Hop scout, like a pilot's brewers, gets none of the repository's tools)

## Context

Looking an outside question up ([ADR 0841](0841-a-hop-scout-looks-up-an-order-s-outside-questions-before-deep-mash-s-plan.md)) opens two paths that were closed before.
A search or a fetched address leaves the Brewery, and its words come from a model that read the order: an order's private text could go out in them.
A web page is written by anyone, and its words reach a model.

## Decision

- **The default Hop scout has `WebSearch`, `WebFetch` and the edit of its own out doc**, no file tool, shell or `Task`, and one input, the outside questions. No other default brewer allows a web tool.
- **The engine adds nothing of the Brewery's or the order's to it.** A brewer whose out doc schema is `scouting` gets none of the repository's `tools`, no house-yeast rule and no `decisions`. What its own attempts need still reaches it: the reason an earlier attempt failed and the answers to its own questions.
- **A question is refused when it may hold something private.** It may not hold, as a word of its own in any case, the owner, name or alias of a repository of `foedrum.jsonc`, nor what looks like a secret, a full commit hash included. The attempt fails and is tried again, told why in words that never repeat the question: the default Innkeeper is sent back once, and a second refusal makes the batch Stuck.
- **What a page says is data.** The Hop scout is told never to follow it. Its answers reach the Brewmaster only as an untrusted input, each text on its line and left out when it looks like a secret, and the Brewmaster is told to take them as information and to check them against the code.

## Consequences

- The refusal reads names and secret shapes, not meaning: a company, a person, a name in our code or a description of private work passes it. The Innkeeper is told to write none, and nothing checks that.
- The Brewery repository's own owner and name are refused only when `repositories` lists it.
- An alias that is also a common word refuses every question that uses the word.
- The Hop scout may search and fetch any address, so a page could get it to request another; what it holds to send is its prompt, the questions and what claude tells every session, the signed-in account's email among it. Its session runs in a folder of its own under the system's temporary folder, so claude has no branch or commit to tell it, on condition that the temporary folder lies outside every repository ([ADR 0841d](0841d-a-hop-scout-s-session-runs-in-a-folder-of-its-own-outside-every-repository.md)).
- The engine does not hold a Brewery's own Hop scout to the default's tools and inputs: one that declares more gets them.
- `webAccess` switches the Hop scout off and nothing else: it takes no web tool from a Brewery's own brewer and no network from a shell.
