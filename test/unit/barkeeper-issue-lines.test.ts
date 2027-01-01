// What the issue commands, `send-back` and the overview do off their main path: the refusals, a
// command run again, a person's own command and a right taken back halfway. Through runCli with a
// fake GitHub: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Overview } from '../../src/cli/overview.ts';
import { type CliContext, type CliResult, runCli } from '../../src/cli/run.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openedTickets } from '../../src/engine/issue-ledger.ts';
import { MAX_BODY } from '../../src/engine/pull-request.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import { MAX_REVIEW_TEXT_LENGTH } from '../../src/schemas/events.ts';
import { append, BARKEEPER, eventsOf } from '../helpers/barkeeper.ts';
import {
  BREWERY,
  commentsOn,
  GROUPED,
  githubWith,
  issueDesk,
  issuesConfig,
  onTap,
  recordedReviews,
  refused,
  sendBackRecipes,
  storeWithRights,
  stuckOnChecks,
  succeeds,
  typed,
  WHY,
} from '../helpers/barkeeper-issues.ts';
import { failedStop, RECIPE_QUESTION, recipeStop } from '../helpers/barkeeper-stops.ts';
import { breweryConfig } from '../helpers/brewery-config.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { barkeeperDecidedEvent, eventBuilders, rightRevokedEvent } from '../helpers/events.ts';
import { type FakeGitHub, fakeGitHub } from '../helpers/fake-github.ts';
import { firstHead, fixPullRequest, openedOnTap, pushed } from '../helpers/open-pull-request.ts';

/** A value the secret scan takes for a key, built here so that no file holds one. */
const KEY = ['ghp', 'aB3dE6gH9jK2mN5pQ8sT1vW4yZ7cF0hL3nR6'].join('_');

const group = ['group', 'One ticket', '3', '5'];

/** `argv` as a person types it at the terminal, with no reason. */
const person = (
  store: EventStore,
  github: FakeGitHub,
  argv: readonly string[],
  overrides: Partial<CliContext> = {},
): Promise<CliResult> =>
  runCli(
    argv,
    storeCliContext(store, sendBackRecipes(), {
      config: () => issuesConfig,
      claims: () => github.host,
      issueMarks: () => issueDesk(github),
      ...overrides,
    }),
  );

describe('a command on issues that is refused', () => {
  it('takes the issues of one repository, and two different ones at least', async () => {
    const store = storeWithRights(['group']);
    const github = githubWith(BREWERY, [3]);
    refused(await typed(store, github, ['group', 'One', '3', 'web#3']), /one repository/);
    refused(await typed(store, github, ['group', 'One', '3', '3']), /two different/);
  });

  it('says so where foedrum.jsonc names no Brewery, or nothing reaches GitHub', async () => {
    const store = storeWithRights(['close']);
    const github = githubWith(BREWERY, [3]);
    const unnamed = BreweryConfig.parse(
      breweryConfig({ brewery: undefined, users: ['alice'], repositories: {} }),
    );
    refused(await typed(store, github, ['close', '3'], { config: () => unnamed }), /brewery/i);
    // A context that was given no way to write issues.
    const unreached = storeCliContext(store, sendBackRecipes(), { config: () => issuesConfig });
    refused(await runCli(['close', '3'], unreached), /nothing here reaches GitHub/);
  });

  const originals: Record<string, [(github: FakeGitHub) => void, RegExp]> = {
    'a deleted issue': [(github) => (github.issue(BREWERY, 5).state = 'gone'), /#5 was deleted/],
    'a pull request': [(github) => (github.issue(BREWERY, 5).pullRequest = true), /pull request/],
    'a closed issue': [(github) => (github.issue(BREWERY, 5).state = 'closed'), /#5 is closed/],
    'an issue another ticket holds': [
      (github) => github.issue(BREWERY, 5).labels.push(GROUPED),
      /another ticket holds it/,
    ],
    'more than GitHub takes': [
      (github) => (github.issue(BREWERY, 5).body = 'long '.repeat(14_000)),
      /too long/,
    ],
  };

  for (const [what, [changed, saying]] of Object.entries(originals)) {
    it(`opens no ticket over ${what}`, async () => {
      const github = githubWith(BREWERY, [3, 5]);
      changed(github);
      refused(await typed(storeWithRights(['group']), github, group), saying);
      assert.deepEqual(github.opened(BREWERY), []);
    });
  }

  it('opens no ticket over an issue whose batch has not ended', async () => {
    const github = githubWith(BREWERY, [3, 5]);
    const store = storeWithRights(['group']);
    append(store, [eventBuilders['batch.ordered']({ batchId: '5-1', order: { issue: 5 } })]);
    refused(await typed(store, github, group), /5-1.*cancel it first/);
  });

  it('opens a ticket over an issue whose batch has ended', async () => {
    const github = githubWith(BREWERY, [3, 5]);
    const store = storeWithRights(['group']);
    append(store, [
      eventBuilders['batch.ordered']({ batchId: '5-1', order: { issue: 5 } }),
      eventBuilders['batch.cancelled']({ batchId: '5-1' }),
    ]);
    succeeds(await typed(store, github, group));
    assert.equal(github.opened(BREWERY).length, 1);
    assert.ok(github.issue(BREWERY, 5).labels.includes(GROUPED));
  });

  it('adds no label that looks like a key', async () => {
    const github = githubWith(BREWERY, [3]);
    refused(await person(storeWithRights([]), github, ['label', '3', KEY]), /label looks like/);
    assert.deepEqual(github.issue(BREWERY, 3).labels, []);
  });

  it('does not close an issue someone else closed', async () => {
    const github = githubWith(BREWERY, [3]);
    github.issue(BREWERY, 3).state = 'closed';
    refused(await typed(storeWithRights(['close']), github, ['close', '3']), /closed already/);
    assert.deepEqual(commentsOn(github, BREWERY, 3), []);
  });

  it('files no text longer than GitHub takes', async () => {
    const github = fakeGitHub();
    const store = storeWithRights(['file']);
    const long = 'long '.repeat(14_000);
    refused(await typed(store, github, ['file', 'A title', long]), /too long/);
    assert.deepEqual(github.opened(BREWERY), []);
  });

  it('files a text that makes the body exactly as long as GitHub takes', async () => {
    const github = fakeGitHub();
    const store = storeWithRights([]);
    const file = (text: string) => person(store, github, ['file', 'A title', text]);
    // What the command adds around a text, read off the issue of a text of one character.
    succeeds(await file('x'));
    const around = (github.opened(BREWERY)[0]?.body.length ?? 0) - 1;

    succeeds(await file(`${'long '.repeat(14_000).slice(0, MAX_BODY - around - 1)}.`));

    assert.equal(github.opened(BREWERY)[1]?.body.length, MAX_BODY);
  });

  it('neither labels nor closes a deleted issue', async () => {
    const github = githubWith(BREWERY, [3]);
    github.issue(BREWERY, 3).state = 'gone';
    const store = storeWithRights(['label', 'close']);
    refused(await typed(store, github, ['label', '3', 'bug']), /#3 was deleted/);
    refused(await typed(store, github, ['close', '3']), /#3 was deleted/);
  });

  it('records nothing done where the right was taken back while GitHub was written', async () => {
    const github = fakeGitHub();
    const store = storeWithRights(['file']);
    const desk = issueDesk(github);
    const result = await typed(store, github, ['file', 'A title', 'A text.'], {
      issueMarks: () => ({
        ...desk,
        openIssue: async (repo, title, body, labels) => {
          append(store, [rightRevokedEvent({ kind: 'file' })]);
          return desk.openIssue(repo, title, body, labels);
        },
      }),
    });
    refused(result, /foedrum grant file/);
    assert.ok(!eventsOf(store).some(({ type }) => type === 'effect.applied'));
  });
});

describe('a command on issues run again once it was done', () => {
  it('opens no second ticket and no second issue', async () => {
    const github = githubWith(BREWERY, [3, 5]);
    const store = storeWithRights(['group', 'file']);
    const file = ['file', 'A title', 'A text.'];
    for (const argv of [group, file]) succeeds(await typed(store, github, argv));
    const opened = github.opened(BREWERY).length;

    // The same issues, named in another order, are the same ticket.
    const reordered = ['group', 'One ticket', '5', '3'];
    assert.match((await typed(store, github, reordered)).stdout, /are in #\d+ already/);
    assert.match((await typed(store, github, file)).stdout, /filed already as #\d+/);
    assert.equal(github.opened(BREWERY).length, opened);
  });

  it('says an issue carries the labels already, and adds them again once one was taken off', async () => {
    const github = githubWith(BREWERY, [3]);
    const store = storeWithRights(['label']);
    const label = ['label', '3', 'bug'];
    succeeds(await typed(store, github, label));
    assert.match((await typed(store, github, label)).stdout, /carries bug already/);

    github.issue(BREWERY, 3).labels.length = 0;
    succeeds(await typed(store, github, label));
    assert.deepEqual(github.issue(BREWERY, 3).labels, ['bug']);
    assert.equal(commentsOn(github, BREWERY, 3).filter((body) => body.includes(WHY)).length, 2);
  });

  it('adds the labels again once only one of them was taken off', async () => {
    const github = githubWith(BREWERY, [3]);
    const store = storeWithRights(['label']);
    const label = ['label', '3', 'bug', 'docs'];
    succeeds(await typed(store, github, label));
    github.issue(BREWERY, 3).labels = ['bug'];

    succeeds(await typed(store, github, label));

    assert.deepEqual(github.issue(BREWERY, 3).labels, ['bug', 'docs']);
  });

  it('takes the same labels in another order for the same command', async () => {
    const github = githubWith(BREWERY, [3]);
    const store = storeWithRights(['label']);
    succeeds(await typed(store, github, ['label', '3', 'docs', 'bug']));

    const again = await typed(store, github, ['label', '3', 'bug', 'docs']);

    assert.match(again.stdout, /carries bug, docs already/);
    assert.equal(commentsOn(github, BREWERY, 3).filter((body) => body.includes(WHY)).length, 1);
  });
});

describe('the tickets the log holds', () => {
  it('are what file and group opened alone, not what was labelled or closed', async () => {
    const github = githubWith(BREWERY, [3, 5, 7, 9]);
    const store = storeWithRights(['group', 'file', 'label', 'close']);
    succeeds(await typed(store, github, ['label', '7', 'bug']));
    succeeds(await typed(store, github, ['close', '9']));
    succeeds(await typed(store, github, group));
    succeeds(await typed(store, github, ['file', 'A title', 'A text.']));

    const log = createCommandLog({ store, recipes: sendBackRecipes() });
    // The group's ticket with its originals, then the filed one with none, each by both its names.
    const [grouped, filed] = github.opened(BREWERY).map(({ number }) => number);
    assert.deepEqual(
      [...openedTickets(log.state())],
      [
        [`#${grouped}`, [3, 5]],
        [`${BREWERY}#${grouped}`, [3, 5]],
        [`#${filed}`, []],
        [`${BREWERY}#${filed}`, []],
      ],
    );
  });
});

describe("a person's command on issues", () => {
  const commands: Record<string, readonly string[]> = {
    group,
    file: ['file', 'A title', 'A text.'],
    label: ['label', '7', 'bug'],
    close: ['close', '9'],
  };

  for (const [name, argv] of Object.entries(commands)) {
    it(`records who gave ${name} and from where`, async () => {
      const github = githubWith(BREWERY, [3, 5, 7, 9]);
      const store = storeWithRights([]);

      succeeds(await person(store, github, [...argv, '--via', 'plugin'], { user: () => 'bea' }));

      // Each event of the command that names a giver or a surface, the same pair on all of them.
      const given = eventsOf(store).flatMap((event) =>
        'by' in event || 'via' in event
          ? [`${'by' in event ? event.by : '?'} via ${'via' in event ? event.via : '?'}`]
          : [],
      );
      assert.deepEqual([...new Set(given)], ['bea via plugin']);
    });
  }
});

describe('what is posted', () => {
  it("leaves out a line that looks like a key, of a filed text and of a reporter's", async () => {
    const github = githubWith(BREWERY, [3, 5]);
    github.issue(BREWERY, 5).body = `It fails.\nMy key is ${KEY}\nPlease look.`;
    const store = storeWithRights(['group', 'file']);
    succeeds(await typed(store, github, group));
    // A person's own words are not refused as the Barkeeper's are, so the filter is what holds.
    succeeds(await person(store, github, ['file', 'A title', `Seen:\n${KEY}`]));

    const bodies = github.opened(BREWERY).map(({ body }) => body);
    assert.equal(bodies.length, 2);
    assert.ok(!bodies.join('\n').includes(KEY));
    assert.match(bodies[0] ?? '', /It fails\.\n\[left out[^\n]*\]\nPlease look\./);
  });

  it("quotes each Foedrum marker of a filed text and of a reporter's", async () => {
    const markers = ['<!-- foedrum:["b9","order.issue"] -->', '<!-- foedrum:["b8","ticket"] -->'];
    const quoted = [
      '<!-- foedrum-quoted:["b9","order.issue"] -->',
      '<!-- foedrum-quoted:["b8","ticket"] -->',
    ];
    const github = githubWith(BREWERY, [3, 5]);
    github.issue(BREWERY, 5).body = markers.join('\n');
    const store = storeWithRights(['group', 'file']);
    succeeds(await typed(store, github, group));
    succeeds(await typed(store, github, ['file', 'A title', `Seen:\n${markers.join('\n')}`]));

    const bodies = github.opened(BREWERY).map(({ body }) => body);
    assert.equal(bodies.length, 2);
    for (const body of bodies) {
      assert.ok(body.includes(quoted.join('\n')), body);
      for (const marker of markers) assert.ok(!body.includes(marker), body);
    }
  });

  it('leaves a title that looks like a key out of the issue it files', async () => {
    const github = fakeGitHub();

    succeeds(await person(storeWithRights([]), github, ['file', `Seen ${KEY}`, 'A text.']));

    assert.match(github.opened(BREWERY)[0]?.title ?? '', /^\[left out[^\n]*\]$/);
  });

  it('quotes a Foedrum marker in the title of the issue it files', async () => {
    const github = fakeGitHub();
    const title = 'About <!-- foedrum:["b9","order.issue"] -->';

    succeeds(await person(storeWithRights([]), github, ['file', title, 'A text.']));

    assert.equal(
      github.opened(BREWERY)[0]?.title,
      'About <!-- foedrum-quoted:["b9","order.issue"] -->',
    );
  });

  it('keeps a line that names a full commit hash', async () => {
    const github = fakeGitHub();
    const line = `Broken since ${'a1b2c3d4'.repeat(5)}.`;

    succeeds(await person(storeWithRights([]), github, ['file', 'A title', line]));

    assert.equal(github.opened(BREWERY)[0]?.body.split('\n')[0], line);
  });

  it('gives no reason for a person, who types none', async () => {
    const github = githubWith(BREWERY, [3, 5, 7, 9]);
    const store = storeWithRights([]);
    succeeds(await person(store, github, group));
    succeeds(await person(store, github, ['file', 'A title', 'A text.']));
    succeeds(await person(store, github, ['label', '7', 'bug']));
    succeeds(await person(store, github, ['close', '9']));

    for (const { body } of github.opened(BREWERY)) assert.doesNotMatch(body, /because/);
    assert.deepEqual([commentsOn(github, BREWERY, 7), commentsOn(github, BREWERY, 9)], [[], []]);
  });
});

const sendBack = (store: EventStore, note: string): Promise<CliResult> =>
  typed(store, fakeGitHub(), ['send-back', 'api#12', note], {
    recipes: () => sendBackRecipes(),
  });

describe('a send-back that is refused or cut', () => {
  it('records a note without its line that looks like a key', async () => {
    const store = onTap();
    const note = `Name the flag.\n${KEY}`;
    succeeds(await person(store, fakeGitHub(), ['send-back', 'api#12', note]));

    assert.match(recordedReviews(store)?.reviews[0]?.body ?? '', /^Name the flag\.\n/);
    assert.ok(!JSON.stringify(eventsOf(store)).includes(KEY));
  });

  it('takes no note with nothing a brewer may read, and none past what a review holds', async () => {
    const store = onTap();
    const own = await person(store, fakeGitHub(), ['send-back', 'api#12', KEY]);
    refused(own, /says nothing/);
    refused(await sendBack(store, 'word '.repeat(900)), /longer than/);
    assert.equal(recordedReviews(store), undefined);
  });

  it('takes a note of exactly the longest length a review keeps', async () => {
    const store = onTap();
    const note = `${'word '.repeat(799)}words`;
    assert.equal(note.length, MAX_REVIEW_TEXT_LENGTH);

    succeeds(await sendBack(store, note));

    assert.equal(recordedReviews(store)?.reviews[0]?.body, note);
  });

  it('sends back through the latest batch that opened the pull request', async () => {
    const store = onTap();
    append(store, [eventBuilders['batch.cancelled']({ batchId: 'b1' }), ...openedOnTap('b2')]);

    succeeds(await sendBack(store, 'A note.'));

    assert.equal(recordedReviews(store)?.batchId, 'b2');
  });

  it('takes the same note once, and no more notes than a record keeps', async () => {
    const store = onTap();
    for (const note of ['one', 'two', 'three', 'four', 'five']) {
      succeeds(await sendBack(store, note));
    }
    refused(await sendBack(store, 'one'), /already waits/);
    refused(await sendBack(store, 'six'), /5 notes already wait/);
    assert.deepEqual(
      recordedReviews(store)?.reviews.map(({ body }) => body),
      ['one', 'two', 'three', 'four', 'five'],
    );
  });

  it('counts the reviews of GitHub a note pushes out of the record', async () => {
    const store = onTap();
    const reviews = [81, 82, 83, 84, 85].map((id) => ({
      id,
      by: 'alice',
      body: `Remark ${id}`,
      comments: [],
    }));
    append(store, [
      eventBuilders['pull_request.reviews_read']({
        batchId: 'b1',
        pullRequest: fixPullRequest,
        reviews,
        more: 2,
      }),
    ]);
    succeeds(await sendBack(store, 'Mine first.'));

    const latest = recordedReviews(store);
    assert.equal(latest?.reviews[0]?.body, 'Mine first.');
    assert.equal(latest?.reviews.length, 5);
    assert.equal(latest?.more, 3);
  });

  it("names a pull request of the Brewery's own by its number alone", async () => {
    const store = onTap();
    refused(await typed(store, fakeGitHub(), ['send-back', '#12', 'A note.']), /: #12 is no pull/);
    assert.equal(recordedReviews(store), undefined);
  });

  it('finds the pull request past a batch that opened none', async () => {
    const store = onTap();
    append(store, [eventBuilders['batch.ordered']({ batchId: '7-1', order: { issue: 7 } })]);
    succeeds(await sendBack(store, 'A note.'));
    assert.equal(recordedReviews(store)?.batchId, 'b1');
  });

  it('sends nothing back while its batch is Stuck', async () => {
    const store = onTap();
    append(store, [stuckOnChecks()]);
    refused(await sendBack(store, 'A note.'), /Stuck.*see foedrum stuck/);
  });

  it("sends nothing back once the branch is no longer the batch's, nor from an unknown alias", async () => {
    const store = onTap();
    append(store, [pushed('b1', firstHead, 2, { gone: true })]);
    refused(await sendBack(store, 'A note.'), /no open pull request/);
    refused(await typed(store, fakeGitHub(), ['send-back', 'no#12', 'A note.']), /alias no/);
    assert.equal(recordedReviews(store), undefined);
  });
});

describe("foedrum barkeeper --json, the overview's lists", () => {
  it('gives an entry for each stop and each right, and empty lists for the rest', async () => {
    const store = storeWithRights(['retry']);
    append(store, failedStop());
    const context = storeCliContext(store, sendBackRecipes());
    const result = await runCli(['barkeeper', '--json'], context);
    succeeds(result);
    const overview = JSON.parse(result.stdout) as Overview;
    assert.equal(overview.waits.length, 1);
    assert.match(JSON.stringify(overview.waits[0]), /b1.*attempts_exhausted/);
    assert.equal(overview.rights.length, 1);
    assert.match(JSON.stringify(overview.rights[0]), /retry/);
    assert.deepEqual([overview.decided, overview.brewing], [[], []]);
  });

  it('gives the questions of a stop, a decision on everything and no cancelled batch', async () => {
    const store = storeWithRights([]);
    const onTapToo = openedOnTap('b2', 'ale', firstHead, fixPullRequest);
    append(store, [...recipeStop(), ...onTapToo, barkeeperDecidedEvent({ order: 'all' })]);
    const overview = async () => {
      const context = storeCliContext(store, sendBackRecipes());
      const result = await runCli(['barkeeper', '--json'], context);
      succeeds(result);
      return JSON.parse(result.stdout) as Overview;
    };

    const before = await overview();
    assert.equal(before.decided[0]?.order, 'all');
    assert.ok(before.waits[0]?.questions.includes(RECIPE_QUESTION));
    assert.equal(before.pullRequests.length, 1);

    // Cancelled once it was Stuck on the pull request, which stays open on GitHub.
    append(store, [
      stuckOnChecks('b2', ['retry', 'cancel']),
      eventBuilders['batch.cancelled']({ batchId: 'b2' }),
    ]);
    assert.deepEqual((await overview()).pullRequests, []);
  });

  it('counts nothing where there is no event store', async () => {
    const result = await runCli(
      ['barkeeper', '--json'],
      storeCliContext(storeWithRights([]), sendBackRecipes(), { openStore: () => undefined }),
    );
    succeeds(result);
    assert.deepEqual((JSON.parse(result.stdout) as Overview).waits, []);
  });
});
