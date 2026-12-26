# The approved design of the Brewhouse

This folder is here for the sessions and brewers that build the Brewhouse, and is removed when the last of its issues is done (#2324).
It is a prototype: copy the layout, the wording, the states and the actions, never the code.

## What counts first

The Brewhouse ADR and the issue being built win over a page here.
The text of the ADR is a comment on #2317 until that issue adds its file.
So `Board` is called the Brew board, a Ready batch stands in Running as "not started yet", and the fonts ship with Foedrum.
A point an issue lists under "Settle first" is open, whatever a page shows.

## The pages

Look at the picture first.
Then read only the lines named here: every page repeats the same header, sample data and chat, which are built once.

| Page | What it shows | Issue | Its own lines |
|---|---|---|---|
| [Board](pages/Board.dc.html) ([picture](screens/Board.webp)) | the Brew board and the side drawer | #2317 | 76-123, 132-243, 949-1005 |
| [Waiting](pages/Waiting.dc.html) ([picture](screens/Waiting.webp)) | every stop with its choices | #2318 | 77-219, 483-555, 756-948 |
| [Batch](pages/Batch.dc.html) ([picture](screens/Batch.webp)) | the list, and one batch with its tabs | #2322 | 75-412, 477-496, 1140-1244, 1251-1367 |
| [Line](pages/Line.dc.html) ([picture](screens/Line.webp)) | every batch step by step | #2322 | 77-153, 860-887 |
| [Serve](pages/Serve.dc.html) ([picture](screens/Serve.webp)) | the output and health of serve | #2320 | 78-135, 838-908 |
| [Logs](pages/Logs.dc.html) ([picture](screens/Logs.webp)) | events and the audit | #2320 | 76-115, 823-860 |
| [Barkeeper](pages/Barkeeper.dc.html) ([picture](screens/Barkeeper.webp)) | the chat, decisions and rights | #2321 | 78-153, 451-612, 823-843 |
| [Settings](pages/Settings.dc.html) ([picture](screens/Settings.webp)) | recipes, brewers and every other setting | #2323 | 77-113, 120-134, 144-552, 1256-1928 |
| [GitHub](pages/GitHub.dc.html) ([picture](screens/GitHub.webp)) | repositories, pull requests and issues | #2324 | 77-133, 839-862 |
| [Stocktake](pages/Stocktake.dc.html) ([picture](screens/Stocktake.webp)) | the latest stocktake of a repository | #2324 | 78-113, 822-860 |
| [Tasting](pages/Tasting.dc.html) ([picture](screens/Tasting.webp)) | suggestions, reports and tasted entries | #2324 | 80-171, 877-892 |

- The look (colours, fonts, spacing) is in the `style` attributes of these lines and in the `<style>` element at the top.
- The header is above `<main>` in `pages/Board.dc.html`, and the chat below `</main>`.
- What a button does, its command and its question are in `acts` of each page's script; the texts per stop are in `waitInfo`, `stuckOf`, `learningVals` and `findingsVals`.
  They are the same on every page, so the lines above name them for `Waiting` only.
- `{{name}}` is a value the script at the end of the page fills in, and `<sc-if>` and `<sc-for>` show a part or repeat it.
- `pages/support.js` is a small stand-in that makes the pages clickable, and no part of the design: do not build on it.

To click through the pages, run this in this folder and open `http://127.0.0.1:8123/pages/Board.dc.html`.
They do not work when opened as a file.

```sh
python -m http.server 8123 --bind 127.0.0.1
```

## What opens, and what shows on hover

| Where | Pictures |
|---|---|
| A card on the Brew board, opened (#2317) | [running](screens/Board-card-running.webp), [findings to answer](screens/Board-card-findings.webp), [stuck](screens/Board-card-stuck.webp), [a plan to approve](screens/Board-card-plan.webp), [a button that asks first](screens/Board-cancel-asks.webp) |
| The header (#2317) | [jump to a batch](screens/Header-jump.webp), [the serve menu](screens/Header-serve-menu.webp) |
| Text on hover and on keyboard focus (#2317, #2322) | [agent](screens/Hover-agent.webp), [orders](screens/Hover-orders.webp), [checks](screens/Hover-checks.webp), [a brewer on a card](screens/Hover-brewer.webp), [a brewer on the line](screens/Hover-line-brewer.webp), [a check on the line](screens/Hover-line-check.webp) |
| Waiting for you (#2318) | [findings marked, ready to send](screens/Waiting-findings-marked.webp), [the stops only](screens/Waiting-stops.webp), [the pull requests only](screens/Waiting-pull-requests.webp) |
| The Barkeeper chat, on every page (#2321) | [open](screens/Chat-open.webp), [it proposes a command](screens/Chat-proposal.webp), [after a yes](screens/Chat-yes.webp), [after a right is handed over](screens/Chat-hand-over.webp) |
| The Barkeeper's own page (#2321) | [rights](screens/Barkeeper-rights.webp), [what stays yours](screens/Barkeeper-stays-yours.webp) |
| The tabs of a batch (#2322) | [session](screens/Batch-session.webp), [code changes](screens/Batch-code-changes.webp), [events](screens/Batch-events.webp), [plan](screens/Batch-plan.webp), [pull request](screens/Batch-pull-request.webp), [findings](screens/Batch-findings.webp), [verdict](screens/Batch-verdict.webp), [guest brief](screens/Batch-guest-brief.webp), [cleaned text](screens/Batch-cleaned-text.webp), [scope](screens/Batch-scope.webp) |
| Logs (#2320) | [audit](screens/Logs-audit.webp) |
| Settings (#2323) | [recipe editor](screens/Settings-recipe-editor.webp), [brewers](screens/Settings-brewers.webp), [brewer editor](screens/Settings-brewer-editor.webp), [models](screens/Settings-models.webp), [repositories](screens/Settings-repositories.webp), [schedules](screens/Settings-schedules.webp), [Brewery](screens/Settings-brewery.webp), [limits](screens/Settings-limits.webp), [people](screens/Settings-people.webp), [this machine](screens/Settings-this-machine.webp), [doctor](screens/Settings-doctor.webp), [kept branches](screens/Settings-kept-branches.webp) |
| Tasting (#2324) | [flight report](screens/Tasting-flight-report.webp), [tasting room](screens/Tasting-tasting-room.webp) |

- A dark hover card is a `.fd-pop` inside a `.fd-tip`; its text for a brewer or a check is in the script.
- Smaller texts are `title` attributes, which a picture cannot show.
  On the Brew board they are: each step dot ("green: running now", "docs: not yet"), the row of dots ("step 10 of 12: green"), the age of a card ("since 18:34") and the live dot in the header.
  In Settings each step of a recipe has one, with its brewer, model level and effort.

Two gaps of the prototype: `+ Order an issue` opens nothing yet, and the list under `Jump to` falls off the left edge of the screen.
Do not copy either.

## What is a sample

- Orders, findings, people, figures and the Barkeeper's answers are samples.
  Real data takes their place, and what Foedrum does not record is left out.
- `images/` holds the logo and the brewers' portraits, each named after its brewer.
- Google Fonts is linked for the pictures only: the Brewhouse fetches nothing from the network.
- Every button names a `foedrum` command and goes through the command registry.
  `takeover`, `lauter`, `resume` and `brew --take` need a terminal, so the page shows the command to copy.
- Not drawn on purpose: agents of other makers, an agent for each step, `foedrum taste`, and the Lab tech's proof of any program.
