# 2091b. laterRoundAfter is refused on a recipe that is no guest's

Date: 2026-12-22 · Status: Accepted · Amends [2058](2058-serve-starts-the-later-round-of-a-reviewed-pull-request-once-it-is-ready-green-and-quiet.md) (a recipe without `guest: true` may not set `laterRoundAfter`)

## Context
2058 makes `laterRoundAfter` a field of the guest-tasting recipe, the one recipe serve reads it from.
The loader accepted it on any recipe, so a value set on another did nothing and nothing said so.

## Decision
- **The loader refuses `laterRoundAfter` on a recipe without `"guest": true`,** with the other problems of that recipe.

## Consequences
- An existing Brewery needs no hand change: the recipes Foedrum ships set no `laterRoundAfter`, and a Brewery that sets it where 2058 puts it, on its guest-tasting recipe, loads as before.
- A Brewery that set it on a recipe that is no guest's is now told, and removes a line that never had an effect.
- A guest recipe of another name may still set it, though serve reads only the one named guest-tasting.
