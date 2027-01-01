// Which ticket the Barkeeper's commands mean by each of its names, what of its edits serve takes for
// approved, and what `foedrum file` names in a repository others read. Through the CLI as the
// Barkeeper's session runs it, on a fake GitHub behind gh: no process starts.

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import type { CliResult } from '../../src/cli/run.ts';
import { closeStillDue } from '../../src/engine/brewery-closes.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold, orderKey } from '../../src/engine/fold.ts';
import { issueKey } from '../../src/engine/issue-ledger.ts';
import { createOrderCheck } from '../../src/engine/order-changes.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { createGitHubClient } from '../../src/github/client.ts';
import { githubOrderActivity } from '../../src/github/order-activity.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventsOf, grantsOf, REASON } from '../helpers/barkeeper.ts';
import { brewed } from '../helpers/barkeeper-issues.ts';
import type { BarkeeperSession } from '../helpers/barkeeper-session.ts';
import { repositoryConfig } from '../helpers/brewery-config.ts';
import {
  brewing,
  discussing,
  GH_LOGIN,
  issueOf,
  recorded,
  removeBreweries,
  seed,
  storeOf,
  talkBrewery,
  ticket,
} from '../helpers/discussion.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import type { FakeApiIssue, FakeApiVisibility, Instead } from '../helpers/fake-github-api.ts';

afterEach(removeBreweries);

const at = '2026-10-15T12:00:00.000Z';
const NEXT = { number: 2, title: 'Next quarter' };

interface Setup {
  brewery?: FakeApiIssue[];
  web?: FakeApiIssue[];
  visibilities?: Record<string, FakeApiVisibility>;
  /** Whether the Brewery also names itself under `repositories`, as `own`. */
  own?: boolean;
  instead?: (method: string, url: URL) => Instead | undefined;
}

const made = ({
  brewery = [],
  web = [],
  visibilities,
  own = true,
  instead,
}: Setup = {}): BarkeeperSession => {
  const session = talkBrewery(
    {
      issues: brewery,
      targets: { 'acme/web': web },
      milestones: { 'acme/brewery': [{ ...NEXT }], 'acme/web': [{ ...NEXT }] },
      ...(visibilities === undefined ? {} : { visibilities }),
      ...(instead === undefined ? {} : { instead }),
    },
    {
      repositories: {
        ...(own
          ? {
              'acme/brewery': repositoryConfig({
                alias: 'own',
                intake: { labels: ['foedrum'] },
                source: 'managed',
              }),
            }
          : {}),
        'acme/web': repositoryConfig({ alias: 'web' }),
        'acme/api': repositoryConfig({ alias: 'api' }),
      },
    },
  );
  seed(
    session,
    grantsOf(['size', 'milestone', 'file', 'nipper', 'label', 'close', 'group', 'cancel', 'pause']),
  );
  return session;
};

const run = (session: BarkeeperSession, ...argv: string[]) =>
  session.command(argv, {
    PATH: '/made-up/bin',
    HOME: session.home,
    FOEDRUM_SURFACE: 'barkeeper',
  });

/** As the engineer types it, in a terminal. */
const typed = (session: BarkeeperSession, ...argv: string[]) =>
  session.command(argv, { PATH: '/made-up/bin', HOME: session.home });

const say = (session: BarkeeperSession, ...argv: string[]) =>
  run(session, ...argv, '--reason', REASON);

const ok = (result: CliResult): CliResult => {
  assert.equal(result.exitCode, 0, result.stderr);
  return result;
};

const refused = (result: CliResult, saying: RegExp): void => {
  assert.equal(result.exitCode, 1, `${result.stdout}${result.stderr}`);
  assert.match(result.stderr, saying);
};

const writes = (session: BarkeeperSession): string[] =>
  session.github.requests.filter((request) =>
    /^(PATCH|POST|PUT|DELETE) (?!\/graphql)/.test(request),
  );

const bodyOf = (session: BarkeeperSession, number = 12): string =>
  issueOf(session, 'acme/brewery', number).body ?? '';

const stopped = (batchId: string): Event =>
  eventBuilders['batch.stuck']({
    batchId,
    reason: { kind: 'attempts_exhausted', stepId: 'brew', attempts: 2, lastReason: 'red' },
    options: ['retry', 'cancel'],
    at,
  });

describe('a ticket of the Brewery named with its alias', () => {
  it('is neither sized nor rewritten while an order of it runs', async () => {
    const session = made({ brewery: [ticket(12)] });
    seed(session, brewing('12-1', { issue: 12 }));
    ok(await run(session, 'ticket', 'read', 'own#12'));

    for (const argv of [
      ['ticket', 'size', 'own#12', '9'],
      ['ticket', 'rewrite', 'own#12', 'New text.'],
    ]) {
      refused(await say(session, ...argv), /batch 12-1 .*\bruns\b/);
      refused(await say(session, 'once', ...argv), /batch 12-1 .*\bruns\b/);
    }

    assert.deepEqual(writes(session), []);
  });

  it('is neither sized nor rewritten by its number while an order of it by the alias runs', async () => {
    const session = made({ brewery: [ticket(12)] });
    seed(session, brewing('own-12', { issue: 12, repo: 'acme/brewery' }));

    for (const name of ['12', 'own#12']) {
      ok(await run(session, 'ticket', 'read', name));
      refused(await say(session, 'ticket', 'size', name, '9'), /batch own-12 .*\bruns\b/);
      refused(
        await say(session, 'ticket', 'rewrite', name, 'New text.'),
        /batch own-12 .*\bruns\b/,
      );
    }

    assert.deepEqual(writes(session), []);
  });

  it('keeps its first line in a rewrite', async () => {
    const session = made({ brewery: [ticket(12, { body: 'acme/web\nOld text.' })] });
    ok(await run(session, 'ticket', 'read', 'own#12'));

    ok(await say(session, 'ticket', 'rewrite', 'own#12', 'acme/api\\nNew text.'));

    assert.equal(bodyOf(session).split('\n')[0], 'acme/web');
    assert.match(bodyOf(session), /^New text\.$/m);
  });

  const ordered: { how: string; labels?: string[]; events: Event[] }[] = [
    { how: "a recipe's label orders it", labels: ['recipe:pale'], events: [] },
    { how: 'an intake label orders it', labels: ['foedrum'], events: [] },
    {
      how: 'its batch is stopped',
      events: [...brewing('12-1', { issue: 12 }), stopped('12-1')],
    },
    {
      how: 'a batch ordered by the alias is stopped',
      events: [...brewing('own-12', { issue: 12, repo: 'acme/brewery' }), stopped('own-12')],
    },
  ];
  for (const { how, labels = [], events } of ordered) {
    it(`asks the engineer also with the right, by either name: ${how}`, async () => {
      const session = made({ brewery: [ticket(12, { labels })] });
      seed(session, events);

      for (const name of ['12', 'own#12']) {
        refused(await say(session, 'ticket', 'size', name, '9'), /foedrum once\b/);
        refused(await say(session, 'ticket', 'milestone', name, NEXT.title), /foedrum once\b/);
      }

      assert.deepEqual(writes(session), []);
    });
  }
});

const OWN_12 = { issue: 12, repo: 'acme/brewery' };
/** A batch of ticket 12 by each of its names. */
const BY_EACH_NAME: [string, { issue: number; repo?: string }][] = [
  ['12-1', { issue: 12 }],
  ['own-12', OWN_12],
];

/** A batch the router chose the recipe of, so nothing a person decided stands on it. */
const routed = (batchId: string, order: { issue: number; repo?: string }): Event[] =>
  brewing(batchId, order).map((event) =>
    event.type === 'batch.recipe_chosen'
      ? recipeChosenBy.router({ batchId, recipe: 'pale' })
      : event,
  );
const rankOf = (order: { issue: number; repo?: string }): Event =>
  eventBuilders['order.ranked']({ order, by: 'ann' });

describe('a command of the Barkeeper on a ticket of the Brewery, by its number and by the alias', () => {
  it('label adds none that orders it', async () => {
    const session = made({ brewery: [ticket(12)] });

    for (const name of ['12', 'own#12']) {
      refused(await say(session, 'label', name, 'foedrum'), /foedrum would order the issue/);
    }

    assert.deepEqual(writes(session), []);
    ok(await say(session, 'label', 'own#12', 'bug'));
    assert.deepEqual(issueOf(session, 'acme/brewery', 12).labels, ['bug']);
  });

  for (const [batchId, order] of BY_EACH_NAME) {
    it(`close and group leave it while a person's decision on batch ${batchId} stands`, async () => {
      const session = made({ brewery: [ticket(12), ticket(13)] });
      seed(session, [
        ...brewing(batchId, order).map((event) =>
          event.type === 'batch.recipe_chosen'
            ? recipeChosenBy.human({ batchId, recipe: 'pale', by: 'ann' })
            : event,
        ),
        stopped(batchId),
      ]);

      for (const from of ['', 'own#']) {
        const stands = /ann chose the recipe/;
        refused(await say(session, 'close', `${from}12`), stands);
        refused(await say(session, 'group', 'One', `${from}12`, `${from}13`), stands);
      }

      assert.deepEqual(writes(session), []);
    });

    it(`group leaves it while batch ${batchId} runs`, async () => {
      const session = made({ brewery: [ticket(12), ticket(13)] });
      // Chosen by the router, so no person's decision stands.
      seed(
        session,
        brewing(batchId, order).map((event) =>
          event.type === 'batch.recipe_chosen'
            ? recipeChosenBy.router({ batchId, recipe: 'pale' })
            : event,
        ),
      );

      for (const from of ['', 'own#']) {
        refused(
          await say(session, 'group', 'One', `${from}12`, `${from}13`),
          new RegExp(`has the batch ${batchId}, which has not ended`),
        );
      }

      assert.deepEqual(writes(session), []);
    });

    it(`recipe orders it no second time after rack archived batch ${batchId}`, async () => {
      const session = made({ brewery: [ticket(12)] });
      mkdirSync(join(session.workRoot, 'state', 'archive', '2026-10-01', batchId), {
        recursive: true,
      });

      for (const name of ['#12', 'own#12']) {
        refused(
          await say(session, 'recipe', name, 'nip', 'a small fix'),
          /had a batch, which rack archived/,
        );
      }

      assert.deepEqual(writes(session), []);
    });

    it(`recipe orders it no second time after batch ${batchId}`, async () => {
      const session = made({ brewery: [ticket(12)] });
      seed(session, [...brewing(batchId, order), eventBuilders['batch.cancelled']({ batchId })]);

      for (const name of ['#12', 'own#12']) {
        refused(
          await say(session, 'recipe', name, 'nip', 'a small fix'),
          /only an issue that never had a batch/,
        );
      }

      assert.deepEqual(writes(session), []);
    });
  }

  for (const [name, order] of BY_EACH_NAME.map(
    ([, each]) => [each.repo ?? 'its number', each] as const,
  )) {
    it(`recipe orders none a person paused, named by ${name}`, async () => {
      const session = made({ brewery: [ticket(12)] });
      seed(session, [eventBuilders['order.paused']({ order, by: 'ann' })]);

      for (const typed of ['#12', 'own#12']) {
        refused(await say(session, 'recipe', typed, 'nip', 'a small fix'), /ann paused/);
      }

      assert.deepEqual(writes(session), []);
    });
  }

  const [byNumber, byAlias] = BY_EACH_NAME.map(([batchId, order]) => ({ batchId, order }));
  for (const [typed, here, there] of [
    ['12', byNumber, byAlias],
    ['own#12', byAlias, byNumber],
  ] as const) {
    assert.ok(here && there);
    const decided: [string, RegExp, Event[]][] = [
      ['rank', /ann ranked/, [rankOf(there.order)]],
      ['pause', /ann paused/, [eventBuilders['order.paused']({ order: there.order, by: 'ann' })]],
      [
        'continue',
        /ann continued/,
        [
          ...routed(there.batchId, there.order),
          eventBuilders['order.paused']({ order: there.order, by: 'ann' }),
          eventBuilders['order.continued']({ order: there.order, by: 'ann' }),
        ],
      ],
    ];
    for (const [what, stands, events] of decided) {
      const undoing = [
        ['cancel', typed],
        ['pause', typed],
        // A pause of every order undoes none of an order.
        ...(what === 'pause' ? [] : [['pause', '--all']]),
      ];
      for (const argv of undoing) {
        it(`${argv.join(' ')} leaves ${typed} while a person's ${what} by its other name stands`, async () => {
          const session = made({ brewery: [ticket(12)] });
          seed(session, [...routed(here.batchId, here.order), ...events]);

          refused(await say(session, ...argv), stands);
        });
      }
    }

    it(`continue of ${typed} leaves it paused while a person's pause by its other name stands`, async () => {
      const session = made({ brewery: [ticket(12)] });
      seed(session, [
        ...routed(here.batchId, here.order),
        eventBuilders['order.paused']({ order: here.order, by: 'ada', via: 'barkeeper' }),
        eventBuilders['order.paused']({ order: there.order, by: 'ann' }),
      ]);

      refused(await say(session, 'continue', typed), /ann paused/);
    });

    it(`pause of ${typed} goes through with a rank of another ticket`, async () => {
      const session = made({ brewery: [ticket(12)] });
      const order = { ...there.order, issue: 13 };
      seed(session, [...routed(here.batchId, here.order), rankOf(order)]);

      ok(await say(session, 'pause', typed));
    });

    it(`recipe orders none the log holds as filed by the other name of ${typed}`, async () => {
      const session = made({ brewery: [ticket(12)] });
      // As `file` kept it before an entry held the Brewery's name.
      seed(session, [
        eventBuilders['effect.applied']({
          key: effectKey.encode(issueKey('file', 'one')),
          result: { ticket: there.order, originals: [] },
        }),
      ]);

      refused(
        await say(session, 'recipe', typed.replace(/^12$/, '#12'), 'nip', 'a small fix'),
        /a person orders it/,
      );
    });
  }

  it('recipe orders none it filed itself', async () => {
    for (const repo of [[], ['--repo', 'own']]) {
      const session = made();
      ok(await say(session, 'file', 'It broke', 'Wrong.', ...repo));
      const number = session.github.issues['acme/brewery']?.at(-1)?.number;

      for (const name of [`#${number}`, `own#${number}`]) {
        refused(await say(session, 'recipe', name, 'nip', 'a small fix'), /a person orders it/);
      }
    }
  });

  it('group takes both names in one ticket, whose originals close once an order of it by either merged', async () => {
    for (const [prefix, repo] of [
      ['', undefined],
      ['own-', 'acme/brewery'],
    ] as const) {
      const session = made({ brewery: [ticket(12), ticket(13)] });
      ok(await say(session, 'group', 'One', '12', 'own#13'));
      const issue = session.github.issues['acme/brewery']?.at(-1)?.number ?? 0;
      const batchId = prefix === '' ? `${issue}-1` : `${prefix}${issue}`;

      const store = openSqliteEventStore(storeOf(session));
      try {
        brewed(store, batchId, { issue, ...(repo === undefined ? {} : { repo }) }, 'merged');
        const state = fold(eventsOf(store));
        const batch = state.batches.get(batchId);
        assert.ok(batch);
        assert.equal(closeStillDue(state, batch), true);
      } finally {
        store.close();
      }
    }
  });

  it('a discussion keeps its first line in a rewrite', async () => {
    const session = made({ brewery: [ticket(12, { body: 'acme/web\nOld text.' })] });

    await discussing(session, 'own#12', async (talk) => {
      ok(await talk('rewrite', 'acme/api\\nNew text.'));
    });

    assert.equal(bodyOf(session).split('\n')[0], 'acme/web');
    assert.match(bodyOf(session), /^New text\.$/m);
  });

  it('not-now keeps one entry, which holds its talk back', async () => {
    const session = made({ brewery: [ticket(12, { labels: ['discuss first'] })] });
    const before = (await session.open()).prompt;
    assert.equal(before.match(/Ticket 12 of the mail queue/g)?.length, 1);

    for (const name of ['12', 'own#12']) ok(await run(session, 'not-now', name));

    assert.match(ok(await run(session, 'not-now')).stdout, /^#12\n(?!.*#12)/);
    assert.doesNotMatch((await session.open()).prompt, /own#12/);
  });
});

describe('a claimed ticket with a sub-order still to start', () => {
  it('asks the engineer by its own name and by its Brewery issue', async () => {
    const session = made({ brewery: [ticket(20)], web: [ticket(7)] });
    seed(session, [
      ...brewing('web-7', { issue: 7, repo: 'acme/web' }),
      eventBuilders['effect.applied']({
        key: effectKey.encode({ batchId: 'web-7', effect: 'order.issue' }),
        result: 20,
      }),
      eventBuilders['order.decomposed']({
        batchId: 'web-7',
        subOrders: [{ issue: 21, repo: 'acme/web' }],
      }),
      eventBuilders['batch.on_tap']({ batchId: 'web-7' }),
    ]);

    for (const name of ['web#7', '20']) {
      refused(await say(session, 'ticket', 'size', name, '9'), /it is ordered/);
      refused(await say(session, 'ticket', 'milestone', name, NEXT.title), /it is ordered/);
    }

    assert.deepEqual(writes(session), []);
  });
});

const filed = (session: BarkeeperSession, repo: string): string[] =>
  (session.github.issues[repo] ?? []).map(({ body = '' }) => body);

describe("a person's rank of a ticket of the Brewery, whichever name its batch has", () => {
  const [byNumber, byAlias] = BY_EACH_NAME.map(([batchId, order]) => ({ batchId, order }));
  assert.ok(byNumber && byAlias);
  const OTHER = routed('13-1', { issue: 13 });

  for (const [name, here, other, there] of [
    ['12', byNumber, 'own#12', byAlias],
    ['own#12', byAlias, '12', byNumber],
  ] as const) {
    it(`by ${other} ends with the batch of ${name}`, async () => {
      const session = made({ brewery: [ticket(12), ticket(13)] });
      seed(session, [...OTHER, ...routed(here.batchId, here.order), rankOf(there.order)]);
      refused(await say(session, 'pause', '--all'), /ann ranked/);

      ok(await typed(session, 'cancel', name));

      assert.deepEqual(
        recorded(session).flatMap((event) =>
          event.type === 'order.ended' ? [orderKey(event.order)] : [],
        ),
        [orderKey(there.order)],
      );
      const again = here.batchId === '12-1' ? '12-2' : 'own-12-2';
      seed(session, routed(again, here.order));
      ok(await say(session, 'pause', '--all'));
      ok(await say(session, 'cancel', name));
    });

    it(`by ${name} stands until the batch of ${other} ended too`, async () => {
      const session = made({ brewery: [ticket(12), ticket(13)] });
      seed(session, [
        ...OTHER,
        ...routed(here.batchId, here.order),
        ...routed(there.batchId, there.order),
        rankOf(here.order),
      ]);

      ok(await typed(session, 'cancel', name));
      refused(await say(session, 'pause', '--all'), /ann ranked/);
      refused(await say(session, 'cancel', other), /ann ranked/);

      ok(await typed(session, 'cancel', other));
      ok(await say(session, 'pause', '--all'));
    });

    it(`by ${other} stands until the batch of ${other} ended too`, async () => {
      const session = made({ brewery: [ticket(12), ticket(13)] });
      seed(session, [
        ...OTHER,
        ...routed(here.batchId, here.order),
        ...routed(there.batchId, there.order),
        rankOf(there.order),
      ]);

      ok(await typed(session, 'cancel', name));
      refused(await say(session, 'pause', '--all'), /ann ranked/);

      ok(await typed(session, 'cancel', other));
      ok(await say(session, 'pause', '--all'));
    });

    it(`by ${other} refuses no pause of every order once the batch of ${name} ended`, async () => {
      const session = made({ brewery: [ticket(12), ticket(13)] });
      seed(session, [
        ...OTHER,
        ...routed(here.batchId, here.order),
        eventBuilders['batch.cancelled']({ batchId: here.batchId }),
        rankOf(there.order),
      ]);

      ok(await say(session, 'pause', '--all'));
    });
  }

  it('ends with its own batch while one of the same number in another repository runs', async () => {
    const session = made({ brewery: [ticket(12)], web: [ticket(12)] });
    seed(session, [
      ...routed('12-1', { issue: 12 }),
      ...routed('web-12', { issue: 12, repo: 'acme/web' }),
      rankOf({ issue: 12 }),
    ]);

    ok(await typed(session, 'cancel', '12'));

    seed(session, routed('12-2', { issue: 12 }));
    ok(await say(session, 'cancel', '12'));
    ok(await say(session, 'pause', '--all'));
  });
});

describe('a repository the words of a rewrite name', () => {
  const NAMES = 'As in Acme/API, it broke.';
  const open = () =>
    made({
      web: [ticket(7)],
      visibilities: { 'acme/web': 'public', 'acme/api': 'private' },
    });
  const places: [string, string[]][] = [
    ['text', [NAMES]],
    ['title', ['New text.', '--title', NAMES]],
  ];

  for (const [place, words] of places) {
    it(`goes into no ticket others read: in the ${place}`, async () => {
      const session = open();
      ok(await run(session, 'ticket', 'read', 'web#7'));
      const argv = ['ticket', 'rewrite', 'web#7', ...words];

      const saying = /^foedrum ticket: .*acme\/web.*acme\/api.*say it without the name/;
      refused(await say(session, ...argv), saying);
      refused(await say(session, 'once', ...argv), saying);
      refused(await typed(session, ...argv), saying);

      assert.deepEqual(writes(session), []);
      assert.ok(!recorded(session).some(({ type }) => type === 'effect.applied'));
    });

    it(`goes into none from a discussion either: in the ${place}`, async () => {
      const session = open();

      await discussing(session, 'web#7', async (talk) => {
        refused(
          await talk('rewrite', ...words),
          /^foedrum talk: .*acme\/web.*acme\/api.*say it without the name/,
        );
      });

      assert.equal(issueOf(session, 'acme/web', 7).body, ticket(7).body);
    });
  }

  it('goes into a ticket whose readers can all read it', async () => {
    const session = made({
      web: [ticket(7)],
      visibilities: { 'acme/web': 'private', 'acme/api': 'public' },
    });
    ok(await run(session, 'ticket', 'read', 'web#7'));

    ok(await say(session, 'ticket', 'rewrite', 'web#7', NAMES, '--title', NAMES));

    assert.match(issueOf(session, 'acme/web', 7).body ?? '', /Acme\/API/);
  });
});

describe('a repository the words of foedrum file name', () => {
  const NAMES = 'As in Acme/API, it broke.';
  const places: [string, string[]][] = [
    ['title', [NAMES, 'Wrong.', '--reason', REASON]],
    ['text', ['It broke', NAMES, '--reason', REASON]],
    ['reason', ['It broke', 'Wrong.', '--reason', NAMES]],
  ];
  for (const [place, words] of places) {
    it(`goes into no issue others read: in the ${place}`, async () => {
      const session = made({ visibilities: { 'acme/web': 'public', 'acme/api': 'private' } });
      const before = recorded(session).length;

      for (const once of [[], ['once']]) {
        refused(
          await run(session, ...once, 'file', ...words, '--repo', 'web'),
          /^foedrum file: .*acme\/web.*acme\/api.*say it without the name/,
        );
      }

      assert.deepEqual(filed(session, 'acme/web'), []);
      assert.deepEqual(writes(session), []);
      assert.ok(
        !recorded(session)
          .slice(before)
          .some(({ type }) => type === 'effect.applied'),
      );
    });
  }

  it('goes into an issue whose readers can all read it', async () => {
    const session = made({ visibilities: { 'acme/web': 'public', 'acme/api': 'private' } });

    ok(await say(session, 'file', 'It broke', 'As in acme/web.', '--repo', 'api'));
    ok(await say(session, 'file', 'It broke', 'As in acme/web.', '--repo', 'web'));

    assert.match(filed(session, 'acme/api')[0] ?? '', /As in acme\/web\./);
    assert.match(filed(session, 'acme/web')[0] ?? '', /As in acme\/web\./);
  });
});

describe('a repository the words of foedrum group, label and close name', () => {
  const NAMES = 'As in Acme/API, it broke.';
  const open = () =>
    made({
      web: [ticket(7), ticket(8)],
      visibilities: { 'acme/web': 'public', 'acme/api': 'private' },
    });
  const places: [string, string[], string][] = [
    ['the title of group', ['group', NAMES, 'web#7', 'web#8'], REASON],
    ['the reason of group', ['group', 'One', 'web#7', 'web#8'], NAMES],
    ['a label', ['label', 'web#7', 'acme/api'], REASON],
    ['the reason of label', ['label', 'web#7', 'bug'], NAMES],
    ['the reason of close', ['close', 'web#7'], NAMES],
  ];
  const saying = (argv: string[]) =>
    new RegExp(`^foedrum ${argv[0]}: .*acme/web.*acme/api.*say it without the name`);

  for (const [place, argv, reason] of places) {
    it(`goes onto no issue others read: in ${place}`, async () => {
      const session = open();

      for (const once of [[], ['once']]) {
        refused(await run(session, ...once, ...argv, '--reason', reason), saying(argv));
      }

      assert.deepEqual(writes(session), []);
      assert.ok(!recorded(session).some(({ type }) => type === 'effect.applied'));
    });
  }

  it("nor in a person's own title of group", async () => {
    const session = open();
    const argv = ['group', NAMES, 'web#7', 'web#8'];

    refused(await typed(session, ...argv), saying(argv));
    assert.deepEqual(writes(session), []);
  });

  it('goes onto an issue whose readers can all read it', async () => {
    const session = made({
      web: [ticket(7), ticket(8)],
      visibilities: { 'acme/web': 'private', 'acme/api': 'public' },
    });

    for (const argv of [
      ['label', 'web#7', 'bug'],
      ['group', NAMES, 'web#7', 'web#8'],
      ['close', 'web#8'],
    ]) {
      ok(await run(session, ...argv, '--reason', NAMES));
    }
  });
});

describe('the repository --missed-in names', () => {
  const file = (session: BarkeeperSession, repo: string, missed: string) =>
    say(session, 'file', 'It broke', 'Wrong.', '--repo', repo, '--missed-in', missed);

  const hidden: [string, Record<string, FakeApiVisibility>][] = [
    ['a private one', { 'acme/web': 'public', 'acme/api': 'private' }],
    ['one GitHub does not show', { 'acme/web': 'public' }],
    ['one fewer people read', { 'acme/web': 'internal', 'acme/api': 'private' }],
  ];
  for (const [how, visibilities] of hidden) {
    it(`goes into no issue others read: ${how}`, async () => {
      const session = made({ visibilities });
      const before = recorded(session).length;

      refused(
        await file(session, 'web', 'api#31'),
        /^foedrum file: .*acme\/web.*acme\/api.*--missed-in/,
      );
      refused(await file(session, 'web', 'https://github.com/acme/api/pull/31'), /--missed-in/);
      refused(
        await say(
          session,
          'once',
          'file',
          'It',
          'Broke.',
          '--repo',
          'web',
          '--missed-in',
          'api#31',
        ),
        /--missed-in/,
      );

      assert.deepEqual(filed(session, 'acme/web'), []);
      assert.deepEqual(writes(session), []);
      assert.ok(
        !recorded(session)
          .slice(before)
          .some(({ type }) => type === 'effect.applied'),
      );
    });
  }

  it('goes into an issue whose readers can all read it', async () => {
    const session = made({ visibilities: { 'acme/web': 'public', 'acme/api': 'private' } });

    ok(await file(session, 'api', 'web#31'));
    // Its own repository, which needs no answer of GitHub's.
    ok(await file(session, 'web', 'web#31'));

    assert.match(filed(session, 'acme/api')[0] ?? '', /^Missed in acme\/web#31$/m);
    assert.match(filed(session, 'acme/web')[0] ?? '', /^Missed in acme\/web#31$/m);
  });
});

describe('a size and a milestone count as approved', () => {
  it('for an order of the Barkeeper', async () => {
    const session = made({ brewery: [ticket(12)], own: false });

    ok(await say(session, 'ticket', 'size', '12', '9'));
    ok(await say(session, 'ticket', 'milestone', '12', NEXT.title));

    ok(await say(session, 'recipe', '#12', 'nip', 'a small fix'));
  });

  it("but not another's edit of the same ticket", async () => {
    const edited = [{ by: 'mallory', at: '2026-10-01T00:00:00.000Z' }];
    const session = made({ brewery: [ticket(12, { edited })], own: false });

    ok(await say(session, 'ticket', 'size', '12', '9'));

    refused(await say(session, 'recipe', '#12', 'nip', 'a small fix'), /edited by mallory/);
  });

  /** The batch `batchId` of `order`, which ann ordered before any change, and which stopped. */
  const orderedByAnn = (batchId: string, order: { issue: number; repo: string }): Event[] => [
    ...brewing(batchId, order).map((event) =>
      event.type === 'batch.ordered'
        ? { ...event, by: 'ann', via: 'terminal' as const, at: '2026-09-01T12:00:00.000Z' }
        : event,
    ),
    stopped(batchId),
  ];
  /** What serve's order check says changed of the issue of `batchId` since its approval. */
  const changedOf = async (session: BarkeeperSession, batchId: string) => {
    const batch = fold(recorded(session)).batches.get(batchId);
    assert.ok(batch);
    const client = createGitHubClient({ exec: ghOver(session.github.fetch).exec });
    return createOrderCheck({
      activity: githubOrderActivity(createGitHubReads(client), client),
      users: ['ann'],
      login: GH_LOGIN,
      filterOf: () => undefined,
    })(batch);
  };

  it('for a claimed issue a person ordered', async () => {
    const session = made({ web: [ticket(7)] });
    seed(session, orderedByAnn('web-7', { issue: 7, repo: 'acme/web' }));

    ok(await say(session, 'once', 'ticket', 'size', 'web#7', '9'));

    assert.equal(issueOf(session, 'acme/web', 7).edited?.length, 1);
    assert.equal(await changedOf(session, 'web-7'), undefined);
  });

  for (const name of ['12', 'own#12']) {
    it(`for an order by the Brewery's alias, as does a rewrite, typed as ${name}`, async () => {
      for (const argv of [
        ['size', name, '9'],
        ['rewrite', name, 'New text.', '--title', 'New title'],
      ]) {
        const session = made({ brewery: [ticket(12)] });
        // One batch from before the edit, and one of a later order.
        seed(session, orderedByAnn('own-12', OWN_12));
        ok(await run(session, 'ticket', 'read', name));

        ok(await say(session, 'once', 'ticket', ...argv));

        assert.equal(issueOf(session, 'acme/brewery', 12).edited?.length, 1);
        assert.equal(await changedOf(session, 'own-12'), undefined);
        seed(session, [
          eventBuilders['batch.cancelled']({ batchId: 'own-12' }),
          ...orderedByAnn('own-12-2', OWN_12),
        ]);
        assert.equal(await changedOf(session, 'own-12-2'), undefined);
      }
    });

    it(`for an order of the Barkeeper by the Brewery's alias, as does a rewrite, typed as ${name}`, async () => {
      for (const argv of [
        ['size', name, '9'],
        ['rewrite', name, 'New text.'],
      ]) {
        const session = made({ brewery: [ticket(12)] });
        ok(await run(session, 'ticket', 'read', name));
        ok(await say(session, 'ticket', ...argv));

        ok(await say(session, 'recipe', 'own#12', 'nip', 'a small fix'));
      }
    });
  }

  describe('unless GitHub does not list it yet, which the command says', () => {
    /** A Brewery whose GitHub answers `path` after the write as if nothing had changed. */
    const late = (path: string, body: unknown): BarkeeperSession => {
      let wrote = false;
      return made({
        brewery: [ticket(12)],
        instead: (method, url) => {
          if (method === 'PATCH') wrote = true;
          return wrote && url.pathname.endsWith(path) ? { status: 200, body } : undefined;
        },
      });
    };
    const noEdit = {
      lastEditedAt: null,
      userContentEdits: { pageInfo: { hasNextPage: false }, nodes: [] },
    };
    const lateText = () =>
      late('/graphql', { data: { repository: { issue: noEdit, issueOrPullRequest: noEdit } } });
    const edits = (session: BarkeeperSession) =>
      [...(fold(recorded(session)).rewrites?.values() ?? [])].flat();

    it('a size', async () => {
      const session = lateText();

      refused(await say(session, 'ticket', 'size', '12', '9'), /#12 was sized.* may ask about it/);

      assert.match(bodyOf(session), /^Size: about 9 changed lines\.$/m);
      assert.match(JSON.stringify(recorded(session)), /about 9 changed lines/);
      assert.deepEqual(edits(session), []);
    });

    it('a rewrite of the text', async () => {
      const session = lateText();
      ok(await run(session, 'ticket', 'read', '12'));

      refused(
        await say(session, 'ticket', 'rewrite', '12', 'New text.'),
        /#12 was rewritten but not recorded.* may ask about it/,
      );

      assert.equal(bodyOf(session), 'New text.');
      assert.deepEqual(edits(session), []);
    });

    it('a rewrite whose new title alone is not listed', async () => {
      const session = late('/issues/12/events', []);
      ok(await run(session, 'ticket', 'read', '12'));

      refused(
        await say(session, 'ticket', 'rewrite', '12', 'New text.', '--title', 'New title'),
        /#12 was rewritten but not recorded.* may ask about it/,
      );

      assert.deepEqual(edits(session), []);
    });

    it('but not a size or a rewrite that changes nothing', async () => {
      const session = made({
        brewery: [ticket(12, { body: 'Text.\n\nSize: about 9 changed lines.' })],
      });
      ok(await run(session, 'ticket', 'read', '12'));

      ok(await say(session, 'ticket', 'size', '12', '9'));
      ok(await say(session, 'ticket', 'rewrite', '12', bodyOf(session).replaceAll('\n', '\\n')));

      assert.equal(issueOf(session, 'acme/brewery', 12).edited, undefined);
    });
  });

  it('says so when GitHub does not tell of the size it wrote, which is recorded all the same', async () => {
    let wrote = false;
    const session = talkBrewery({
      issues: [ticket(12)],
      instead: (method, url) => {
        if (method === 'PATCH') wrote = true;
        return wrote && url.pathname.endsWith('/issues/12/events')
          ? { status: 502, body: { message: 'the server broke' } }
          : undefined;
      },
    });
    seed(session, grantsOf(['size']));
    const before = recorded(session).length;

    refused(await say(session, 'ticket', 'size', '12', '9'), /#12 was sized.* may ask about it/);

    assert.match(bodyOf(session), /^Size: about 9 changed lines\.$/m);
    assert.match(JSON.stringify(recorded(session).slice(before)), /about 9 changed lines/);
  });
});
