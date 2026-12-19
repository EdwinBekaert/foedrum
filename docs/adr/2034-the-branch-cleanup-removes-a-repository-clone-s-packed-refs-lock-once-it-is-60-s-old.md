# 2034. The branch cleanup removes a repository clone's packed-refs.lock once it is 60 s old

Date: 2026-12-19 · Status: Accepted · Amends [0351](0351-the-clone-s-packed-refs-lock-is-stale-under-the-writer-lock-unless-a-local-target-shares-the-clone.md) (when Foedrum removes a `packed-refs.lock` in a clone a local target shares: the branch cleanup now does too, by its age)

## Context
Each delete of a branch takes `packed-refs.lock`, so one that a stopped git left in a repository clone fails every delete of the cleanup (#2034): a batch's cleanup kept 33 branches until the file was removed by hand.
Only the state branch cleared that file (ADR 0351), under its writer lock and in the Brewery's clone.
The gits of a repository clone take no lock of Foedrum's that would tell whether one of them runs.

## Decision
- The cleanup of a repository clone removes `packed-refs.lock` from the clone's common git folder before it deletes branches, once the file is 60 s old, the age the same cleanup gives a stale `index.lock` (`removeStaleLock`), and says so in one line with the path.
- This holds for every clone the cleanup works in: a managed clone, the user's clone of a `local` repository, and the Brewery's checkout when a local target shares it.
- A younger lock is kept, and each delete it fails says to delete that file once no git runs in the clone.
- The age is fixed: no configuration reads it.
- The state branch's start and flush do as ADR 0351 has them.

## Consequences
- A leftover lock younger than 60 s fails that cleanup's deletes; a later cleanup removes it.
- A git that holds `packed-refs.lock` for over 60 s, the user's own in a local clone included, can have it removed while it runs, with the risk ADR 0351 describes.
- Existing Brewery: nothing by hand.

## Alternatives considered
- **A lock of Foedrum's around the clone's ref writes:** it would not cover the user's own gits, nor a git that outlives a killed `foedrum serve`.
- **An age set in configuration:** the cleanup runs per repository clone, not per recipe, and no case asks for another age.
- **Leave the lock and only name it:** every cleanup of that clone then fails until a person acts.
