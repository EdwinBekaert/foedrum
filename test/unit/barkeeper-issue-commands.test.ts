// `foedrum file`, `label` and `close` from the Barkeeper: each posts its reason, acts only in the
// repositories the Brewery names, needs its right and does nothing twice. Through runCli with a
// fake GitHub: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CliContext } from '../../src/cli/run.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { emptyState } from '../../src/engine/fold.ts';
import { isBreweryOrder } from '../../src/engine/intake.ts';
import { mayBeCandidate, type TargetIssue } from '../../src/engine/issue-claims.ts';
import type { NipIssue } from '../../src/engine/nipper.ts';
import { append, eventsOf } from '../helpers/barkeeper.ts';
import {
  BREWERY,
  commentsOn,
  GROUPED,
  githubWith,
  issueDesk,
  issuesConfig,
  LOGIN,
  refused,
  sendBackRecipes,
  storeWithRights,
  succeeds,
  typed,
  WEB,
  WHY,
} from '../helpers/barkeeper-issues.ts';
import { history } from '../helpers/barkeeper-stands.ts';
import { eventBuilders } from '../helpers/events.ts';
import { type FakeGitHub, fakeGitHub } from '../helpers/fake-github.ts';
import { openedOnTap } from '../helpers/open-pull-request.ts';

/** Every call that reached GitHub. */
const calls = (github: FakeGitHub): number =>
  [...github.calls.values()].reduce((sum, count) => sum + count, 0);

const stateOf = (github: FakeGitHub, repo: string, number: number): string =>
  github.issue(repo, number).state ?? 'open';

/** How often the reason was posted as a comment on `repo#number`. */
const reasons = (github: FakeGitHub, repo: string, number: number): number =>
  commentsOn(github, repo, number).filter((body) => body.includes(WHY)).length;

const TITLE = 'The footer names last year';
const BODY = 'The footer of each page names last year.';
const file = ['file', TITLE, BODY];

describe('a command of the Barkeeper on an issue', () => {
  it('files an issue in the Brewery with its title, its text and the reason', async () => {
    const github = fakeGitHub();
    succeeds(await typed(storeWithRights(['file']), github, file));

    const [issue, ...others] = github.opened(BREWERY);
    assert.deepEqual(others, []);
    assert.equal(issue?.title, TITLE);
    assert.ok(issue?.body.includes(BODY));
    const posted = [issue?.body ?? '', ...commentsOn(github, BREWERY, issue?.number ?? 0)];
    assert.ok(posted.join('\n').includes(WHY), 'the reason is not posted');
    assert.deepEqual(github.issue(BREWERY, issue?.number ?? 0).labels, []);
    assert.deepEqual(github.opened(WEB), []);
  });

  it('files an issue in the repository --repo names', async () => {
    const github = fakeGitHub();
    succeeds(await typed(storeWithRights(['file']), github, [...file, '--repo', 'web']));

    assert.deepEqual(
      github.opened(WEB).map(({ title }) => title),
      [TITLE],
    );
    assert.deepEqual(github.opened(BREWERY), []);
  });

  it('labels an issue and posts why', async () => {
    const github = githubWith(WEB, [3]);
    const store = storeWithRights(['label']);
    succeeds(await typed(store, github, ['label', 'web#3', 'bug', 'ui']));

    assert.deepEqual(github.issue(WEB, 3).labels.toSorted(), ['bug', 'ui']);
    assert.equal(reasons(github, WEB, 3), 1);
    assert.equal(stateOf(github, WEB, 3), 'open');
  });

  it('gives no issue a label that would order it', async () => {
    const github = githubWith(WEB, [3]);
    Object.assign(github.issue(BREWERY, 3), { title: 'Report 3', body: 'x' });
    const store = storeWithRights(['label']);
    for (const [issue, labels] of [
      ['3', ['recipe:pale']],
      ['3', ['bug', 'RECIPE:pale']],
      ['web#3', ['Foedrum:Brew']],
    ] as const) {
      refused(await typed(store, github, ['label', issue, ...labels]), /recipe|order|intake/i);
    }
    assert.deepEqual([github.issue(BREWERY, 3).labels, github.issue(WEB, 3).labels], [[], []]);
  });

  // GitHub trims a label's name when it makes the label, so a padded one arrives as the trimmed one.
  it('gives no issue a label that would order it once GitHub trims it', async () => {
    const github = githubWith(BREWERY, [3]);
    github.issue(WEB, 3);
    const store = storeWithRights(['label']);
    for (const [issue, label] of [
      ['3', ' recipe:pint'],
      ['3', '\trecipe:default/pint'],
      ['web#3', ' foedrum:brew'],
      ['web#3', 'foedrum:brew '],
    ] as const) {
      refused(await typed(store, github, ['label', issue, label]), /would order the issue/);
    }
    assert.deepEqual([github.issue(BREWERY, 3).labels, github.issue(WEB, 3).labels], [[], []]);
  });

  it('adds a padded label that orders nothing by its trimmed name', async () => {
    const github = githubWith(BREWERY, [3]);
    const store = storeWithRights(['label']);
    succeeds(await typed(store, github, ['label', '3', ' bug ']));
    assert.deepEqual(github.issue(BREWERY, 3).labels, ['bug']);
    assert.match((await typed(store, github, ['label', '3', 'bug'])).stdout, /carries bug already/);
  });

  it('closes an issue and posts why', async () => {
    const github = githubWith(BREWERY, [3]);
    Object.assign(github.issue(WEB, 3), { title: 'Report 3', body: 'x' });
    const store = storeWithRights(['close']);
    for (const [target, repo] of [
      ['3', BREWERY],
      ['web#3', WEB],
    ] as const) {
      succeeds(await typed(store, github, ['close', target]));
      assert.equal(stateOf(github, repo, 3), 'closed');
      assert.equal(reasons(github, repo, 3), 1);
    }
  });

  it('an issue in a repository the Brewery does not name is refused', async () => {
    const github = githubWith(BREWERY, [3, 5]);
    const store = storeWithRights(['group', 'file', 'label', 'close']);
    const count = eventsOf(store).length;
    for (const argv of [
      ['group', 'One ticket', 'other#3', 'other#5'],
      [...file, '--repo', 'other'],
      ['label', 'other#3', 'bug'],
      ['close', 'other#3'],
    ]) {
      refused(await typed(store, github, argv), /other/);
    }
    assert.equal(calls(github), 0);
    assert.equal(eventsOf(store).length, count);
  });

  it('refuses each new command without its right, and records the want of it', async () => {
    const github = githubWith(BREWERY, [3, 5]);
    const store = storeWithRights([]);
    append(store, openedOnTap());
    for (const [kind, argv] of [
      ['group', ['group', 'One ticket', '3', '5']],
      ['file', file],
      ['label', ['label', '3', 'bug']],
      ['close', ['close', '3']],
      ['send-back', ['send-back', 'api#12', 'Name the flag.']],
    ] as const) {
      const count = eventsOf(store).length;
      refused(await typed(store, github, argv), new RegExp(`foedrum grant ${kind}\\b`));
      assert.deepEqual(
        eventsOf(store)
          .slice(count)
          .map((event) => event.type === 'command.refused' && [String(event.kind), event.command]),
        [[kind, kind]],
      );
    }
    assert.deepEqual(github.opened(BREWERY), []);
    for (const number of [3, 5]) {
      const { labels, comments } = github.issue(BREWERY, number);
      assert.deepEqual([labels, comments, stateOf(github, BREWERY, number)], [[], [], 'open']);
    }
  });

  it("records the Barkeeper's decision with its reason", async () => {
    for (const [kind, argv] of [
      ['group', ['group', 'One ticket', '3', '5']],
      ['label', ['label', '3', 'bug']],
      ['close', ['close', '3']],
      ['file', file],
      ['send-back', ['send-back', 'api#12', 'Name the flag.']],
    ] as const) {
      const github = githubWith(BREWERY, [3, 5]);
      const store = storeWithRights([kind]);
      append(store, openedOnTap());
      const count = eventsOf(store).length;
      succeeds(await typed(store, github, argv, { recipes: () => sendBackRecipes() }));
      const decided = eventsOf(store)
        .slice(count)
        .flatMap((event) =>
          event.type === 'barkeeper.decided'
            ? [[String(event.kind), event.command, event.reason, event.by, event.via]]
            : [],
        );
      assert.deepEqual(decided, [[kind, kind, WHY, 'ada', 'barkeeper']]);
    }
  });
});

describe('a command on an issue run again after a restart halfway through', () => {
  /** A command of `kind` stopped by `broken`, then run again with GitHub well. */
  const twice = async (
    store: EventStore,
    github: FakeGitHub,
    argv: readonly string[],
    broken: NonNullable<CliContext['issueMarks']>,
  ): Promise<void> => {
    const stopped = await typed(store, github, argv, { issueMarks: broken });
    assert.notEqual(stopped.exitCode, 0, stopped.stdout);
    succeeds(await typed(store, github, argv));
  };

  it('opens a filed issue once', async () => {
    const github = fakeGitHub();
    const desk = issueDesk(github);
    await twice(storeWithRights(['file']), github, file, () => ({
      ...desk,
      openIssue: async (repo, title, body, labels) => {
        await desk.openIssue(repo, title, body, labels);
        throw new Error('the process died');
      },
    }));
    assert.equal(github.opened(BREWERY).length, 1);
  });

  it('posts the reason of a close once', async () => {
    const github = githubWith(BREWERY, [3]);
    const desk = issueDesk(github);
    await twice(storeWithRights(['close']), github, ['close', '3'], () => ({
      ...desk,
      comment: async (repo, number, body) => {
        await desk.comment(repo, number, body);
        throw new Error('the process died');
      },
    }));
    assert.equal(stateOf(github, BREWERY, 3), 'closed');
    assert.equal(reasons(github, BREWERY, 3), 1);
  });

  it('posts the reason of a label once', async () => {
    const github = githubWith(BREWERY, [3]);
    const desk = issueDesk(github);
    await twice(storeWithRights(['label']), github, ['label', '3', 'bug'], () => ({
      ...desk,
      comment: async (repo, number, body) => {
        await desk.comment(repo, number, body);
        throw new Error('the process died');
      },
    }));
    assert.deepEqual(github.issue(BREWERY, 3).labels, ['bug']);
    assert.equal(reasons(github, BREWERY, 3), 1);
  });
});

describe("a command on an issue whose order holds a person's decision", () => {
  const person = { by: 'bea', via: 'terminal' } as const;
  const decided = {
    'ordered by hand': () => history({ ordered: person }),
    ranked: () => [eventBuilders['order.ranked']({ order: { issue: 100 }, ...person })],
  };

  for (const [what, events] of Object.entries(decided)) {
    it(`neither groups nor closes an issue a person ${what}`, async () => {
      for (const argv of [
        ['close', '100'],
        ['group', 'One ticket', '101', '100'],
      ]) {
        const github = githubWith(BREWERY, [100, 101]);
        const store = storeWithRights(['group', 'close']);
        append(store, events());
        const count = eventsOf(store).length;

        refused(await typed(store, github, argv), /\bbea\b/);

        assert.equal(eventsOf(store).length, count);
        assert.deepEqual(github.opened(BREWERY), []);
        for (const number of [100, 101]) {
          const { labels, comments } = github.issue(BREWERY, number);
          assert.deepEqual([labels, comments, stateOf(github, BREWERY, number)], [[], [], 'open']);
        }
      }
    });
  }
});

describe('the Nipper and what the Barkeeper filed', () => {
  /** What GitHub says of an issue that a login in `users` alone wrote. */
  const clean: NipIssue = {
    author: LOGIN,
    state: 'open',
    pullRequest: false,
    labels: [],
    body: 'The footer of each page names last year.',
    labelled: [],
    renamed: [],
    edited: [],
    comments: [],
    login: LOGIN,
  };
  const nip = (store: EventStore, github: FakeGitHub, target: string) =>
    typed(store, github, ['recipe', target, 'nip', 'a small fix'], {
      nipIssue: async () => clean,
      config: () => issuesConfig,
    });
  const ordered = (store: EventStore): string[] =>
    eventsOf(store).flatMap((event) => (event.type === 'batch.ordered' ? [event.batchId] : []));

  it('refuses an issue the Barkeeper filed, and orders one of the same number it did not', async () => {
    const github = fakeGitHub();
    const store = storeWithRights(['file', 'nipper']);
    succeeds(await typed(store, github, file));
    succeeds(await typed(store, github, ['file', 'Another', 'Another text.', '--repo', 'web']));
    succeeds(await typed(store, github, ['file', 'A third', 'A third text.', '--repo', 'web']));
    assert.deepEqual(
      [...github.opened(BREWERY), ...github.opened(WEB)].map(({ number }) => number),
      [1, 1, 2],
    );

    refused(await nip(store, github, '1'), /#1\b/);
    assert.deepEqual(ordered(store), []);
    // Number 2 was filed in acme/web alone.
    succeeds(await nip(store, github, '2'));
    assert.deepEqual(ordered(store), ['2-1']);
  });

  it('refuses a ticket the Barkeeper grouped', async () => {
    const github = githubWith(BREWERY, [3, 5]);
    const store = storeWithRights(['group', 'nipper']);
    succeeds(await typed(store, github, ['group', 'One ticket', '3', '5']));

    refused(await nip(store, github, '6'), /#6\b/);
    assert.deepEqual(ordered(store), []);
  });
});

describe('the intake and an issue a ticket holds', () => {
  const listed = (labels: string[]): TargetIssue => ({
    number: 3,
    state: 'open',
    pullRequest: false,
    labels,
    milestone: undefined,
    assignees: [],
    author: LOGIN,
    created: '2026-10-01T00:00:00.000Z',
    blockedBy: 0,
  });

  it('orders no Brewery issue labelled grouped, whatever its recipe label', () => {
    assert.equal(isBreweryOrder(listed(['recipe:pale', GROUPED]), emptyState, [LOGIN]), false);
  });

  it('claims no target issue labelled grouped, whatever its intake labels', () => {
    const options = {
      filter: { labels: ['foedrum:brew'] },
      claimant: { brewery: BREWERY, login: LOGIN },
      brewed: new Set<number>(),
    };
    assert.equal(mayBeCandidate(listed(['foedrum:brew', 'Foedrum:Grouped']), options), false);
  });
});
