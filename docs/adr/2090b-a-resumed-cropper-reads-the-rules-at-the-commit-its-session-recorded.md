# 2090b. A resumed cropper reads the rules at the commit its session recorded

Date: 2026-12-22 · Status: Accepted · Amends [2060](2060-a-curation-names-the-layer-of-its-rules-and-the-cropper-reads-every-layer.md) (without a checkout, a resumed attempt reads a repository's rules at the commit its session recorded, not at the base)

## Context
A resumed attempt reads no inputs again, so the rules its curations are checked against are read again for the check.
A cropper without checkouts read them at the base, which may have moved since its session was shown them.
A rule retired or renamed in between made a curation of it refused.

## Decision
- A resumed cropper without checkouts reads each repository's rules at the commit the system map recorded on the first attempt of its session that recorded one.
- Where no commit was recorded for a repository, it reads the base.
- A cropper with checkouts still reads at the commit of its checkout.

## Consequences
- The recorded commit is the one the system map held when that attempt was planned, so it can differ from the one its rules were read at when the base moved in between or the map could not be read again.
- The rules the Brewery's own files hold are not read at a recorded commit.
- No event gains a field, and an existing Brewery changes nothing.
