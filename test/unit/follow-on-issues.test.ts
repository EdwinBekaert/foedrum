// Once a batch's pull requests merged, each acceptance item left built in part or missing, and each
// capability a brewer reported missing, is an item of the batch's section in the leftovers issue of
// the target repository (#840). The command log is the real one on a store in memory, the target's
// code host is the Brewery's marks on a fake GitHub API, and no process starts.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import {
  type Driver,
  type DriverEffects,
  type DriverNotice,
  openDriver,
} from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { combineEffects } from '../../src/engine/effects.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import type { MissingCapability } from '../../src/engine/handover.ts';
import { orderEffects } from '../../src/engine/issue-claims.ts';
import { type MutantsCapHost, mutantsCapEffects } from '../../src/engine/mutants-cap.ts';
import {
  type PreExistingHost,
  preExistingIssueEffects,
} from '../../src/engine/pre-existing-issues.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { type StatusComments, statusEffects } from '../../src/engine/status-comment.ts';
import type { TastingFinding } from '../../src/schemas/out-doc.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { decomposedCommand } from '../helpers/decomposed.ts';
import { eventBuilders } from '../helpers/events.ts';
import type { FakeApiIssue } from '../helpers/fake-github-api.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import {
  absent,
  approved,
  blocked,
  done,
  fixed,
  inPart,
  leftAsPreExisting,
} from '../helpers/follow-on-endings.ts';
import { filedOf, itemsOf } from '../helpers/leftovers.ts';
import { LEFTOVERS_ISSUE, mutantsHost } from '../helpers/mutants-host.ts';

const brewery = 'alice/brewery';
const target = 'acme/web';
const web = 'https://github.com/acme/web/pull/31';
const lib = 'https://github.com/acme/lib/pull/8';
/** The target's pull request, its repository in another case than the worktree names it. */
const cased = 'https://github.com/Acme/Web/pull/31';
const now = new Date('2026-12-19T09:00:00.000Z');
/** When a batch is ordered: before every later command and every pass, which are at `now`. */
const orderedAt = new Date('2026-12-19T07:00:00.000Z');
const recipes = fakeRecipes({
  lined: fakeRecipe({
    steps: ['implement', 'acceptance'],
    routes: { acceptance: { findings: 'implement' } },
    maxRounds: 2,
    pullRequests: [web],
  }),
  pair: fakeRecipe({
    steps: ['implement', 'acceptance', 'audit'],
    routes: { acceptance: { findings: 'implement' }, audit: { findings: 'implement' } },
    maxRounds: 1,
    pullRequests: [web],
  }),
  strict: fakeRecipe({
    steps: ['implement', 'acceptance', 'tidy'],
    routes: { acceptance: { findings: 'implement' } },
    maxRounds: 0,
    pullRequests: [web],
  }),
  // The target's pull request is listed second, so the first one does not name the target.
  both: fakeRecipe({ steps: ['implement', 'acceptance'], pullRequests: [lib, web] }),
  none: fakeRecipe({ steps: ['implement', 'acceptance'], pullRequests: [] }),
  cased: fakeRecipe({ steps: ['implement', 'acceptance'], pullRequests: [cased] }),
});

/** What the acceptance lens reports as built though nothing asked for it: no item is unmet. */
const unasked: TastingFinding = {
  file: 'src/extra.ts',
  line: 3,
  severity: 'minor',
  why: 'A --verbose option nobody asked for',
  introduced: true,
  confidence: 0.7,
};
const capability: MissingCapability = {
  capability: 'A repository of its own for a Brewery order',
  file: 'src/order.ts',
  line: 12,
};

/** The Brewery's issues in memory, numbered from 70, by the titles opened. */
const breweryInMemory = () => {
  const titles: string[] = [];
  const host: PreExistingHost = {
    findIssue: async () => undefined,
    openIssue: async (title) => {
      titles.push(title);
      return { number: 69 + titles.length, id: 6999 + titles.length };
    },
    createLabel: async () => {},
  };
  return { host, titles };
};

/** Status comments kept in memory, and their latest body. */
const commentsInMemory = () => {
  const bodies = new Map<number, string>();
  const comments: StatusComments = {
    find: async (_repo, _issue, marker) => {
      const found = [...bodies].find(([, body]) => body.endsWith(marker));
      return found === undefined ? undefined : { id: found[0], body: found[1] };
    },
    read: async (_repo, id) => bodies.get(id),
    create: async (_repo, _issue, body) => {
      bodies.set(bodies.size + 1, body);
      return bodies.size;
    },
    edit: async (_repo, id, body) => {
      bodies.set(id, body);
      return 'edited';
    },
  };
  return { comments, latest: () => [...bodies.values()].at(-1) ?? '' };
};

describe('unmet items and missing capabilities in the leftovers issue (#840)', () => {
  let store: EventStore;
  let log: CommandLog;
  let notices: DriverNotice[];
  const drivers: Driver[] = [];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    notices = [];
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  const drive = async (effects: DriverEffects): Promise<Driver> => {
    const driver = await openDriver({
      store,
      runner: { start: () => assert.fail('no attempt starts'), progress: () => undefined },
      recipes,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      effects,
      report: (notice) => notices.push(notice),
    });
    drivers.push(driver);
    return driver;
  };
  const statusOf = (comments: StatusComments) =>
    statusEffects({ brewery, comments, recipes, clock: () => now });
  const leftoversOn = (host: MutantsCapHost) =>
    mutantsCapEffects({ host, recipes, subOrderLines: 1500 });
  const open = (host: MutantsCapHost, comments?: StatusComments): Promise<Driver> =>
    drive(
      comments === undefined
        ? leftoversOn(host)
        : combineEffects(leftoversOn(host), statusOf(comments)),
    );

  const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = log.issue(
      command,
      'kind' in command && command.kind === 'order' ? orderedAt : now,
    );
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  /** The scheduled attempt of `stepId`, started in a worktree of the target and ended. */
  const run = (
    stepId: string,
    ending: Ending,
    {
      missing,
      batchId = '12-1',
      repo = target,
    }: { missing?: MissingCapability[]; batchId?: string; repo?: string } = {},
  ): void => {
    const attempts = log.state().batches.get(batchId)?.steps.get(stepId)?.attempts;
    const attempt = Math.max(...(attempts?.keys() ?? []));
    assert.equal(attempts?.get(attempt)?.phase, 'scheduled', `${stepId} is scheduled`);
    const ref = { batchId, stepId, attempt };
    const worktree = {
      repo,
      path: `/w/${stepId}`,
      branch: stepId,
      commit: 'c'.repeat(40),
    };
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({ at: '2026-12-19T08:00:00.000Z', ...ref, worktree }),
    });
    accept({ kind: 'finish', ...ref, ending, ...(missing === undefined ? {} : { missing }) });
  };
  const ordered = (recipe: string, batchId = '12-1', issue = 12): void => {
    accept({ kind: 'order', batchId, order: { issue } });
    accept({ kind: 'route', batchId, recipe, reason: 'label', source: 'label' });
  };
  const ended = (state: 'merged' | 'closed', batchId = '12-1', pullRequest = web): void =>
    accept({
      kind: 'record',
      event: eventBuilders['pull_request.ended']({ batchId, pullRequest, state }),
    });
  /** Batch `batchId` on tap after the acceptance Taster approved at once with `findings`. */
  const approvedOnce = (findings: TastingFinding[], batchId = '12-1', issue = 12): void => {
    ordered('lined', batchId, issue);
    run('implement', done(), { batchId });
    run('acceptance', approved(findings), { batchId });
    assert.equal(log.state().batches.get(batchId)?.lane.kind, 'on_tap');
  };
  /** The issues open after one pass over the batches as they stand. */
  const opened = async (): Promise<FakeApiIssue[]> => {
    const github = mutantsHost();
    const driver = await open(github.host);
    await driver.tick();
    return github.issues();
  };
  /** The body of the one issue open after one pass. */
  const filedBody = async (): Promise<string> => {
    const [issue, ...more] = await opened();
    assert.ok(issue !== undefined && more.length === 0, 'one leftovers issue');
    return issue.body ?? '';
  };
  /** The items of the one issue open after one pass. */
  const filedItems = async (): Promise<string[]> => itemsOf(await filedBody());
  /** Whether the status comment showed the end of batch 12-1, as the store folds it now. */
  const shown = (): boolean | undefined =>
    createCommandLog({ store, recipes }).state().batches.get('12-1')?.endShown;

  it('lists an item an approval left built in part in the leftovers issue of the target, once merged', async () => {
    approvedOnce([inPart]);
    const github = mutantsHost();
    const driver = await open(github.host);
    await driver.tick();
    assert.equal(github.issues().length, 0, 'none while the pull request is open');
    ended('merged');
    await driver.tick();
    await driver.tick();
    assert.equal(github.api.issues[target]?.length, 1);
    assert.equal(github.issues().length, 1);
    const body = github.issues()[0]?.body ?? '';
    assert.match(body, /Still missing/);
    const [item = '', ...more] = itemsOf(body);
    assert.deepStrictEqual(more, []);
    assert.match(item, /share the ordering code with the pr/);
    assert.match(item, /src\/status\.ts:40/);
    assert.match(body, /acme\/web#31|github\.com\/acme\/web\/pull\/31/);
    assert.match(body, /12-1/);
    // A bare #12 would link to issue 12 of the target repository, not to the Brewery's.
    assert.doesNotMatch(body, /(?<![\w/.-])#12\b/);
    assert.deepStrictEqual(notices, []);
  });

  it('opens the issue for an unmet item with the foedrum:leftovers label alone', async () => {
    approvedOnce([inPart]);
    ended('merged');
    const issues = await opened();
    assert.deepStrictEqual(
      issues.map(({ labels }) => labels),
      [['foedrum:leftovers']],
    );
  });

  it('the leftovers label is made on the target repository before the issue opens', async () => {
    approvedOnce([inPart]);
    ended('merged');
    const { host } = mutantsHost();
    const calls: string[] = [];
    const driver = await open({
      ...host,
      createLabel: async (repo, label) => {
        calls.push(`label ${label} on ${repo}`);
      },
      openIssue: async (...args) => {
        calls.push(`issue on ${args[0]}`);
        return host.openIssue(...args);
      },
    });
    await driver.tick();
    assert.deepStrictEqual(calls, ['label foedrum:leftovers on acme/web', 'issue on acme/web']);
  });

  it('gives the search for the section the time the batch was ordered', async () => {
    approvedOnce([inPart]);
    ended('merged');
    const searched: (string | undefined)[] = [];
    const driver = await open({
      ...mutantsHost().host,
      findIssue: async (_repo, _marker, _signal, orderedAt) => {
        searched.push(orderedAt);
        return undefined;
      },
    });
    await driver.tick();
    assert.deepStrictEqual(searched, [orderedAt.toISOString()]);
  });

  it('lists a capability a brewer reported missing, with its file and line', async () => {
    ordered('lined');
    run('implement', done(), { missing: [capability] });
    run('acceptance', approved());
    ended('merged');
    const body = await filedBody();
    assert.match(body, /Still missing/);
    const [item = '', ...more] = itemsOf(body);
    assert.deepStrictEqual(more, []);
    assert.match(item, /A repository of its own/);
    assert.match(item, /src\/order\.ts:12/);
    assert.match(body, /acme\/web#31|github\.com\/acme\/web\/pull\/31/);
    assert.match(body, /12-1/);
  });

  it('lists none for an acceptance finding that judges no item unmet, beside an item that is', async () => {
    approvedOnce([unasked, absent]);
    ended('merged');
    const body = await filedBody();
    assert.equal(itemsOf(body).length, 1);
    assert.match(body, /add a --yaml flag/);
    assert.doesNotMatch(body, /--verbose/);
  });

  it('lists none for an item a fix round closed, and the item the next round still judges unmet', async () => {
    ordered('lined');
    run('implement', done());
    run('acceptance', blocked([absent, inPart]));
    run('implement', done([fixed(absent), fixed(inPart)], 'Added the --yaml flag'));
    run('acceptance', approved([inPart]));
    ended('merged');
    const [item = '', ...more] = await filedItems();
    assert.deepStrictEqual(more, []);
    assert.match(item, /share the ordering code/);
  });

  it('lists an item two approving rounds both judge unmet once', async () => {
    ordered('pair');
    run('implement', done());
    run('acceptance', approved([inPart]));
    run('audit', blocked([unasked]));
    run('implement', done());
    run('acceptance', approved([inPart]));
    run('audit', approved());
    ended('merged');
    const items = await filedItems();
    assert.equal(items.length, 1);
    assert.match(items[0] ?? '', /share the ordering code/);
  });

  it('lists an unmet item a person skipped past with no fix round', async () => {
    ordered('strict');
    run('implement', done());
    run('acceptance', blocked([absent]));
    assert.equal(log.state().batches.get('12-1')?.lane.kind, 'stuck');
    accept({ kind: 'skip', batchId: '12-1', by: 'ann', via: 'terminal' });
    run('tidy', done());
    ended('merged');
    const items = await filedItems();
    assert.equal(items.length, 1);
    assert.match(items[0] ?? '', /add a --yaml flag/);
  });

  it('lists an item still unmet when the fix rounds are used up and a person skips on', async () => {
    ordered('pair');
    run('implement', done());
    run('acceptance', blocked([absent]));
    run('implement', done([fixed(absent)]));
    run('acceptance', blocked([absent]));
    assert.equal(log.state().batches.get('12-1')?.lane.kind, 'stuck');
    accept({ kind: 'skip', batchId: '12-1', by: 'ann', via: 'terminal' });
    run('audit', approved());
    ended('merged');
    const items = await filedItems();
    assert.equal(items.length, 1);
    assert.match(items[0] ?? '', /add a --yaml flag/);
  });

  /** A finding the change introduced, and another at another place. */
  const jitter: TastingFinding = {
    file: 'src/old.ts',
    line: 9,
    severity: 'major',
    why: 'The retry has no jitter',
    introduced: true,
    confidence: 0.8,
  };
  const unlogged: TastingFinding = {
    ...jitter,
    file: 'src/other.ts',
    line: 4,
    why: 'The log names no batch',
  };
  /** `finding` as a later round words it when it raises it again. */
  const again = (finding: TastingFinding): TastingFinding => ({
    ...finding,
    why: 'It still does, as the first round said',
  });

  /**
   * Batch 12-1, merged: the acceptance Taster asks for changes with `first`, the fix round leaves
   * each as pre-existing, the Taster asks again with `second`, which makes the batch Stuck, and a
   * person goes on past the stop.
   */
  const pastTheStop = (
    first: TastingFinding[],
    second: TastingFinding[],
    past: 'ignore' | 'skip',
  ): void => {
    ordered('pair');
    run('implement', done());
    run('acceptance', blocked(first));
    run('implement', done(first.map(leftAsPreExisting)));
    run('acceptance', blocked(second));
    const by = { batchId: '12-1', by: 'ann', via: 'terminal' } as const;
    accept(
      past === 'skip'
        ? { kind: 'skip', ...by }
        : { kind: 'answer', ...by, answers: [], findings: { fix: [], ignore: 'all' } },
    );
    run('audit', approved());
    ended('merged');
  };

  it('files no finding a person ignored, though an earlier round answered it pre-existing (#2241)', async () => {
    pastTheStop([jitter, unlogged], [again(jitter)], 'ignore');
    const body = await filedBody();
    assert.equal(itemsOf(body).length, 1, body);
    assert.match(body, /src\/other\.ts:4/);
    assert.doesNotMatch(body, /src\/old\.ts/);
  });

  it('files the other finding about the change as a whole when a person ignored one (#2241)', async () => {
    const { file, line, ...whole } = jitter;
    const silent = { ...whole, why: 'The change logs nothing' };
    pastTheStop([whole, silent], [whole], 'ignore');
    const body = await filedBody();
    assert.equal(itemsOf(body).length, 1, body);
    assert.match(body, /The change logs nothing/);
    assert.doesNotMatch(body, /The retry has no jitter/);
  });

  it('files no unmet item a person ignored, though an earlier round answered it pre-existing (#2241)', async () => {
    pastTheStop([inPart, absent], [inPart], 'ignore');
    const items = await filedItems();
    assert.equal(items.length, 1, items.join('\n'));
    assert.match(items[0] ?? '', /add a --yaml flag/);
  });

  it('files the pre-existing answer to a finding a person skipped past', async () => {
    pastTheStop([jitter, unlogged], [again(jitter)], 'skip');
    const body = await filedBody();
    assert.equal(itemsOf(body).length, 2, body);
    assert.match(body, /src\/old\.ts:9/);
  });

  it('files a finding of another lens at the place of one a person ignored', async () => {
    const slow = { ...jitter, lens: 'diff/correctness' };
    const owned = { ...jitter, lens: 'diff/design', why: 'Two places own the retry' };
    pastTheStop([slow, owned], [again(slow)], 'ignore');
    assert.match(await filedBody(), /Two places own the retry/);
  });

  it("files a step's finding though a person ignored another step's at its place", async () => {
    const drawn = { ...jitter, why: 'The jitter is drawn once' };
    ordered('pair');
    run('implement', done());
    run('acceptance', blocked([jitter]));
    run('implement', done([leftAsPreExisting(jitter)]));
    run('acceptance', approved());
    run('audit', blocked([drawn]));
    run('implement', done());
    run('acceptance', approved());
    run('audit', blocked([drawn]));
    accept({
      kind: 'answer',
      batchId: '12-1',
      by: 'ann',
      via: 'terminal',
      answers: [],
      findings: { fix: [], ignore: 'all' },
    });
    ended('merged');
    const items = await filedItems();
    assert.equal(items.length, 1, items.join('\n'));
    assert.match(items[0] ?? '', /The retry has no jitter/);
  });

  it('opens no Brewery issue for a security finding a person ignored (#2241)', async () => {
    const leak = { ...jitter, lens: 'diff/security' };
    const exposed = { ...unlogged, lens: 'diff/security' };
    pastTheStop([leak, exposed], [again(leak)], 'ignore');
    const inBrewery = breweryInMemory();
    const driver = await drive(preExistingIssueEffects({ host: inBrewery.host, brewery, recipes }));
    await driver.tick();
    await driver.tick();
    assert.equal(inBrewery.titles.length, 1, inBrewery.titles.join('\n'));
    assert.match(inBrewery.titles[0] ?? '', /src\/other\.ts:4/);
  });

  /** What both filing paths open, over two passes. */
  const filedByBoth = async () => {
    const onTarget = mutantsHost();
    const inBrewery = breweryInMemory();
    const driver = await drive(
      combineEffects(
        preExistingIssueEffects({ host: inBrewery.host, brewery, recipes }),
        leftoversOn(onTarget.host),
      ),
    );
    await driver.tick();
    await driver.tick();
    assert.equal(onTarget.api.issues[target]?.length, 1);
    assert.equal(onTarget.issues().length, 1);
    return { items: itemsOf(onTarget.issues()[0]?.body ?? ''), inBrewery: inBrewery.titles };
  };

  it('files an unmet item an approval also marks as there before the change once, on the target', async () => {
    approvedOnce([{ ...absent, introduced: false }]);
    ended('merged');
    const { items, inBrewery } = await filedByBoth();
    assert.equal(items.length, 1);
    assert.match(items[0] ?? '', /add a --yaml flag/);
    assert.deepStrictEqual(inBrewery, []);
  });

  it('files an unmet item a fix round leaves as pre-existing once, on the target', async () => {
    ordered('lined');
    run('implement', done());
    run('acceptance', blocked([absent]));
    run('implement', done([leftAsPreExisting(absent)]));
    run('acceptance', approved([absent]));
    ended('merged');
    const { items, inBrewery } = await filedByBoth();
    assert.equal(items.length, 1);
    assert.match(items[0] ?? '', /add a --yaml flag/);
    assert.deepStrictEqual(inBrewery, []);
  });

  it('files an item left as pre-existing that the next review does not repeat, on the target', async () => {
    ordered('lined');
    run('implement', done());
    run('acceptance', blocked([absent]));
    run('implement', done([leftAsPreExisting(absent)]));
    run('acceptance', approved());
    ended('merged');
    const { items, inBrewery } = await filedByBoth();
    assert.equal(items.length, 1);
    assert.match(items[0] ?? '', /add a --yaml flag/);
    assert.deepStrictEqual(inBrewery, []);
  });

  it('lists two unmet items at the same place one each', async () => {
    const whole = { severity: 'major', introduced: true, confidence: 0.9, unmet: 'missing' };
    approvedOnce([
      { ...whole, why: 'No decision record' } as TastingFinding,
      { ...whole, why: 'No design page' } as TastingFinding,
    ]);
    ended('merged');
    const [first = '', second = '', ...more] = await filedItems();
    assert.deepStrictEqual(more, []);
    assert.match(first, /No decision record/);
    assert.match(second, /No design page/);
  });

  it('lists both when one attempt leaves an item unmet and reports a capability', async () => {
    ordered('lined');
    run('implement', done());
    run('acceptance', approved([inPart]), { missing: [capability] });
    ended('merged');
    const items = await filedItems();
    assert.equal(items.length, 2);
    assert.match(items.join('\n'), /share the ordering code/);
    assert.match(items.join('\n'), /A repository of its own/);
  });

  it('names a pull request whose URL differs in case from the repository of the work', async () => {
    ordered('cased');
    run('implement', done());
    run('acceptance', approved([inPart]));
    ended('merged', '12-1', cased);
    assert.match(await filedBody(), /acme\/web#31\b/i);
  });

  it('names in each item the step that judged it unmet or reported it', async () => {
    ordered('lined');
    run('implement', done(), { missing: [capability] });
    run('acceptance', approved([inPart]));
    ended('merged');
    const items = await filedItems();
    assert.equal(items.length, 2);
    assert.match(items.find((item) => item.includes('ordering code')) ?? '', /acceptance/);
    assert.match(items.find((item) => item.includes('of its own')) ?? '', /implement/);
  });

  it("lists two Taster steps' unmet items at the same attempt and position", async () => {
    ordered('pair');
    run('implement', done());
    run('acceptance', approved([{ ...inPart, lens: 'diff/acceptance' }]));
    run('audit', approved([{ ...absent, lens: 'diff/scope' }]));
    ended('merged');
    const items = await filedItems();
    assert.equal(items.length, 2);
    assert.match(items.join('\n'), /share the ordering code/);
    assert.match(items.join('\n'), /add a --yaml flag/);
  });

  it('lists at most ten of the unmet items of one step', async () => {
    approvedOnce(Array.from({ length: 12 }, (_, at) => ({ ...inPart, line: at + 1 })));
    ended('merged');
    assert.equal((await filedItems()).length, 10);
  });

  it('lists ten unmet items of one step in the order the review raised them', async () => {
    const lines = Array.from({ length: 10 }, (_, at) => at + 1);
    approvedOnce(lines.map((line) => ({ ...inPart, line })));
    ended('merged');
    const items = await filedItems();
    assert.deepStrictEqual(
      items.map((item) => Number(/src\/status\.ts:(\d+)/.exec(item)?.[1])),
      lines,
    );
  });

  it('does not file an item a middle round raised and a later round closed', async () => {
    ordered('lined');
    run('implement', done());
    run('acceptance', blocked([absent]));
    run('implement', done([leftAsPreExisting(absent)]));
    run('acceptance', blocked([absent]));
    run('implement', done([fixed(absent)]));
    run('acceptance', approved([inPart]));
    ended('merged');
    const items = await filedItems();
    assert.equal(items.length, 1);
    assert.match(items[0] ?? '', /share the ordering code/);
  });

  it('matches a long placeless reason with line breaks between a blocked round and an approval', async () => {
    const { file: _, line: _line, ...rest } = absent;
    // Longer than the part two rounds are matched by, with breaks that each flatten to one space.
    const why = `The item "a design page"\n\nis not built ${'and so on\n\n'.repeat(40)}`;
    const carried: TastingFinding = { ...rest, why };
    ordered('lined');
    run('implement', done());
    run('acceptance', blocked([carried]));
    run('implement', done([leftAsPreExisting(carried)]));
    run('acceptance', approved([carried]));
    ended('merged');
    const items = await filedItems();
    assert.equal(items.length, 1);
    assert.match(items[0] ?? '', /a design page/);
  });

  it("names the pull request for work in a repository named in another case than the target's", async () => {
    ordered('lined');
    run('implement', done(), { repo: 'Acme/Web' });
    run('acceptance', approved([inPart]));
    ended('merged');
    const body = await filedBody();
    assert.equal(itemsOf(body).length, 1);
    assert.match(body, /acme\/web#31\b/i);
  });

  it("names the pull request when the item's attempt names its repository with capitals", async () => {
    ordered('lined');
    run('implement', done());
    run('acceptance', approved([inPart]), { repo: 'Acme/Web' });
    ended('merged');
    const body = await filedBody();
    assert.equal(itemsOf(body).length, 1);
    assert.match(body, /acme\/web#31\b/i);
  });

  it('lists a capability several attempts and steps report once, and another', async () => {
    const other = { ...capability, capability: 'A group of Tasters with a findings route' };
    ordered('lined');
    run('implement', done(), { missing: [capability, other] });
    run('acceptance', blocked([absent]), { missing: [capability] });
    run('implement', done([fixed(absent)]), { missing: [capability] });
    run('acceptance', approved());
    ended('merged');
    const items = await filedItems();
    assert.equal(items.length, 2);
    assert.match(items.join('\n'), /A repository of its own/);
    assert.match(items.join('\n'), /A group of Tasters with a findings route/);
  });

  it('two attempts of one step that report different capabilities list two items', async () => {
    const other = { ...capability, capability: 'A group of Tasters with a findings route' };
    ordered('lined');
    run('implement', done(), { missing: [capability] });
    run('acceptance', blocked([absent]));
    run('implement', done([fixed(absent)]), { missing: [other] });
    run('acceptance', approved());
    ended('merged');
    const items = await filedItems();
    assert.equal(items.length, 2);
    assert.match(items.join('\n'), /A repository of its own/);
    assert.match(items.join('\n'), /A group of Tasters with a findings route/);
  });

  it('lists a capability reported by an attempt that failed and was retried', async () => {
    ordered('lined');
    run(
      'implement',
      { kind: 'failed', retryable: true, reason: 'tests fail' },
      { missing: [capability] },
    );
    run('implement', done());
    run('acceptance', approved());
    ended('merged');
    const items = await filedItems();
    assert.equal(items.length, 1);
    assert.match(items[0] ?? '', /A repository of its own/);
  });

  it('lists nothing of a batch whose pull request closed without merging, beside a merged one', async () => {
    approvedOnce([absent]);
    approvedOnce([inPart], '13-1', 13);
    ended('closed');
    ended('merged', '13-1');
    const items = await filedItems();
    assert.equal(items.length, 1);
    assert.match(items[0] ?? '', /share the ordering code/);
  });

  it('waits for every pull request of the batch before it files', async () => {
    ordered('both');
    run('implement', done());
    run('acceptance', approved([absent]));
    ended('merged');
    const github = mutantsHost();
    const driver = await open(github.host);
    await driver.tick();
    assert.equal(github.issues().length, 0, 'one pull request is still open');
    ended('merged', '12-1', lib);
    await driver.tick();
    assert.equal(github.api.issues[target]?.length, 1);
    assert.equal(github.issues().length, 1);
  });

  it('lists nothing of a batch on tap with no pull request, beside a merged one', async () => {
    ordered('none', '13-1', 13);
    run('implement', done(), { batchId: '13-1' });
    run('acceptance', approved([absent]), { batchId: '13-1' });
    approvedOnce([inPart]);
    ended('merged');
    const items = await filedItems();
    assert.equal(items.length, 1);
    assert.match(items[0] ?? '', /share the ordering code/);
  });

  it('files nothing for a batch whose status comment showed its end before this record', async () => {
    approvedOnce([absent]);
    ended('merged');
    const { comments, latest } = commentsInMemory();
    const status = await drive(statusOf(comments));
    await status.tick();
    assert.equal(shown(), true, 'the end is shown');
    assert.match(latest(), /batch `12-1`/);
    // Its lease is let go, so the next driver reads the batch.
    for (const driver of drivers.splice(0)) driver.close();
    const github = mutantsHost();
    const driver = await open(github.host);
    await driver.tick();
    assert.equal(github.issues().length, 0);
    assert.deepStrictEqual(notices, []);
  });

  it('finds a new issue whose answer was lost and opens it no second time', async () => {
    approvedOnce([absent]);
    ended('merged');
    const github = mutantsHost({ lost: { issue: true } });
    const driver = await open(github.host);
    await driver.tick();
    await driver.tick();
    await driver.tick();
    assert.equal(github.issues().length, 1);
    assert.equal(itemsOf(github.issues()[0]?.body ?? '').length, 1);
    assert.equal(notices.length, 1, 'only the lost answer failed');
  });

  it("leaves a secret out of the items and shows a model's mentions and markup as text", async () => {
    const key = ['ghp', 'a1B2'.repeat(9)].join('_');
    ordered('lined');
    run('implement', done([], `Ping @carol: the key ${key} is set`), {
      missing: [
        { capability: 'Ping @bob about <b>that</b>', file: 'src/a.ts', line: 1 },
        { capability: `A store for ${key}`, file: `src/${key}.ts`, line: 2 },
      ],
    });
    run(
      'acceptance',
      approved([
        { ...absent, why: 'Ping @alice about <b>this</b>' },
        { ...inPart, why: `The key ${key} is unused` },
      ]),
    );
    ended('merged');
    const issues = await opened();
    const text = issues.map(({ title, body }) => `${title}\n${body}`).join('\n');
    assert.equal(itemsOf(issues[0]?.body ?? '').length, 4, text);
    assert.doesNotMatch(text, /ghp_/);
    assert.match(text, /looks like a secret/);
    assert.doesNotMatch(text, /@(alice|bob|carol)|<b>/);
    assert.match(text, /Ping &#64;alice about &lt;b&gt;this/);
    assert.match(text, /Ping &#64;bob about &lt;b&gt;that/);
  });

  it('keeps a reason of several lines inside its item', async () => {
    approvedOnce([{ ...absent, why: `First line\n${'one-two '.repeat(60)}` }]);
    ended('merged');
    const body = await filedBody();
    assert.equal(itemsOf(body).length, 1);
    assert.match(itemsOf(body)[0] ?? '', /First line[\s\S]*one-two/);
    assert.doesNotMatch(body, /^one-two/m);
  });

  it('lists under Filed one line for the leftovers issue beside the line of a Brewery issue', async () => {
    const old: TastingFinding = {
      file: 'src/old.ts',
      line: 9,
      severity: 'minor',
      lens: 'diff/security',
      why: 'The retry loop sleeps without a jitter',
      introduced: false,
      confidence: 0.5,
    };
    ordered('lined');
    run('implement', done(), { missing: [capability] });
    run('acceptance', approved([old, inPart]));
    ended('merged');
    const github = mutantsHost();
    const { comments, latest } = commentsInMemory();
    const driver = await drive(
      combineEffects(
        preExistingIssueEffects({ host: breweryInMemory().host, brewery, recipes }),
        leftoversOn(github.host),
        statusOf(comments),
      ),
    );
    await driver.tick();
    await driver.tick();
    const [issue] = github.issues();
    assert.ok(issue);
    assert.equal(latest().match(/\*\*Filed\*\*/g)?.length, 1);
    const filed = filedOf(latest());
    assert.equal(filed.length, 2, latest());
    assert.match(filed.join('\n'), /^- #70\b.*Brewery/m);
    assert.match(
      filed.join('\n'),
      new RegExp(`^- .*acme/web#${issue.number}\\b.*\\b2 items\\b`, 'm'),
    );
    assert.equal(shown(), true);
  });

  it("says nothing of an item's words on the Filed line of the status comment", async () => {
    const key = ['ghp', 'a1B2'.repeat(9)].join('_');
    approvedOnce([{ ...absent, why: `The item "**a** flag" of @alice needs ${key}` }]);
    ended('merged');
    const github = mutantsHost();
    const { comments, latest } = commentsInMemory();
    const driver = await open(github.host, comments);
    await driver.tick();
    await driver.tick();
    const [issue] = github.issues();
    assert.ok(issue);
    const filed = filedOf(latest());
    assert.equal(filed.length, 1, latest());
    assert.match(filed[0] ?? '', new RegExp(`acme/web#${issue.number}\\b.*\\b1 item\\b`));
    assert.doesNotMatch(filed[0] ?? '', /flag|alice|ghp|secret/);
  });

  it('keeps the status comment open until the issue it links holds the section', async () => {
    approvedOnce([absent]);
    ended('merged');
    const github = mutantsHost();
    let down = true;
    const failing: MutantsCapHost = {
      ...github.host,
      openIssue: async (...args) => {
        if (down) throw new Error('GitHub is down');
        return github.host.openIssue(...args);
      },
    };
    const { comments, latest } = commentsInMemory();
    const driver = await open(failing, comments);
    await driver.tick();
    assert.equal(github.issues().length, 0);
    assert.notEqual(shown(), true, 'the end is not shown without the link');
    down = false;
    await driver.tick();
    const [issue] = github.issues();
    assert.ok(issue);
    assert.match(filedOf(latest()).join('\n'), new RegExp(`acme/web#${issue.number}\\b`));
    assert.equal(shown(), true);
  });

  const m1 = { number: 2, title: 'M1' };
  /** Issue 12 of the target, which a claimed order came from. */
  const targetIssue = (more: Partial<FakeApiIssue> = {}): FakeApiIssue => ({
    number: 12,
    labels: [],
    author: 'bob',
    title: 'An order',
    body: 'The order.',
    ...more,
  });
  /** A batch that claimed issue 12 of `repo`, routed. */
  const claimed = (repo = target): void => {
    accept({ kind: 'order', batchId: '12-1', order: { issue: 12, repo } });
    accept({
      kind: 'route',
      batchId: '12-1',
      recipe: 'lined',
      reason: 'label',
      source: 'label',
    });
  };
  /** The claimed batch on tap with an item built in part, and merged. */
  const claimedAndMerged = (repo = target): void => {
    claimed(repo);
    run('implement', done());
    run('acceptance', approved([inPart]));
    ended('merged');
  };
  /**
   * One pass over the Brewery's marks on a fake GitHub API whose target holds `issues`, and the
   * leftovers issues then open in a repository.
   */
  const filedOnGitHub = async (issues: FakeApiIssue[]) => {
    const github = mutantsHost({ issues });
    const driver = await open(github.host);
    await driver.tick();
    const leftovers = (repo = target): FakeApiIssue[] =>
      (github.api.issues[repo] ?? []).filter(({ body }) => body?.includes(LEFTOVERS_ISSUE));
    return { ...github, leftovers };
  };
  const milestonesOf = (issues: readonly FakeApiIssue[]) =>
    issues.map(({ milestone }) => milestone);

  it('opens a new leftovers issue with the milestone of the issue its order came from', async () => {
    claimedAndMerged();
    const { leftovers } = await filedOnGitHub([targetIssue({ milestone: m1 })]);
    assert.deepStrictEqual(milestonesOf(leftovers()), [m1]);
    assert.deepStrictEqual(notices, []);
  });

  it("opens an issue without a milestone when the order's issue has none", async () => {
    claimedAndMerged();
    const other = targetIssue({ number: 3, milestone: m1 });
    const { api, leftovers } = await filedOnGitHub([targetIssue(), other]);
    assert.ok(api.requests.includes(`GET /repos/${target}/issues/12`), api.requests.join('\n'));
    assert.deepStrictEqual(milestonesOf(leftovers()), [undefined]);
  });

  it("takes the milestone of the order's issue when the order names its repository in another case", async () => {
    claimedAndMerged('Acme/Web');
    const { leftovers } = await filedOnGitHub([targetIssue({ milestone: m1 })]);
    assert.deepStrictEqual(milestonesOf(leftovers()), [m1]);
  });

  it("gives a sub-order's leftovers issue the milestone of the target issue its order was split from", async () => {
    accept({ kind: 'order', batchId: 'web-12', order: { issue: 12, repo: target } });
    accept({
      kind: 'record',
      event: eventBuilders['effect.applied']({
        key: effectKey.encode({ batchId: 'web-12', effect: orderEffects.open }),
        result: 70,
      }),
    });
    accept(decomposedCommand('web-12', [71], target));
    approvedOnce([inPart], '71-1', 71);
    ended('merged', '71-1');
    const { leftovers } = await filedOnGitHub([targetIssue({ milestone: m1 })]);
    assert.deepStrictEqual(milestonesOf(leftovers()), [m1]);
  });

  it("gives a leftovers issue of another repository no milestone of the order's issue", async () => {
    claimed();
    run('implement', done());
    run('acceptance', approved(), { repo: 'acme/lib', missing: [capability] });
    ended('merged');
    const { leftovers } = await filedOnGitHub([targetIssue({ milestone: m1 })]);
    assert.deepStrictEqual(milestonesOf(leftovers('acme/lib')), [undefined]);
  });

  it("takes no milestone from the target's issue for a batch of a Brewery issue", async () => {
    approvedOnce([inPart]);
    ended('merged');
    const { leftovers } = await filedOnGitHub([targetIssue({ milestone: m1 })]);
    assert.deepStrictEqual(milestonesOf(leftovers()), [undefined]);
  });

  it("opens no leftovers issue while the order's issue cannot be read", async () => {
    claimedAndMerged();
    const github = mutantsHost();
    const driver = await open({
      ...github.host,
      milestone: async () => {
        throw new Error('GitHub answered 502');
      },
    });
    await driver.tick();
    assert.deepStrictEqual(github.issues(), []);
    assert.deepStrictEqual(
      notices.map(({ kind }) => kind),
      ['effect_failed'],
    );
  });

  it("reads the milestone of the order's issue under the signal of the section's effect", async () => {
    claimedAndMerged();
    const asked: Parameters<MutantsCapHost['milestone']>[] = [];
    const effects = leftoversOn({
      ...mutantsHost().host,
      milestone: async (...args) => {
        asked.push(args);
        return undefined;
      },
    });
    const [key] = effects.due(log.state(), '12-1');
    assert.ok(key !== undefined, 'no section is due');
    const { signal } = new AbortController();
    await effects.target.apply(effectKey.encode(key), signal);
    assert.deepStrictEqual(
      asked.map(([repo, issue]) => [repo, issue]),
      [[target, 12]],
    );
    assert.equal(asked[0]?.[2], signal);
  });
});

describe('the milestone of an issue opened on a target in the design pages (#2133)', () => {
  const page = (name: string): string =>
    readFileSync(new URL(`../../docs/design/recipes/${name}`, import.meta.url), 'utf8');

  it("says a follow-on takes the milestone of its order's target issue, and when it takes none", () => {
    const rule = page('follow-on-issues.md')
      .split('\n')
      .find((line) => line.startsWith('It takes the milestone of '));
    assert.match(
      rule ?? '',
      /^It takes the milestone of the target issue the batch's order came from,/,
    );
    assert.match(rule ?? '', /, a sub-order's from the issue its order was split from,/);
    assert.match(
      rule ?? '',
      /, and none when that issue has none, was deleted or is in another repository, or the order came from no target issue\b/,
    );
  });

  it('links from the tasting page to the leftovers issue on the page of all leftovers', () => {
    assert.match(page('tasting.md'), /leftovers issue\]\(follow-on-issues\.md\b/);
  });
});

describe('the leftovers issue in the design pages and the glossary', () => {
  const doc = (path: string): string =>
    readFileSync(new URL(`../../docs/${path}`, import.meta.url), 'utf8');

  it('names its label on the page of all leftovers', () => {
    assert.match(doc('design/recipes/follow-on-issues.md'), /`foedrum:leftovers`/);
  });

  it('is among what the GitHub page says Foedrum writes', () => {
    assert.match(doc('design/humans/github.md'), /leftovers issue/i);
  });

  it('has a row of its own in the glossary', () => {
    assert.match(doc('glossary.md'), /^\| (\*\*)?Leftovers issue(\*\*)? \|/im);
  });
});

describe('the acceptance lens (#840)', () => {
  it('asks for `unmet` on each finding of an item built in part or missing', () => {
    const lens = readFileSync(
      new URL('../../defaults/lenses/diff/acceptance.md', import.meta.url),
      'utf8',
    );
    assert.match(lens, /`"?unmet"?`/);
    assert.match(lens, /"part"/);
    assert.match(lens, /"missing"/);
  });
});
