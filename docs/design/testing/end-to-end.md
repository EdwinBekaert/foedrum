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

**What a step records of its files, proven by a person.** No test reaches GitHub, so a person proves the [record](../engine/events.md) and the [links](../humans/github.md) with two real orders on a ladder repository with a lens of its own.
Foedrum runs from a checkout, and the Brewery's checkout and that one are each at a commit that a remote branch of `origin` had at the last fetch, with `origin` on the Brewery's host for the Brewery's and on github.com for Foedrum's.

1. In the ladder repository, commit `.foedrum/lenses/diff/correctness.md`, a copy of `defaults/lenses/diff/correctness.md` with one line of its own, and merge it into the base.
   Its entry in `foedrum.jsonc` does not set `projectFiles` to `false`.
2. Order one small change there with the label `recipe:pint`, whose Taster reads that lens, and wait until the batch is on tap.
3. The first order must show:
   - in its status comment, under **Recipe, brewers and lenses**, `project/` before the lens, `project/diff/correctness`, linked to the file in the ladder repository at the commit the batch recorded as its base;
   - in the merge brief of its pull request, `project/diff/correctness` with the same link;
   - for the recipe and the brewers, `default/` or `brewery/` before each name: in the status comment a default linked under `defaults/` in Foedrum's repository and a Brewery's file into the Brewery, and in the merge brief both named with no link.
4. Set `projectFiles` to `false` on the repository's entry, leave the file where it is, and restart `foedrum serve`.
5. Order the same change again, as a new issue with the same label.
6. The second order must show, in its status comment and in the merge brief, `brewery/` before the lens when the Brewery has a `lenses/diff/correctness.md` of its own, else `default/`, and no `project/` before any name.
7. Read the first order's status comment and merge brief once more: they still say `project/diff/correctness`.

**Browser end-to-end tests** are not built yet.
From M8, when the dashboard exists, they are to use Playwright Test as a development dependency, subject to the admission checklist.
Browsers are to be downloaded by an explicit command, not an install script.
