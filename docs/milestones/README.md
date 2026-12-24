# Milestones

Foedrum is built in milestones. Each one ends with an exit criterion that a test or a real run
proves, not with a list of tasks. They are tracked as
[GitHub milestones](https://github.com/EdwinBekaert/foedrum/milestones). Each closed milestone
has a page here that says what it built, written by its last call.

Closing a milestone starts with `/brew-last-call <milestone>` in Claude Code
(`.claude/skills/brew-last-call/`): it proposes what to do with the milestone's open issues,
writes or updates the milestone's page, checks the design pages against its ADRs, audits and measures Foedrum's own instruction files, and
puts every proposed change in one draft pull request. The skill says what the page holds. The milestone closes after that pull request is merged and no open issue blocks its exit
criterion.

| Milestone | Builds | Exit criterion | Status |
|---|---|---|---|
| [M0 — Foundations](m0.md) | The engine underneath everything: event store, state machine, supervisor, driver, fake runner, platform layer, property and chaos tests, CI on three platforms | 1,000 chaos runs with random engine kills: no lost or duplicated side effects, no silent stalls | Closed 2026-10-17 |
| [M1 — First pour](m1.md) | Polling intake, the Pint recipe (test-first), the claude CLI runner, worktrees from local clones, gravity readings, an opened pull request, a status comment | A real issue in a test Brewery becomes a pull request end to end, covered by an automated E2E test on all three platforms | Closed 2026-10-23 |
| [M2 — The ladder](m2.md) | Brewer and recipe files, routing by label and the Innkeeper, sub-orders per repository, bottling, code and release dependencies, Conditioning, rewind, tasting, loops, commands, budgets, house yeast | An order across two repositories, where the second needs a release of the first, ends with two linked pull requests and the version bump | Closed 2026-11-09 |
| [M3 — Open doors](m3.md) | README, docs, trusted publishing, contribution guide and CLA, trademark policy, the repository public | The repository is open to read and to contributors: the contribution guide, the CLA with its check, the trademark policy and the README are merged | Closed 2026-11-15 |
| [M4 — Blind tasting](m4.md) | The tasting room, `tasting-room/`, with the Flight's orders in `tasting-room/orders/` ([ADR 0404](../adr/0404-the-flight-s-tasting-room-is-a-folder-of-orders-each-proved-by-its-hidden-tests.md), [ADR 0410](../adr/0410-the-tasting-room-holds-all-benchmark-material-a-folder-per-kind.md)), the Flight runner, reports, a `tasted` list in `models.jsonc`, and tasting suggestions (#1141, #1142) | A person picks a tasting suggestion and gets a model-upgrade pull request with the evaluation report | Closed 2026-12-14 |
| [M5 — Strong ales](m5.md) | Larger recipes at scale, the Infection check of claimed bug reports, the Lab tech's proof of a change with screenshots and video, managed clones, GitHub App auth, packs | A claimed bug report is brewed to a pull request with a failing test and its fix, or stops with a verdict and its evidence | Closed 2026-12-24 |
| M6 — Collab brews | Interchangeable agents (an agent per step, #1599, and an adapter per agent, #1600), Claude on a subscription or the API, an OpenAI and a Google agent, and the Foedrum consultant | Each agent and the consultant is proved for real in its own work | Open |
| M7 — Proofs and evals | The Lab tech's proof that a change works, for any program (#762), measuring models and setups on real orders, `foedrum taste` (#1143), and real runs of Security stocktake, Pilot batch and Guest tasting in the ladder repositories (#2245) | Draft: a command-line change, a C# app, a library and a screen each get a pull request with proof the engineer can judge | Open |
| M8 — Brewhouse | A local dashboard, the tasting log, diagnostics, browser E2E, a visual recipe editor | A live board of all batches, and a recipe edited visually and saved as a pull request | Open |
| M9 — Public launch | Upgrades for existing Breweries, the demo recording, a confidence period of real use, the first npm publish | Real issues brewed over two weeks each end in a merged pull request or a clean stop with its reason, none hangs or loses work; then `npx foedrum init` works on Windows, macOS and Linux from the published package | Open |

The words (Brewery, order, batch, brewer, bottle, on tap) are in the [glossary](../glossary.md).
