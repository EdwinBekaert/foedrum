# End-to-end tests

**The end-to-end proof** is `npm run demo`, run by `test/integration/demo.test.ts` in `npm run test:integration` on every CI leg ([ADR 0551](../../adr/0551-nip-test-ts-goes-and-the-demo-is-the-end-to-end-proof.md)).
A labelled issue in a throwaway Brewery becomes a pull request through serve's own Cellar, with Pint's steps from `defaults/` in the demo Brewery's own recipe, killed mid-attempt and started again.
No recipe gets an end-to-end test of its own.
`npm run demo -- ladder`, run by `test/integration/demo-ladder.test.ts`, brews one order across a library and an application the same way, through the release that bumps the application ([ADR 0294](../../adr/0294-npm-run-demo-ladder-walks-an-order-across-two-repositories.md)).
These two are the only tests that start a real tool ([ADR 1673](../../adr/1673-only-the-demo-s-two-tests-start-a-real-tool.md)).

- **Real:** git, the attempt worktrees, the target's own test command in the check steps, the red proof, the guard, the route input and the push.
- **Faked:** GitHub is the demo's in-process code host.
  The brewers are scripted (`scripts/demo/brewer.ts` over the Nip fixture, `test/helpers/nip-fixture.ts`).
  So the run is deterministic and needs no login or model.
- What the demo walks through, and why each step: [the demo's rules](../../../.claude/rules/demo.md).

```mermaid
flowchart LR
  I["A labelled issue on the fake code host"] --> S["serve's Cellar with Pint's steps"]
  S --> B["Scripted brewers commit"]
  B --> C["Real git, checks, red proof and guard"]
  C --> P["The push, real"]
  P --> R["A pull request on the fake code host"]
```

What a run of Pint itself shows and the demo's recipe does not (the acceptance Taster's checklist and lens, the Cellarman's route input with the failed check's TAP line, the bottle branch's commits and the pull request's one-line body) is a unit test on the fakes, `test/unit/pint-serve-run.test.ts`: `runServe` with the fake code host, `fakeWorktrees` over `snapshotGit` and `node --test` TAP recorded once ([ADR 0551](../../adr/0551-nip-test-ts-goes-and-the-demo-is-the-end-to-end-proof.md)).

`foedrum brew`'s run of a Brewery is held by the demo's second order in `test/integration/demo.test.ts` ([ADR 0367](../../adr/0367-the-demo-s-second-order-holds-what-foedrum-brew-s-integration-test-held.md)).
`problemsOf` (`scripts/demo/core.ts`) fails the run when:
- the code host has no pull request from that order's bottle branch into `main`;
- or the branch does not end at the Cellarman's third fix.

`foedrum brew`'s own logic is tested on fakes in `test/unit/brew.test.ts`.

**Browser end-to-end tests** are not built yet.
From M8, when the dashboard exists, they are to use Playwright Test as a development dependency, subject to the admission checklist.
Browsers are to be downloaded by an explicit command, not an install script.
