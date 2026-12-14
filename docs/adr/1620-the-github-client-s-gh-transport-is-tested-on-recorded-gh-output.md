# 1620. The GitHub client's gh transport is tested on recorded gh output

Date: 2026-12-07 · Status: Accepted · Amends [0073](0073-github-only-through-gh-s-own-login.md) (the client tests through the real `gh` against a local fake GitHub in `test/integration/github-gh.test.ts`) and [0086](0086-the-test-layer-guard-refuses-integration-tests-that-can-start-the-real-gh.md) (`github-gh.test.ts` as one of the two places `gh` runs for real) · Amended by [1644](1644-the-serve-end-to-end-test-runs-on-the-fakes-and-no-test-starts-the-real-gh.md)

## Context
`test/integration/github-gh.test.ts` ran the GitHub client (`createGitHubClient`, `src/github/client.ts`) through the real `gh` against the local fake GitHub of `test/integration/fake-github-over-gh.ts`, with a synthetic login in a `GH_CONFIG_DIR` of its own (ADR 0073).
Its five tests checked a 200 with its headers and a 304 for its ETag, a 404 and a 204, a body sent on stdin with `GH_TOKEN` set and never used, GraphQL data and errors, and the error that names the login to make when gh has none.
#1419 aims at no test starting a tool; this one started gh.

`test/unit/github-client.test.ts` already held the command line the client hands gh, the body on stdin, the environment without the token variables, and the reading of each answer, on output written by hand to match what gh 2.102.0 printed (ADR 0073's Verification).
No unit test read gh's own printout of those answers.

## Decision
- **The client's calls are answered from gh's output recorded once.** `test/fixtures/gh/client/` holds what gh 2.102.0 printed to each call of the five scenarios, recorded by hand against the same fake GitHub with the same routes; its `README.md` names gh's version, the routes, the calls and how to record again.
  `test/helpers/recorded-gh.ts` answers the client's own `exec` from a recording by the call's arguments and input, each answer once; a call it holds no answer for fails as gh fails before GitHub answers.
- **`test/unit/github-client-recorded.test.ts` makes the five scenarios' calls** and asserts what the integration file asserted of Foedrum's code, and after each test that every call had its recorded answer and every recorded call was made.
  Its last test shows the recording failing an unanswered call and naming the calls no one made.
- **`test/integration/github-gh.test.ts` is deleted.**
  `test/integration/fake-github-over-gh.ts` stays: the opt-in real-claude test of `foedrum serve` imports it, and a recording again uses it.
  The pull request lists each assertion of the deleted file with the test that holds it, or says it is not run any more.

## Consequences
- No longer run anywhere: gh itself sending the client's request to GitHub, with its own login as the `authorization` header and the `x-github-api-version` the client named, and gh proxied to the fake.
  That is gh's behaviour; the arguments that ask for it stay unit-tested, and the opt-in serve test still runs gh against the fake.
- When gh changes what it prints, no test notices until the output is recorded again, as for the other recordings of tool output (#1419's comments leave a check on a new tool version to later work).
- CI's `check` job loses a test file of 0.6 s on Linux, 4.8 s on Windows and 0.9 s on macOS at the base; the unit suite gains six tests of a fraction of a second.

## Existing Brewery
Nothing by hand: no Brewery file, setting or behaviour changes.

## Alternatives considered
- **Keep the hand-written output of `test/unit/github-client.test.ts` as the only one:** it claims to be what gh printed, but nothing ties it to gh; a recording with its README says when and how it was made, and can be made again.
- **Record the whole fake GitHub's side too:** what gh sent is gh's behaviour, which Foedrum does not test.
