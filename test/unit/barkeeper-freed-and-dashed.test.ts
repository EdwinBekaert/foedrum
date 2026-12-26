// An original a person took back from its ticket, the ticket ledger through rack, a text that starts
// with a dash, and a note no route of the recipe would take back. Through the engine and runCli with
// a fake GitHub: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type CliResult, runCli } from '../../src/cli/run.ts';
import { breweryCloseEffects, closeStillDue } from '../../src/engine/brewery-closes.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { applyEffect, type Ledger } from '../../src/engine/effects.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import { rackActions } from '../../src/engine/rack.ts';
import { batchOf } from '../../src/engine/state-branch.ts';
import { ISSUE_LEDGER } from '../../src/schemas/store.ts';
import { append, BARKEEPER, eventsOf } from '../helpers/barkeeper.ts';
import {
  BREWERY,
  brewed,
  commentsOn,
  githubWith,
  issueDesk,
  issuesConfig,
  LOGIN,
  onTap,
  recordedReviews,
  refused,
  sendBackRecipes,
  storeWithRights,
  succeeds,
  typed,
  WHY,
} from '../helpers/barkeeper-issues.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders } from '../helpers/events.ts';
import type { FakeGitHub } from '../helpers/fake-github.ts';
import { fakeRecipes } from '../helpers/fake-recipes.ts';
import { OPEN } from '../helpers/open-pull-request.ts';

type Marks = Parameters<typeof breweryCloseEffects>[0]['marks'];

const ledgerOf = (store: EventStore): Ledger => ({
  find: (key) => {
    const { effects } = fold(eventsOf(store));
    const text = effectKey.encode(key);
    return effects.has(text) ? { result: effects.get(text) } : undefined;
  },
  record: (key, result) =>
    append(store, [eventBuilders['effect.applied']({ key: effectKey.encode(key), result })]),
});

/** The closes due on the ticket's batch, applied in their order until one fails. */
const closes = async (store: EventStore, marks: Marks): Promise<void> => {
  const effects = breweryCloseEffects({ marks, brewery: BREWERY, login: LOGIN });
  for (const key of effects.due(fold(eventsOf(store)), '6-1')) {
    await applyEffect(ledgerOf(store), key, effects.target);
  }
};

/** Issues 3 and 5 grouped into ticket #6. */
const grouped = async (): Promise<{ store: EventStore; github: FakeGitHub }> => {
  const github = githubWith(BREWERY, [3, 5]);
  const store = storeWithRights(['group']);
  succeeds(await typed(store, github, ['group', 'One ticket', '3', '5']));
  return { store, github };
};

/** A person takes the label off `number`. */
const free = (github: FakeGitHub, number: number): void => {
  github.issue(BREWERY, number).labels.length = 0;
};

const stateOf = (github: FakeGitHub, number: number): string =>
  github.issue(BREWERY, number).state ?? 'open';

describe('an original a person took back from its ticket', () => {
  for (const [how, orderedAgain] of [
    ['with no batch of its own', false],
    ['with an unfinished batch of its own', true],
  ] as const) {
    it(`is left open with no comment when the ticket merges, ${how}`, async () => {
      const { store, github } = await grouped();
      free(github, 3);
      if (orderedAgain) {
        append(store, [eventBuilders['batch.ordered']({ batchId: '3-1', order: { issue: 3 } })]);
      }
      brewed(store, '6-1', { issue: 6 }, 'merged');

      await closes(store, issueDesk(github));

      assert.equal(stateOf(github, 5), 'closed');
      assert.equal(stateOf(github, 3), 'open');
      assert.deepEqual(commentsOn(github, BREWERY, 3), []);
      const state = fold(eventsOf(store));
      const ticket = state.batches.get('6-1') ?? assert.fail('no batch 6-1');
      assert.equal(closeStillDue(state, ticket), false);
    });
  }

  it('is left open when its label went after the comment and before the close', async () => {
    const { store, github } = await grouped();
    brewed(store, '6-1', { issue: 6 }, 'merged');
    const desk = issueDesk(github);
    await assert.rejects(
      closes(store, {
        ...desk,
        setIssueState: async (repo, number, state) => {
          if (number === 3) throw new Error('GitHub is unreachable');
          await desk.setIssueState(repo, number, state);
        },
      }),
      /unreachable/,
    );
    assert.equal(commentsOn(github, BREWERY, 3).length, 1);
    free(github, 3);

    await closes(store, desk);

    assert.equal(stateOf(github, 5), 'closed');
    assert.equal(stateOf(github, 3), 'open');
  });

  it('cannot be told from a held one without a reader of labels, so none is closed', async () => {
    const { store, github } = await grouped();
    brewed(store, '6-1', { issue: 6 }, 'merged');
    const { labels: _labels, ...marks } = issueDesk(github);

    await closes(store, marks);

    assert.equal(stateOf(github, 6), 'closed');
    for (const number of [3, 5]) assert.equal(stateOf(github, number), 'open');
  });
});

describe("rack's archive over what the commands on issues kept", () => {
  it("leaves the ledger's folder, which names no batch, and takes another unknown one", async () => {
    const { store } = await grouped();
    const folders = [...new Set(eventsOf(store).flatMap((event) => batchOf(event) ?? [])), '6-9'];
    assert.ok(folders.includes(ISSUE_LEDGER), 'grouping kept nothing in the ledger');
    let moved: string[] = [];
    const actions = rackActions({
      brewery: BREWERY,
      recipes: fakeRecipes({}),
      state: () => fold(eventsOf(store)),
      store: { forget: () => {} },
      shelf: {
        shelve: async (_batchIds, _date, known) => {
          moved = folders.filter((name) => !known(name));
        },
        dates: async () => [],
        drop: async () => {},
      },
      proof: { drop: async () => {} },
      issueState: async () => 'closed',
      temporary: 'nowhere',
      clock: () => new Date('2026-11-12T12:00:00.000Z'),
    });

    await actions.target.apply(
      effectKey.encode({ batchId: '20-1', stepId: 'archive', attempt: 1, effect: 'rack.archive' }),
    );

    assert.deepEqual(moved, ['6-9']);
  });
});

describe('a text that starts with a dash', () => {
  const sendBack = sendBackRecipes();
  /** `foedrum <argv>` as the Barkeeper types it, its reason among them. */
  const barkeeper = (
    store: EventStore,
    github: FakeGitHub,
    argv: readonly string[],
  ): Promise<CliResult> =>
    runCli(
      argv,
      storeCliContext(store, sendBack, {
        surface: BARKEEPER,
        config: () => issuesConfig,
        claims: () => github.host,
        issueMarks: () => issueDesk(github),
      }),
    );

  it('is the note send-back keeps', async () => {
    const note = '- name the flag\n- show it in the help';
    const store = onTap();

    succeeds(
      await barkeeper(store, githubWith(BREWERY, []), [
        'send-back',
        'api#12',
        note,
        '--reason',
        WHY,
      ]),
    );

    assert.deepEqual(
      recordedReviews(store)?.reviews.map(({ body }) => body),
      [note],
    );
  });

  it('is the title and the body file opens, and the reason it posts', async () => {
    const github = githubWith(BREWERY, []);

    succeeds(
      await barkeeper(storeWithRights(['file']), github, [
        'file',
        '- the help is missing',
        '--force is not in the help\n- nor is --json',
        '--reason',
        '- both reports ask for the help',
      ]),
    );

    const [issue] = github.opened(BREWERY);
    assert.equal(issue?.title, '- the help is missing');
    assert.ok(issue?.body.startsWith('--force is not in the help\n- nor is --json\n\n'));
    assert.ok(issue?.body.includes('Filed because: - both reports ask for the help'));
  });

  it('is a text where it starts with two dashes and its equals sign follows a space', async () => {
    const github = githubWith(BREWERY, []);
    const title = '--force x=1 is ignored';
    const argv = ['file', title, 'A text.', '--reason', WHY];

    succeeds(await barkeeper(storeWithRights(['file']), github, argv));

    assert.equal(github.opened(BREWERY)[0]?.title, title);
  });

  it('is still the value of the option it is written into', async () => {
    const github = githubWith(BREWERY, []);
    const argv = ['file', 'A title', 'A text.', '--reason=two reports ask for the help'];

    succeeds(await barkeeper(storeWithRights(['file']), github, argv));

    assert.ok(github.opened(BREWERY)[0]?.body.includes('because: two reports ask for the help'));
  });

  it('of one word is refused as an unknown option, never answered with the help', async () => {
    const github = githubWith(BREWERY, []);
    const store = storeWithRights(['file']);

    const result = await typed(store, github, ['file', 'A title', '-with']);

    assert.equal(result.exitCode, 2, result.stdout);
    assert.match(result.stderr, /unknown option "-w"/);
    assert.deepEqual(github.opened(BREWERY), []);
  });

  it('leaves -h asking for the help', async () => {
    const result = await typed(storeWithRights(['file']), githubWith(BREWERY, []), ['file', '-h']);

    succeeds(result);
    assert.match(result.stdout, /^Usage: foedrum /);
  });
});

describe('a note for a recipe with a route back for a conflict alone', () => {
  it('is refused, since no round would take it back', async () => {
    const recipes = sendBackRecipes({ [OPEN]: { conflict: 'plan' } });
    const store = onTap();
    const count = eventsOf(store).length;

    refused(
      await runCli(
        ['send-back', 'api#12', 'Name the flag.'],
        storeCliContext(store, recipes, { config: () => issuesConfig }),
      ),
      /no onPullRequestFail/,
    );

    assert.equal(eventsOf(store).length, count);
  });
});
