// A repository's file that does not load: the one question its new orders wait on, its three
// answers (`again`, `replace`, `cancel`) from the terminal, a reply on GitHub and the Barkeeper,
// and what an answer holds. The state machine, intake, driver and commands are real; git, GitHub,
// the worktrees and the sessions are fakes, so no process starts.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import { defaultReminderMs } from '../../src/engine/command-log.ts';
import { fold } from '../../src/engine/fold.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { removeTree } from '../../src/platform/remove.ts';
import type { Event, Surface } from '../../src/schemas/events.ts';
import { append, eventsOf, grantsOf, KINDS, REASON } from '../helpers/barkeeper.ts';
import { cannedGhLogin, MADE_UP_GH, noDenylist } from '../helpers/canned-gh.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { githubToken } from '../helpers/order-secrets.ts';
import { type Folder, projectGit } from '../helpers/project-git.ts';
import {
  API,
  API_CLONE,
  BREWERY,
  brewery,
  FIRST,
  folder,
  LATER,
  laterVersion,
  projectCellar,
  projectSetup,
  projectStout,
  projectWriter,
  promptOf,
  succeeded,
  WEB,
  WEB_CLONE,
} from '../helpers/project-serve.ts';
import { brewer, config, recipe } from '../helpers/serve-brewery.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

/** What the stop asks, which a reply to it answers. */
const QUESTION = 'What do the new orders of this repository do about its broken files?';

const RECIPE = '.foedrum/recipes/stout.jsonc';
const SANITIZER = '.foedrum/brewers/sanitizer.md';

/** `projectStout` with a `stout` that does not load, which the Brewery has a version of. */
const brokenStout: Folder = { ...projectStout(), 'recipes/stout.jsonc': '{\n' };

/**
 * Two broken files, with a version in the Brewery and among the defaults, and a sound brewer of
 * the project's own.
 */
const twoBroken: Folder = {
  'recipes/stout.jsonc': '{\n',
  'brewers/sanitizer.md': 'no frontmatter\n',
  ...folder(projectWriter('cellarman', 'Brew the order the project way.')),
};

/** A broken recipe that no other version has. */
const onlyOwn: Folder = { 'recipes/mild.jsonc': '{\n' };

const DAY = 24 * 3_600_000;

type Cellar = ReturnType<typeof projectCellar>;
type Stuck = Extract<Event, { type: 'batch.stuck' }>;

const ORDERS = ['12-1', '13-1', '14-1'] as const;

/** Each time a batch was recorded stuck on a broken file, reminders included. */
const stops = (cellar: Cellar): Stuck[] =>
  cellar
    .events()
    .flatMap((event) =>
      event.type === 'batch.stuck' && (event.reason.kind as string) === 'broken_project'
        ? [event]
        : [],
    );

const askers = (cellar: Cellar): string[] => stops(cellar).map(({ batchId }) => batchId);

const laneOf = (cellar: Cellar, batchId: string): string | undefined => {
  const lane = fold(cellar.events()).batches.get(batchId)?.lane;
  return lane?.kind === 'stuck' ? `stuck ${lane.reason.kind}` : lane?.kind;
};

const stepsOf = (cellar: Cellar, batchId: string): string[] =>
  cellar.sessionsOf(batchId).map(({ ref }) => ref.stepId);

const chosen = (cellar: Cellar): string[] =>
  cellar.events().flatMap((event) => (event.type === 'batch.recipe_chosen' ? [event.batchId] : []));

/** A reply or command that answers the question of `batchId` with `word`. */
const answer = (cellar: Cellar, batchId: string, word: string, via: Surface = 'comment') =>
  cellar.log().issue(
    {
      kind: 'answer',
      batchId,
      by: 'ann',
      via,
      answers: [{ q: QUESTION, answer: word }],
      ...(via === 'barkeeper' || via === 'once' ? { barkeeperReason: REASON } : {}),
    },
    cellar.now(),
  );

const accepted = (cellar: Cellar, batchId: string, word: string): void => {
  const decision = answer(cellar, batchId, word);
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
};

describe('a broken file of a repository', () => {
  const f = serveFixture();

  const bodiesOf = (issue: number): string[] =>
    (f.api.comments.get(`${BREWERY}#${issue}`) ?? []).map(({ body }) => body);

  /** `text` without code marks and escapes. */
  const read = (text: string): string =>
    text.replace(/[`*]/g, '').replace(/\\([\\_[\]#|~!.-])/g, '$1');

  /** What Foedrum commented on issue `issue`. */
  const commented = (issue: number): string => read(bodiesOf(issue).join('\n'));

  /** The status comment of issue `issue`, and no other comment on it. */
  const statusOf = (issue: number): string =>
    read(
      bodiesOf(issue)
        .filter((body) => body.includes('### Foedrum · batch '))
        .join('\n'),
    );

  const lineOf = (text: string, file: string, version: RegExp): boolean =>
    text.split('\n').some((line) => line.includes(file) && version.test(line));

  /** A line that says which version is used, not only that there is one. */
  const usedOf = (version: string): RegExp =>
    new RegExp(`^(?=.*${version})(?=.*(used|uses|instead|in place|replac))`, 'i');

  /** Whether `text` names both files of `twoBroken`, each with the version used for it. */
  const namesBoth = (text: string): [boolean, boolean] => [
    lineOf(text, RECIPE, usedOf('Brewery')),
    lineOf(text, SANITIZER, usedOf('default')),
  ];

  /** Comments `body` on issue 12, a second after now, as `author`. */
  const replies = (cellar: Cellar, body: string, author = 'ann', association = 'OWNER'): void => {
    const key = `${BREWERY}#12`;
    const before = f.api.comments.get(key) ?? [];
    const created = new Date(cellar.now().getTime() + 1_000).toISOString();
    const id = 9_000 + before.length;
    f.api.comments.set(key, [...before, { id, author, association, body, created }]);
  };

  /** Whether an event of `batchId` records that a reply on GitHub decided it. */
  const byReply = (cellar: Cellar, batchId: string, type: Event['type']): boolean =>
    cellar
      .events()
      .some(
        (event) =>
          event.type === type &&
          'batchId' in event &&
          event.batchId === batchId &&
          'via' in event &&
          event.via === 'comment',
      );

  /** A Cellar of `acme/web` with these folders by commit, and the orders `batches`. */
  const cellarOf = (
    commits: Readonly<Record<string, Folder>>,
    batches: readonly string[] = ORDERS,
  ): Cellar => {
    const cellar = projectCellar(f, {
      setup: projectSetup(f.dir.path, { fields: { concurrency: 4 } }),
      project: projectGit({ [WEB_CLONE]: commits }),
    });
    for (const batchId of batches) cellar.order(batchId, { issue: Number.parseInt(batchId, 10) });
    return cellar;
  };

  /** A Cellar whose order `12-1` has asked about the files of `own`, with the others waiting. */
  const asking = async (own: Folder, later: Folder = own): Promise<Cellar> => {
    const cellar = cellarOf({ [FIRST]: own, [LATER]: later });
    await cellar.serve({ ticks: 20 });
    assert.deepStrictEqual(askers(cellar), ['12-1'], cellar.story());
    return cellar;
  };

  const run = async (cellar: Cellar, ...batches: string[]): Promise<void> => {
    await cellar.serve({
      ticks: 60,
      until: () => batches.every((batchId) => cellar.sessionsOf(batchId).length > 0),
    });
  };

  it('asks the engineer once when a project file is broken', async () => {
    const cellar = await asking(brokenStout);

    await cellar.serve({ ticks: 20 });

    assert.deepStrictEqual(askers(cellar), ['12-1'], cellar.story());
    assert.equal(laneOf(cellar, '12-1'), 'stuck broken_project');
    assert.equal(laneOf(cellar, '13-1'), 'ordered');
    assert.equal(laneOf(cellar, '14-1'), 'ordered');
    assert.deepStrictEqual(cellar.sessions, []);
  });

  it('names the repository, every broken file and what is wrong with each in the question', async () => {
    await asking(twoBroken);

    const text = commented(12);
    assert.ok(text.includes(WEB), text);
    assert.match(text, /\.foedrum\/recipes\/stout\.jsonc: \S/);
    assert.match(text, /\.foedrum\/brewers\/sanitizer\.md: \S/);
  });

  it('lets a running batch of the project go on while a new order of it asks', async () => {
    const cellar = cellarOf({ [FIRST]: projectStout(), [LATER]: brokenStout }, ['12-1']);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let ordered = false;

    await cellar.serve({
      ticks: 60,
      play: (session) =>
        session.ref.stepId === 'draft' && !ordered
          ? held.then(() => ({
              ending: {
                kind: 'succeeded' as const,
                output: { status: 'done', summary: 'Brewed', assumptions: [] },
              },
            }))
          : undefined,
      onTick: () => {
        if (!ordered && cellar.sessionsOf('12-1').length > 0) {
          ordered = true;
          cellar.tips.set(WEB, LATER);
          cellar.order('13-1', { issue: 13 });
        }
        if (stops(cellar).length > 0) release();
      },
      until: () => cellar.sessionsOf('12-1', 'taste').length > 0,
    });

    assert.deepStrictEqual(askers(cellar), ['13-1'], cellar.story());
    assert.deepStrictEqual(stepsOf(cellar, '12-1'), ['draft', 'polish', 'taste']);
  });

  it('reads the base as it is now at look again, and goes on when every file loads', async () => {
    const cellar = await asking(brokenStout, projectStout(laterVersion));
    cellar.tips.set(WEB, LATER);

    accepted(cellar, '12-1', 'again');
    await run(cellar, ...ORDERS);

    for (const batchId of ORDERS) {
      assert.equal(stepsOf(cellar, batchId)[0], 'draft', cellar.story());
      assert.match(promptOf(cellar.session(batchId, 'draft')), /Draft the order the later way\./);
    }
  });

  it('asks again at look again when a file of the base does not load', async () => {
    const cellar = await asking(brokenStout, { ...projectStout(), ...onlyOwn });
    cellar.tips.set(WEB, LATER);

    accepted(cellar, '12-1', 'again');
    await cellar.serve({ ticks: 20 });

    assert.equal(stops(cellar).length, 2, cellar.story());
    assert.match(commented(12), /\.foedrum\/recipes\/mild\.jsonc: \S/);
    assert.deepStrictEqual(cellar.sessions, []);
  });

  it("goes on with the Brewery's files at look again once the repository's files are turned off", async () => {
    const cellar = await asking(brokenStout);

    accepted(cellar, '12-1', 'again');
    await cellar.serve({
      setup: projectSetup(f.dir.path, {
        settings: { [WEB]: { projectFiles: false } },
        fields: { concurrency: 4 },
      }),
      ticks: 60,
      until: () => ORDERS.every((batchId) => cellar.sessionsOf(batchId).length > 0),
    });

    for (const batchId of ORDERS) {
      assert.deepStrictEqual(stepsOf(cellar, batchId), ['brew'], cellar.story());
    }
  });

  it('offers another version only when each broken file has one', async () => {
    const cellar = await asking({ 'recipes/stout.jsonc': '{\n', ...onlyOwn });

    const text = commented(12);
    assert.match(text, /foedrum answer 12 again/);
    assert.doesNotMatch(text, /foedrum answer 12 replace/);
    const decision = answer(cellar, '12-1', 'replace');
    assert.equal(decision.kind, 'refused', JSON.stringify(decision));
    assert.match(decision.kind === 'refused' ? decision.reason : '', /mild/);
    assert.equal(laneOf(cellar, '12-1'), 'stuck broken_project');
  });

  it("goes on with the Brewery's and default versions, and names each broken file with the version used", async () => {
    const cellar = await asking(twoBroken);
    assert.match(commented(12), /foedrum answer 12 replace/);

    accepted(cellar, '12-1', 'replace');
    await run(cellar, ...ORDERS);
    await cellar.serve({ ticks: 6 });

    for (const batchId of ORDERS) {
      assert.deepStrictEqual(stepsOf(cellar, batchId).slice(0, 1), ['brew'], cellar.story());
    }
    assert.deepStrictEqual(namesBoth(statusOf(12)), [true, true], statusOf(12));
  });

  it("replaces the broken files and no other: the project's sound brewer still counts", async () => {
    const cellar = await asking(twoBroken);

    accepted(cellar, '12-1', 'replace');
    await run(cellar, '12-1');

    assert.match(promptOf(cellar.session('12-1', 'brew')), /Brew the order the project way\./);
  });

  it('holds a second order at the limit of the recipe version that the answer picked', async () => {
    const limited = JSON.stringify({ ...JSON.parse(recipe), concurrency: 1 });
    const cellar = projectCellar(f, {
      setup: projectSetup(f.dir.path, {
        files: brewery({ recipes: [{ path: 'recipes/stout.jsonc', text: limited }] }),
        fields: { concurrency: 4 },
      }),
      project: projectGit({ [WEB_CLONE]: { [FIRST]: brokenStout } }),
    });
    cellar.order('12-1', { issue: 12 });
    cellar.order('13-1', { issue: 13 });
    await cellar.serve({ ticks: 20 });
    assert.deepStrictEqual(askers(cellar), ['12-1'], cellar.story());
    accepted(cellar, '12-1', 'replace');
    let release = () => {};
    const brewing = new Promise<void>((resolve) => {
      release = resolve;
    });
    let whileBrewing: string[] = [];

    await cellar.serve({
      ticks: 30,
      play: (session) =>
        session.ref.batchId === '12-1' ? brewing.then(() => succeeded(session)) : undefined,
      onTick: (tick) => {
        if (tick !== 20) return;
        whileBrewing = chosen(cellar);
        release();
      },
    });

    assert.deepStrictEqual(whileBrewing, ['12-1'], cellar.story());
  });

  it('says in the status comment of each order that runs on the answer that it does', async () => {
    const cellar = await asking(twoBroken);
    for (const issue of [13, 14]) {
      assert.deepStrictEqual(namesBoth(statusOf(issue)), [false, false], statusOf(issue));
    }

    accepted(cellar, '12-1', 'replace');
    await run(cellar, ...ORDERS);
    await cellar.serve({ ticks: 6 });

    for (const issue of [13, 14]) {
      assert.deepStrictEqual(namesBoth(statusOf(issue)), [true, true], statusOf(issue));
    }
  });

  /** A Cellar that answered `replace` for `12-1`, and a serve that ran it. */
  const replaced = async (later: Folder): Promise<Cellar> => {
    const cellar = cellarOf({ [FIRST]: twoBroken, [LATER]: later }, ['12-1']);
    await cellar.serve({ ticks: 20 });
    accepted(cellar, '12-1', 'replace');
    await run(cellar, '12-1');
    cellar.tips.set(WEB, LATER);
    cellar.order('13-1', { issue: 13 });
    return cellar;
  };

  it('holds the answer over a restart for a later order while the files on the base are unchanged, though the base moved', async () => {
    const cellar = await replaced(twoBroken);

    await run(cellar, '13-1');
    await cellar.serve({ ticks: 6 });

    assert.deepStrictEqual(askers(cellar), ['12-1'], cellar.story());
    assert.deepStrictEqual(stepsOf(cellar, '13-1').slice(0, 1), ['brew']);
    assert.deepStrictEqual(namesBoth(statusOf(13)), [true, true], statusOf(13));
  });

  it('asks again for a later order once a sound file of the base changed, the broken ones as they were', async () => {
    const newer = folder(projectWriter('cellarman', 'Brew the order the newer way.'));
    const cellar = await replaced({ ...twoBroken, ...newer });

    await cellar.serve({ ticks: 20 });

    assert.deepStrictEqual(askers(cellar), ['12-1', '13-1'], cellar.story());
    assert.deepStrictEqual(stepsOf(cellar, '13-1'), []);
  });

  it('asks again for a later order once the files on the base changed and one is broken', async () => {
    const cellar = await replaced({ ...twoBroken, 'recipes/stout.jsonc': '[\n' });

    await cellar.serve({ ticks: 20 });

    assert.deepStrictEqual(askers(cellar), ['12-1', '13-1'], cellar.story());
    assert.deepStrictEqual(stepsOf(cellar, '13-1'), []);
  });

  it("gives a later order the project's files once they changed on the base and load", async () => {
    const cellar = await replaced(projectStout(laterVersion));

    await run(cellar, '13-1');

    assert.match(promptOf(cellar.session('13-1', 'draft')), /Draft the order the later way\./);
  });

  it('asks one question for each project with broken files, and an answer leaves the other open', async () => {
    f.api = fakeGitHubApi({
      login: 'ann',
      issues: {
        [BREWERY]: [],
        [WEB]: [22, 23].map((number) => ({
          number,
          labels: [],
          author: 'alice',
          title: 'Dark',
          body: 'Add it to the web.',
        })),
        [API]: [21, 24].map((number) => ({
          number,
          labels: [],
          author: 'alice',
          title: 'Dark',
          body: 'Add it to the api.',
        })),
      },
    });
    const setup = projectSetup(f.dir.path, {
      repositories: [WEB, API],
      fields: { concurrency: 4 },
    });
    const project = projectGit({
      [WEB_CLONE]: { [FIRST]: brokenStout },
      [API_CLONE]: { [FIRST]: brokenStout },
    });
    const cellar = projectCellar(f, { setup: { ...setup, sandbox: true }, project });
    cellar.order('web-22', { issue: 22, repo: WEB });
    cellar.order('api-21', { issue: 21, repo: API });
    cellar.order('web-23', { issue: 23, repo: WEB });
    cellar.order('api-24', { issue: 24, repo: API });
    await cellar.serve({ ticks: 30 });
    assert.deepStrictEqual(askers(cellar).toSorted(), ['api-21', 'web-22'], cellar.story());

    accepted(cellar, 'web-22', 'replace');
    await run(cellar, 'web-22', 'web-23');

    assert.equal(stepsOf(cellar, 'web-23')[0], 'brew', cellar.story());
    assert.equal(laneOf(cellar, 'api-21'), 'stuck broken_project');
    assert.equal(laneOf(cellar, 'api-24'), 'ordered');
    assert.equal(stops(cellar).length, 2, cellar.story());
  });

  it('ends the order that asks at cancel, and lets the next waiting order ask', async () => {
    const cellar = await asking(brokenStout);

    accepted(cellar, '12-1', 'cancel');
    await cellar.serve({ ticks: 20 });

    assert.equal(laneOf(cellar, '12-1'), 'cancelled');
    assert.deepStrictEqual(askers(cellar), ['12-1', '13-1'], cellar.story());
    assert.equal(laneOf(cellar, '14-1'), 'ordered');
    assert.deepStrictEqual(cellar.sessions, []);
  });

  it('picks no version with no answer, also after the reminder time passed', async () => {
    const cellar = await asking(twoBroken);
    const later = new Date(cellar.now().getTime() + defaultReminderMs + DAY);

    await cellar.serve({ ticks: 20, overrides: { clock: () => later } });

    assert.ok(stops(cellar).filter(({ batchId }) => batchId === '12-1').length > 1, cellar.story());
    assert.deepStrictEqual(chosen(cellar), []);
    assert.deepStrictEqual(cellar.sessions, []);
    assert.equal(laneOf(cellar, '12-1'), 'stuck broken_project');
  });

  it('keeps the waiting orders ordered once their routing deadline passed', async () => {
    const cellar = await asking(brokenStout);
    const later = new Date(cellar.now().getTime() + defaultReminderMs + DAY);

    await cellar.serve({ ticks: 20, overrides: { clock: () => later } });

    assert.equal(laneOf(cellar, '13-1'), 'ordered', cellar.story());
    assert.equal(laneOf(cellar, '14-1'), 'ordered', cellar.story());
  });

  it('says in the status comment of a waiting order which batch asks', async () => {
    await asking(brokenStout);

    assert.match(
      statusOf(13),
      /waiting for batch 12-1, which asks what to do about the broken files of its repository/,
    );
  });

  it('reminds of the open question at the same times as of every other stop', async () => {
    const cellar = await asking(brokenStout);
    const [stop] = stops(cellar);
    assert.ok(stop);
    assert.equal(Date.parse(stop.remindAt) - Date.parse(stop.at), defaultReminderMs);
    const due = Date.parse(stop.remindAt);
    const remind = (at: number) =>
      cellar.log().issue({ kind: 'remind', batchId: '12-1' }, new Date(at));

    assert.equal(remind(due - 1).kind, 'refused');
    assert.equal(remind(due).kind, 'accepted');
    const next = stops(cellar).at(-1);
    assert.equal(Date.parse(next?.remindAt ?? '') - due, defaultReminderMs);
  });

  it('takes the answer again from a reply on the Brewery issue', async () => {
    const cellar = await asking(brokenStout, projectStout(laterVersion));
    cellar.tips.set(WEB, LATER);

    replies(cellar, '/foedrum answer again');
    await run(cellar, ...ORDERS);

    assert.ok(byReply(cellar, '12-1', 'batch.resumed'), cellar.story());
    assert.match(promptOf(cellar.session('12-1', 'draft')), /Draft the order the later way\./);
  });

  it('takes the answer replace from a reply on the Brewery issue', async () => {
    const cellar = await asking(twoBroken);

    replies(cellar, '/foedrum answer replace');
    await run(cellar, ...ORDERS);

    assert.ok(byReply(cellar, '12-1', 'batch.resumed'), cellar.story());
    assert.deepStrictEqual(stepsOf(cellar, '12-1').slice(0, 1), ['brew']);
  });

  it('takes the answer cancel from a reply on the Brewery issue', async () => {
    const cellar = await asking(brokenStout);

    replies(cellar, '/foedrum answer cancel');
    await cellar.serve({ ticks: 40 });

    assert.ok(byReply(cellar, '12-1', 'batch.cancelled'), cellar.story());
    assert.equal(laneOf(cellar, '12-1'), 'cancelled');
  });

  it("takes no answer from a stranger's reply, nor from a sentence that quotes the command", async () => {
    const cellar = await asking(brokenStout, projectStout(laterVersion));
    cellar.tips.set(WEB, LATER);

    // Each is served alone: a later reply would hide an earlier one from a reader of the newest.
    for (const [body, author, association] of [
      ['/foedrum answer cancel', 'mallory', 'NONE'],
      ['Do not type /foedrum answer cancel before the fix is merged.', 'ann', 'OWNER'],
    ] as const) {
      replies(cellar, body, author, association);
      await cellar.serve({ ticks: 40 });
      assert.equal(laneOf(cellar, '12-1'), 'stuck broken_project', cellar.story());
    }
    replies(cellar, '/foedrum answer again');
    await run(cellar, ...ORDERS);

    assert.equal(stepsOf(cellar, '12-1')[0], 'draft', cellar.story());
  });

  it('takes a reply once: it does not answer the question asked after it', async () => {
    const cellar = await asking(brokenStout);

    replies(cellar, '/foedrum answer again');
    await cellar.serve({ ticks: 40 });
    await cellar.serve({ ticks: 40 });

    assert.equal(stops(cellar).length, 2, cellar.story());
    assert.equal(laneOf(cellar, '12-1'), 'stuck broken_project');
  });

  it('lets the Barkeeper look again with its retry right', async () => {
    const cellar = await asking(brokenStout);

    const without = answer(cellar, '12-1', 'again', 'barkeeper');
    append(f.store, grantsOf(['retry']));
    const withRight = answer(cellar, '12-1', 'again', 'barkeeper');

    assert.match(without.kind === 'refused' ? without.reason : without.kind, /no right retry/);
    assert.equal(withRight.kind, 'accepted', JSON.stringify(withRight));
  });

  it('lets the Barkeeper cancel with its cancel right', async () => {
    const cellar = await asking(brokenStout);

    const without = answer(cellar, '12-1', 'cancel', 'barkeeper');
    append(f.store, grantsOf(['cancel']));
    const withRight = answer(cellar, '12-1', 'cancel', 'barkeeper');

    assert.match(without.kind === 'refused' ? without.reason : without.kind, /no right cancel/);
    assert.equal(withRight.kind, 'accepted', JSON.stringify(withRight));
    assert.equal(laneOf(cellar, '12-1'), 'cancelled');
  });

  it('refuses the Barkeeper the answer that picks another version, with every right', async () => {
    const cellar = await asking(twoBroken);
    append(f.store, grantsOf(KINDS));

    const decision = answer(cellar, '12-1', 'replace', 'barkeeper');

    assert.match(decision.kind === 'refused' ? decision.reason : decision.kind, /engineer's/);
    assert.equal(laneOf(cellar, '12-1'), 'stuck broken_project');
  });

  it("lets foedrum once pick another version on the engineer's word, recorded and shown as typed by the Barkeeper", async () => {
    const cellar = await asking(twoBroken);

    const decision = answer(cellar, '12-1', 'replace', 'once');
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    await run(cellar, '12-1');
    await cellar.serve({ ticks: 6 });

    const record = cellar.events().findLast((event) => event.type === 'barkeeper.decided');
    assert.ok(record?.type === 'barkeeper.decided', cellar.story());
    assert.deepStrictEqual([record.command, record.engineerAsked], ['answer', true]);
    assert.match(commented(12), /typed by the Barkeeper/i);
  });

  it('escapes the text of a broken file in the question, and leaves no secret in it', async () => {
    // Two files, so the line a secret filter leaves out is not the one the markup is on.
    await asking({
      'recipes/stout.jsonc': JSON.stringify({ 'marmalade @acme/everyone <img src=x>': 1 }),
      'recipes/mild.jsonc': JSON.stringify({ [`quince ${githubToken()}`]: 1 }),
    });

    const bodies = bodiesOf(12).join('\n');
    assert.ok(bodies.includes(RECIPE.slice('.foedrum/'.length)), bodies);
    assert.ok(bodies.includes('recipes/mild.jsonc'), bodies);
    assert.match(bodies, /marmalade/);
    assert.ok(!bodies.includes(githubToken()), bodies);
    // What GitHub renders: code blocks and code spans are shown as they are written.
    const rendered = bodies.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
    assert.doesNotMatch(rendered, /(?<!\\)<img/);
    assert.doesNotMatch(rendered, /@acme\/everyone/);
  });
});

describe('the commands over a ledger with a question about a broken file', () => {
  const f = serveFixture();
  let checkout: TempDir;
  let clone: string;

  beforeEach(() => {
    checkout = makeTempDir('broken-project-cli');
    clone = join(checkout.path, 'clones', 'web');
    for (const each of ['.foedrum', 'brewers', 'recipes']) mkdirSync(join(checkout.path, each));
    mkdirSync(clone, { recursive: true });
    writeFileSync(join(checkout.path, 'foedrum.jsonc'), config());
    writeFileSync(
      join(checkout.path, '.foedrum', 'local.jsonc'),
      JSON.stringify({ workRoot: join(checkout.path, 'work'), clones: { [WEB]: clone } }),
    );
    writeFileSync(join(checkout.path, 'brewers', 'cellarman.md'), brewer);
    writeFileSync(join(checkout.path, 'recipes', 'stout.jsonc'), recipe);
  });
  afterEach(() => removeTree(checkout.path));

  const storeFile = () => join(checkout.path, '.foedrum', 'index.db');

  /** The ledger of a serve whose order `12-1` asked about `twoBroken`, in the checkout. */
  const ledger = async (): Promise<void> => {
    const cellar = projectCellar(f, {
      setup: projectSetup(f.dir.path),
      project: projectGit({ [WEB_CLONE]: { [FIRST]: twoBroken } }),
    });
    cellar.order('12-1', { issue: 12 });
    cellar.order('13-1', { issue: 13 });
    await cellar.serve({ ticks: 20 });
    assert.deepStrictEqual(askers(cellar), ['12-1'], cellar.story());
    const writer = openSqliteEventStore(storeFile());
    try {
      append(writer, cellar.events());
    } finally {
      writer.close();
    }
  };

  const written = (): Event[] => {
    const reader = openSqliteEventStore(storeFile(), { readOnly: true });
    try {
      return eventsOf(reader);
    } finally {
      reader.close();
    }
  };

  /** `foedrum` run in the checkout, over a clone whose base holds `twoBroken`. */
  const foedrum = async (argv: readonly string[]) => {
    const project = projectGit({ [clone]: { [FIRST]: twoBroken } });
    const api = fakeGitHubApi({ login: 'ann', issues: {} });
    const gh = ghOver(api.fetch).exec;
    const exec: ExecProcess = async (_file, args, options) => {
      const done = (exitCode: number, stdout: string, stderr = '') => ({
        exitCode,
        stdout,
        stderr,
        output: stdout,
      });
      const at = args.findIndex((arg) => arg === 'ls-tree' || arg === 'cat-file');
      if (at >= 0) {
        const given = options.stdin === undefined ? {} : { stdin: options.stdin };
        const { code, stdout, stderr } = await project.git(clone, args.slice(at), given);
        return done(code ?? 1, stdout, stderr);
      }
      if (args.includes('--git-common-dir')) return done(0, `${join(clone, '.git')}\nsha1\n`);
      if (args.includes('ls-remote')) return done(0, `${FIRST}\trefs/heads/main\n`);
      return done(0, args.includes('rev-parse') ? `${FIRST}\n` : '');
    };
    const login = cannedGhLogin(exec);
    return cliFromCheckout([...argv], checkout.path, {
      exec: (file, args, options) =>
        file !== 'git' && args[0] === 'api' ? gh(file, args, options) : login(file, args, options),
      resolve: (name) => (name === 'gh' ? MADE_UP_GH : `/made-up/bin/${name}`),
      denylist: noDenylist,
      user: () => 'ann',
      env: {},
    });
  };

  for (const [word, recorded] of [
    ['again', 'batch.resumed'],
    ['replace', 'batch.resumed'],
    ['cancel', 'batch.cancelled'],
  ] as const) {
    it(`takes the answer ${word} from foedrum answer`, async () => {
      await ledger();
      const before = written().length;

      const { exitCode, stderr } = await foedrum(['answer', '12', word]);

      assert.equal(exitCode, 0, stderr);
      const added = written().slice(before);
      assert.ok(
        added.some((event) => event.type === recorded),
        added.map(({ type }) => type).join(' '),
      );
    });
  }

  it('names each broken file and its repository in foedrum status', async () => {
    await ledger();

    const { stdout, stderr } = await foedrum(['status']);

    for (const text of [WEB, RECIPE, SANITIZER]) assert.ok(stdout.includes(text), stdout + stderr);
  });

  it('shows in foedrum status that another new order of the project waits for the one that asks', async () => {
    await ledger();

    const { stdout, stderr } = await foedrum(['status']);

    assert.match(stdout, /(13-1|#13\b).*wait.*(12-1|#12\b)/i, stderr);
  });

  it('names each broken file and its repository in foedrum doctor', async () => {
    await ledger();

    const { stdout, stderr } = await foedrum(['doctor']);

    for (const text of [WEB, RECIPE, SANITIZER]) assert.ok(stdout.includes(text), stdout + stderr);
  });
});
