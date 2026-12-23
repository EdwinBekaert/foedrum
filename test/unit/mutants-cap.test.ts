// The mutants issue and the pull request's note for the survivors a blocking Brett step left when
// its send-backs ran out (#2068), filed once the batch's pull requests merged, into one open issue
// per repository (#2132), on the effects themselves: the command log is the real one on a store in
// memory, the code host is the Brewery's marks on a fake GitHub API, and no process starts.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { effectMarker } from '../../src/engine/claim-effects.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import {
  type Driver,
  type DriverEffects,
  type DriverNotice,
  openDriver,
} from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { orderEffects } from '../../src/engine/issue-claims.ts';
import { type MutantsCapHost, mutantsCapEffects } from '../../src/engine/mutants-cap.ts';
import { pullRequestKey } from '../../src/engine/pull-request.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { MutantRecord } from '../../src/schemas/events.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { decomposedCommand } from '../helpers/decomposed.ts';
import { eventBuilders } from '../helpers/events.ts';
import type { FakeApiIssue } from '../helpers/fake-github-api.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { done } from '../helpers/follow-on-endings.ts';
import { asksForChange, lived } from '../helpers/mutants-cap-endings.ts';
import { LEFTOVERS_ISSUE, mutantsHost } from '../helpers/mutants-host.ts';
import { mutantRecord } from '../helpers/readings.ts';

const target = 'acme/web';
const web = 'https://github.com/acme/web/pull/31';
const lib = 'https://github.com/acme/lib/pull/5';
const now = new Date('2026-12-20T09:00:00.000Z');
/** When a batch is ordered: before every later command and every pass, which are at `now`. */
const orderedAt = new Date('2026-12-20T07:00:00.000Z');
/** The changed lines of a Brewery that sets none: an open mutants issue holds 30 survivors. */
const subOrderLines = 1500;
/** Brett's survivors go back to `implement` once, then `taste` follows. */
const capped = {
  steps: ['implement', 'brett', 'taste'],
  blockingBrett: ['brett'],
  routes: { brett: { findings: 'implement' } },
  maxRounds: 1,
  pullRequests: [web],
};
const recipes = fakeRecipes({
  capped: fakeRecipe(capped),
  // The same, with a pull request in each of two repositories.
  both: fakeRecipe({ ...capped, pullRequests: [web, lib] }),
  // The same, and `taste` sends its findings back to `implement` once as well.
  tasted: fakeRecipe({
    ...capped,
    routes: { brett: { findings: 'implement' }, taste: { findings: 'implement' } },
  }),
  // And a second Taster, `final`, which sends its findings back to `implement` once too.
  twice: fakeRecipe({
    ...capped,
    steps: ['implement', 'brett', 'taste', 'final'],
    routes: {
      brett: { findings: 'implement' },
      taste: { findings: 'implement' },
      final: { findings: 'implement' },
    },
  }),
});
type RecipeName = 'capped' | 'both' | 'tasted' | 'twice';

const clamp = mutantRecord({
  file: 'src/clamp.ts',
  line: 7,
  original: 'if (n > 10) return 10;',
  replacement: 'if (n >= 10) return 10;',
  description: 'clamp at ten',
});
const swapped = mutantRecord({
  file: 'src/add.ts',
  line: 2,
  original: 'return a + b;',
  replacement: 'return b + a;',
  description: 'swap the sum',
});
const lowered = mutantRecord({
  file: 'src/top.ts',
  line: 3,
  original: 'return top;',
  replacement: 'return top - 1;',
  description: 'one below the top',
});

/** The line that lists `clamp`, and the one that lists `swapped`. */
const clampLine =
  /^src\/clamp\.ts:7: - if \(n > 10\) return 10; \/ \+ if \(n >= 10\) return 10;: clamp at ten$/m;
const swapLine = /^src\/add\.ts:2: - return a \+ b; \/ \+ return b \+ a;: swap the sum$/m;

/** `count` mutants of `file`, each its own edit: `bug 1` and on. */
const numbered = (count: number, file = 'src/many.ts'): MutantRecord[] =>
  Array.from({ length: count }, (_, at) =>
    mutantRecord({
      file,
      line: at + 1,
      original: `const v${at + 1} = 1;`,
      replacement: `const v${at + 1} = 2;`,
      description: `bug ${at + 1}`,
    }),
  );

const killed = (mutant: MutantRecord): MutantRecord => ({
  ...mutant,
  verdict: { kind: 'killed', by: 'clamps at ten' },
});

/** The open leftovers issue of the target, as an earlier batch and a person left it. */
const written = [
  'Mutants that no test catches yet.',
  '',
  LEFTOVERS_ISSUE,
  '',
  'Edited by hand: start with the clamp.',
].join('\r\n');
const mutantsIssue = (more: Partial<FakeApiIssue> = {}): FakeApiIssue => ({
  number: 7,
  labels: ['foedrum:leftovers'],
  author: 'ann',
  title: 'Mutants to kill',
  body: written,
  ...more,
});

describe('mutantsCapEffects (#2068, #2132)', () => {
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

  const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = log.issue(
      command,
      'kind' in command && command.kind === 'order' ? orderedAt : now,
    );
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  /** The scheduled attempt of `stepId`, started in a worktree of `repo` (or none) and ended. */
  const run = (
    stepId: string,
    ending: Ending,
    {
      mutants,
      worktree = true,
      batchId = '12-1',
      repo = target,
    }: {
      mutants?: readonly MutantRecord[];
      worktree?: boolean;
      batchId?: string;
      repo?: string;
    } = {},
  ): void => {
    const attempts = log.state().batches.get(batchId)?.steps.get(stepId)?.attempts;
    const attempt = Math.max(...(attempts?.keys() ?? []));
    assert.equal(attempts?.get(attempt)?.phase, 'scheduled', `${stepId} is scheduled`);
    const ref = { batchId, stepId, attempt };
    const where = {
      repo,
      path: `/w/${stepId}`,
      branch: stepId,
      commit: 'c'.repeat(40),
    };
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({
        at: '2026-12-20T08:00:00.000Z',
        ...ref,
        ...(worktree ? { worktree: where } : {}),
      }),
    });
    accept({ kind: 'finish', ...ref, ending, ...(mutants === undefined ? {} : { mutants }) });
  };
  const ordered = (recipe: RecipeName = 'capped', batchId = '12-1', issue = 12): void => {
    accept({ kind: 'order', batchId, order: { issue } });
    accept({ kind: 'route', batchId, recipe, reason: 'label', source: 'label' });
  };
  /** Brett's survivors went back to `implement` once, and its second round has `last` left. */
  const atCap = (
    last: readonly MutantRecord[],
    ending: Ending = lived(last),
    {
      recipe = 'capped',
      batchId = '12-1',
      issue = 12,
    }: { recipe?: RecipeName; batchId?: string; issue?: number } = {},
  ): void => {
    ordered(recipe, batchId, issue);
    run('implement', done(), { batchId });
    run('brett', lived([clamp]), { mutants: [clamp], batchId });
    run('implement', done(), { batchId });
    run('brett', ending, { mutants: last, batchId });
  };
  const effectsOf = (host: MutantsCapHost, lines = subOrderLines): DriverEffects =>
    mutantsCapEffects({ host, recipes, subOrderLines: lines });
  const drive = async (host: MutantsCapHost): Promise<Driver> => {
    const driver = await openDriver({
      store,
      runner: { start: () => assert.fail('no attempt starts'), progress: () => undefined },
      recipes,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      effects: effectsOf(host),
      report: (notice) => notices.push(notice),
    });
    drivers.push(driver);
    return driver;
  };
  /**
   * One effects pass over the state as it stands, as the driver makes it: each effect `due` gives
   * that the ledger does not hold yet is found by its key, or else applied, and recorded. A tick of
   * a driver would also start the attempts the batch has scheduled, which a test in the middle of a
   * send-back runs itself.
   */
  const pass = async (effects: DriverEffects, batchId = '12-1'): Promise<void> => {
    for (const key of effects.due(log.state(), batchId)) {
      const encoded = effectKey.encode(key);
      if (log.state().effects.has(encoded)) continue;
      const found = await effects.target.find(encoded);
      const result = found === undefined ? await effects.target.apply(encoded) : found.result;
      accept({ kind: 'record', event: eventBuilders['effect.applied']({ key: encoded, result }) });
    }
  };
  /** The effects the driver gave up on; the batch's next attempt is no brewer to run here. */
  const failedEffects = () => notices.filter(({ kind }) => kind === 'effect_failed');
  const applied = (key: string, result: unknown): void =>
    accept({ kind: 'record', event: eventBuilders['effect.applied']({ key, result }) });
  const opened = (url: string, batchId = '12-1'): void =>
    applied(effectKey.encode(pullRequestKey(batchId)), url);
  const ended = (state: 'merged' | 'closed', batchId = '12-1', pullRequest = web): void =>
    accept({
      kind: 'record',
      event: eventBuilders['pull_request.ended']({ batchId, pullRequest, state }),
    });
  /** The batch passes its `reviews`, its pull request opens and merges. */
  const ship = (batchId = '12-1', reviews: readonly string[] = ['taste']): void => {
    for (const stepId of reviews) run(stepId, done(), { batchId });
    opened(web, batchId);
    ended('merged', batchId);
  };
  /** Batch `batchId` leaves `survivors` at the cap, merges, and its effects are applied. */
  const shipped = async (
    effects: DriverEffects,
    batchId: string,
    issue: number,
    survivors: readonly MutantRecord[],
  ): Promise<void> => {
    atCap(survivors, lived(survivors), { batchId, issue });
    ship(batchId);
    await pass(effects, batchId);
  };
  const bodyOf = (issue: FakeApiIssue | undefined): string => issue?.body ?? '';

  it('opens a new mutants issue, not labelled to brew, when none is open', async () => {
    atCap([swapped, clamp]);
    ship();
    const unrelated = mutantsIssue({ number: 3, body: 'Something else to do.' });
    const { host, api, issues } = mutantsHost({ issues: [unrelated] });
    const effects = effectsOf(host);
    const keys = effects.due(log.state(), '12-1').map((key) => effectKey.encode(key));
    await pass(effects);
    assert.deepStrictEqual(
      api.requests.filter((request) => request.startsWith('POST ')),
      [`POST /repos/${target}/labels`, `POST /repos/${target}/issues`],
    );
    assert.deepStrictEqual([...(api.labels.get(target) ?? [])], ['foedrum:leftovers']);
    assert.equal(issues().length, 2);
    assert.equal(issues()[0]?.body, 'Something else to do.');
    const issue = issues()[1];
    assert.deepStrictEqual(issue?.labels, ['foedrum:leftovers']);
    const body = bodyOf(issue);
    assert.ok(body.includes(LEFTOVERS_ISSUE), body);
    assert.ok(
      keys.some((key) => body.includes(effectMarker(key))),
      body,
    );
    assert.match(body, /^## Today$[\s\S]*^## What to build$/m);
    assert.match(body, /12-1/);
    assert.match(body, /`brett`/);
    // Each survivor on a line of a fence: its place, the edit as a diff, and the bug it plants.
    assert.match(
      body,
      /^```text\nsrc\/add\.ts:2: - return a \+ b; \/ \+ return b \+ a;: swap the sum\nsrc\/clamp\.ts:7: - if \(n > 10\) return 10; \/ \+ if \(n >= 10\) return 10;: clamp at ten\n```$/m,
    );
  });

  it("adds a merged batch's survivors to the open mutants issue and keeps the text already there", async () => {
    atCap([swapped, clamp]);
    ship();
    const { host, issues } = mutantsHost({ issues: [mutantsIssue()] });
    const effects = effectsOf(host);
    const keys = effects.due(log.state(), '12-1').map((key) => effectKey.encode(key));
    await pass(effects);
    assert.equal(issues().length, 1);
    const [issue] = issues();
    const body = bodyOf(issue);
    assert.ok(body.startsWith(written), body);
    const section = body.slice(written.length);
    assert.match(section, /12-1/);
    assert.match(section, /`brett`/);
    assert.match(section, swapLine);
    assert.match(section, clampLine);
    assert.ok(
      keys.some((key) => section.includes(effectMarker(key))),
      section,
    );
    assert.equal(issue?.title, 'Mutants to kill');
    assert.deepStrictEqual(issue?.labels, ['foedrum:leftovers']);
  });

  it('adds the survivors to an open mutants issue last changed before the batch was ordered', async () => {
    atCap([clamp]);
    ship();
    const old = mutantsIssue({ created: '2026-09-01T00:00:00.000Z' });
    const { host, issues } = mutantsHost({ issues: [old] });
    await pass(effectsOf(host));
    assert.equal(issues().length, 1);
    assert.match(bodyOf(issues()[0]), clampLine);
  });

  /** A merged batch files `clamp` beside `existing`, which is not the one to add it to. */
  const filedBeside = async (existing: FakeApiIssue): Promise<void> => {
    atCap([clamp]);
    ship();
    const { host, issues } = mutantsHost({ issues: [existing] });
    await pass(effectsOf(host));
    assert.equal(issues().length, 2);
    assert.equal(issues()[0]?.body, written, 'the issue there before is as it was');
    const made = issues()[1];
    assert.deepStrictEqual(made?.labels, ['foedrum:leftovers']);
    assert.ok(bodyOf(made).includes(LEFTOVERS_ISSUE), bodyOf(made));
    assert.match(bodyOf(made), clampLine);
  };

  it('opens a new mutants issue when the open one is labelled to brew', async () => {
    await filedBeside(mutantsIssue({ labels: ['foedrum:leftovers', 'foedrum:brew'] }));
  });

  it('opens a new mutants issue when the only one there is closed', async () => {
    await filedBeside(mutantsIssue({ state: 'closed' }));
  });

  it('leaves an issue another login opened with the marker alone, and opens its own', async () => {
    await filedBeside(mutantsIssue({ author: 'mallory' }));
  });

  it("adds a batch's survivors while the open issue then lists no more than one batch's size", async () => {
    const { host, issues } = mutantsHost();
    // 150 changed lines: three survivors.
    const effects = effectsOf(host, 150);
    await shipped(effects, '12-1', 12, numbered(2, 'src/first.ts'));
    await shipped(effects, '13-1', 13, numbered(1, 'src/second.ts'));
    assert.equal(issues().length, 1);
    assert.match(bodyOf(issues()[0]), /^src\/first\.ts:2: /m);
    assert.match(bodyOf(issues()[0]), /^src\/second\.ts:1: /m);
  });

  it("opens a new mutants issue when the open one would pass one batch's size", async () => {
    const { host, issues } = mutantsHost();
    const effects = effectsOf(host, 150);
    await shipped(effects, '12-1', 12, numbered(2, 'src/first.ts'));
    await shipped(effects, '13-1', 13, numbered(2, 'src/second.ts'));
    assert.equal(issues().length, 2);
    assert.doesNotMatch(bodyOf(issues()[0]), /src\/second\.ts/);
    assert.match(bodyOf(issues()[1]), /^src\/second\.ts:2: /m);
    assert.deepStrictEqual(issues()[1]?.labels, ['foedrum:leftovers']);
    assert.ok(bodyOf(issues()[1]).includes(LEFTOVERS_ISSUE));
  });

  it("counts the survivors on line 10 and later toward one batch's size", async () => {
    const { host, issues } = mutantsHost();
    // 150 changed lines: three survivors, which lines 10, 11 and 12 fill.
    const effects = effectsOf(host, 150);
    const later = numbered(3, 'src/first.ts').map((each) => ({ ...each, line: each.line + 9 }));
    await shipped(effects, '12-1', 12, later);
    await shipped(effects, '13-1', 13, numbered(1, 'src/second.ts'));
    assert.equal(issues().length, 2);
    assert.match(bodyOf(issues()[0]), /^src\/first\.ts:12: /m);
    assert.match(bodyOf(issues()[1]), /^src\/second\.ts:1: /m);
  });

  it('counts a survivor line once, though its description names another place', async () => {
    const { host, issues } = mutantsHost({ issues: [mutantsIssue()] });
    const naming = mutantRecord({
      file: 'src/second.ts',
      line: 1,
      description: 'reads as src/other.ts:12: does',
    });
    // 150 changed lines: three survivors.
    await shipped(effectsOf(host, 150), '12-1', 12, [...numbered(2, 'src/first.ts'), naming]);
    assert.equal(issues().length, 1);
    assert.match(bodyOf(issues()[0]), /^src\/second\.ts:1: .*src\/other\.ts:12: does$/m);
  });

  it('adds to the newer mutants issue once the older one is full', async () => {
    const { host, issues } = mutantsHost();
    const effects = effectsOf(host, 150);
    await shipped(effects, '12-1', 12, numbered(3, 'src/first.ts'));
    await shipped(effects, '13-1', 13, numbered(1, 'src/second.ts'));
    await shipped(effects, '14-1', 14, numbered(1, 'src/third.ts'));
    assert.equal(issues().length, 2);
    assert.doesNotMatch(bodyOf(issues()[0]), /src\/third\.ts/);
    assert.match(bodyOf(issues()[1]), /^src\/third\.ts:1: /m);
  });

  it("opens the mutants follow-up only once the batch's pull requests merged", async () => {
    atCap([clamp], lived([clamp]), { recipe: 'both' });
    const { host, issues } = mutantsHost();
    const effects = effectsOf(host);
    await pass(effects);
    assert.deepStrictEqual(issues(), [], 'none at the cap');
    run('taste', done());
    opened(web);
    await pass(effects);
    assert.deepStrictEqual(issues(), [], 'none while the pull requests are open');
    ended('merged', '12-1', web);
    await pass(effects);
    assert.deepStrictEqual(issues(), [], 'none while one of them is open');
    ended('merged', '12-1', lib);
    await pass(effects);
    await pass(effects);
    assert.equal(issues().length, 1);
    assert.match(bodyOf(issues()[0]), clampLine);
  });

  it('opens no mutants follow-up when a pull request of the batch closed without merging', async () => {
    atCap([clamp], lived([clamp]), { recipe: 'both' });
    run('taste', done());
    ended('merged', '12-1', web);
    ended('closed', '12-1', lib);
    const { host, issues } = mutantsHost();
    await pass(effectsOf(host));
    assert.deepStrictEqual(issues(), []);
  });

  it('files nothing for a batch whose status comment already showed its end', async () => {
    atCap([clamp]);
    ship();
    // A status comment's revision rendered after the batch ended: it has no `open`.
    applied(effectKey.encode({ batchId: '12-1', effect: 'status.1' }), {
      comment: 1,
      digest: '0123456789abcdef',
    });
    const { host, issues } = mutantsHost();
    await pass(effectsOf(host));
    assert.deepStrictEqual(issues(), []);
  });

  it('lists the survivors in the note on the pull request, with no issue number', async () => {
    atCap([clamp]);
    const { host, issues, comments } = mutantsHost();
    const effects = effectsOf(host);
    await pass(effects);
    assert.equal(comments.length, 0, 'no pull request is open to note it on');
    opened(web);
    await pass(effects);
    assert.equal(comments.length, 1);
    const [note] = comments;
    assert.equal(note?.repo, target);
    assert.equal(note?.number, 31);
    const body = note?.body ?? '';
    assert.match(body, /^The send-backs of `brett` are used up, so Foedrum went on/);
    assert.match(body, clampLine);
    assert.match(body, /\bfile[sd]?\b/i);
    assert.match(body, /leftovers issue of acme\/web\b/);
    assert.match(body, /\b(after|once|when)\b[^.\n]*\bmerge/i);
    assert.doesNotMatch(body, /#\d/);
    await pass(effects);
    assert.equal(comments.length, 1, 'a later pass posts it no more');
    assert.deepStrictEqual(issues(), [], 'no issue holds them yet');
  });

  /** The one note of a batch at the cap with `survivors`, its pull request open. */
  const noteAtCap = async (survivors: readonly MutantRecord[]): Promise<string> => {
    atCap(survivors);
    opened(web);
    const { host, comments } = mutantsHost();
    await pass(effectsOf(host));
    assert.equal(comments.length, 1);
    return comments[0]?.body ?? '';
  };

  it('lists at most fifty survivors in the note and counts the rest', async () => {
    const note = await noteAtCap(numbered(51));
    assert.match(note, /bug 50\n/);
    assert.doesNotMatch(note, /bug 51/);
    assert.match(note, /\nand 1 more\n/);
  });

  it('leaves what looks like a secret out of the note', async () => {
    const key = ['ghp', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('_');
    const note = await noteAtCap([
      mutantRecord({ file: 'src/key.ts', line: 3, description: `leaks ${key}` }),
    ]);
    assert.doesNotMatch(note, /A1b2C3d4E5f6G7h8/);
    assert.match(note, /\[left out: a text of step brett that looks like a secret\]/);
  });

  it('fences the survivors in the note, so a mention in one notifies no one', async () => {
    const note = await noteAtCap([mutantRecord({ description: '``` then ping @octocat' })]);
    // A fence longer than the backticks of the text inside it.
    assert.match(note, /^(`{4,})text\n[^\n]*``` then ping @octocat\n\1$/m);
  });

  it('finds the issue its lost answer opened by its key, and opens none again', async () => {
    atCap([clamp]);
    ship();
    const { host, issues } = mutantsHost({ lost: { issue: true } });
    const driver = await drive(host);
    await driver.tick();
    assert.equal(failedEffects().length, 1, 'the lost answer is reported');
    await driver.tick();
    assert.equal(issues().length, 1);
    assert.equal(failedEffects().length, 1, 'the second pass finds the issue and fails no more');
  });

  it('gives the search for its section the time the batch was ordered', async () => {
    atCap([clamp]);
    ship();
    const { host, api } = mutantsHost();
    await pass(effectsOf(host));
    // The search by the section's key reads closed issues too; the one for the open mutants issue
    // asks for the open ones alone.
    const since = api.requests
      .filter((request) => request.startsWith(`GET /repos/${target}/issues?`))
      .map((request) => new URLSearchParams(request.slice(request.indexOf('?'))))
      .filter((query) => query.get('state') === 'all')
      .map((query) => query.get('since'));
    // An hour before the order, for a clock that runs apart from GitHub's.
    assert.deepStrictEqual(since, ['2026-12-20T06:00:00Z']);
  });

  it("does not add a batch's survivors twice after a restart", async () => {
    atCap([clamp]);
    ship();
    // Older than the batch, so only the section written to it makes it one updated since the order.
    const old = mutantsIssue({ created: '2026-09-01T00:00:00.000Z' });
    const { host, issues } = mutantsHost({ issues: [old], lost: { update: true } });
    await assert.rejects(pass(effectsOf(host)), /killed before the answer came/);
    // Each pass with its own effects, as after a restart.
    await pass(effectsOf(host));
    await pass(effectsOf(host));
    assert.equal(issues().length, 1);
    assert.equal(bodyOf(issues()[0]).split('clamp at ten').length - 1, 1);
  });

  it('does not file survivors again when the issue that holds them was closed before the restart', async () => {
    atCap([clamp]);
    ship();
    const { host, issues } = mutantsHost({ issues: [mutantsIssue()], lost: { update: true } });
    await assert.rejects(pass(effectsOf(host)), /killed before the answer came/);
    const [issue] = issues();
    assert.ok(issue);
    issue.state = 'closed';
    await pass(effectsOf(host));
    assert.equal(issues().length, 1);
    assert.match(bodyOf(issue), clampLine);
  });

  it("keeps a person's edit made between the search and the write", async () => {
    atCap([clamp]);
    ship();
    const { host, issues } = mutantsHost({ issues: [mutantsIssue()] });
    const effects = effectsOf(host);
    const keys = effects.due(log.state(), '12-1').map((key) => effectKey.encode(key));
    const [issue] = issues();
    assert.ok(issue);
    const edits: string[] = [];
    for (const key of keys.filter((each) => !log.state().effects.has(each))) {
      assert.equal(await effects.target.find(key), undefined);
      const edit = `Added by hand, edit ${edits.length + 1}.`;
      edits.push(edit);
      issue.body = `${bodyOf(issue)}\r\n${edit}`;
      await effects.target.apply(key);
    }
    for (const edit of edits) assert.ok(bodyOf(issue).includes(edit), bodyOf(issue));
    assert.match(bodyOf(issue), clampLine);
  });

  it("keeps a marker in a survivor's text from passing as one of the engine's", async () => {
    const planted = effectMarker('["13-1","planted"]');
    atCap([mutantRecord({ description: `${planted} planted` })]);
    ship();
    const { host, issues } = mutantsHost();
    await pass(effectsOf(host));
    assert.match(bodyOf(issues()[0]), /planted/);
    assert.ok(!bodyOf(issues()[0]).includes(planted), bodyOf(issues()[0]));
  });

  it('finds the note its lost answer posted by its key, and posts none again', async () => {
    atCap([clamp]);
    opened(web);
    const { host, comments } = mutantsHost({ lost: { comment: true } });
    const driver = await drive(host);
    await driver.tick();
    await driver.tick();
    await driver.tick();
    assert.equal(comments.length, 1);
  });

  it('lists at most fifty survivors and counts the rest', async () => {
    atCap(numbered(51));
    ship();
    const { host, issues } = mutantsHost();
    await pass(effectsOf(host));
    const body = bodyOf(issues()[0]);
    assert.match(body, /bug 50\n/);
    assert.doesNotMatch(body, /bug 51/);
    assert.match(body, /\nand 1 more\n/);
  });

  it('leaves what looks like a secret out of the issue', async () => {
    const key = ['ghp', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('_');
    atCap([mutantRecord({ file: 'src/key.ts', line: 3, description: `leaks ${key}` })]);
    ship();
    const { host, issues } = mutantsHost();
    await pass(effectsOf(host));
    const body = bodyOf(issues()[0]);
    assert.doesNotMatch(body, /A1b2C3d4E5f6G7h8/);
    assert.match(body, /\[left out: a text of step brett that looks like a secret\]/);
  });

  it('files none and stays Stuck when every finding is under .claude/', async () => {
    atCap([clamp], lived([clamp], '.claude/rules/clamp.md'));
    assert.equal(log.state().batches.get('12-1')?.lane.kind, 'stuck');
    const { host, issues } = mutantsHost();
    await (await drive(host)).tick();
    assert.deepStrictEqual(issues(), []);
  });

  it('files none and stays Stuck at the cap when the blocked step left no survivor', async () => {
    atCap([], lived([clamp]));
    assert.equal(log.state().batches.get('12-1')?.lane.kind, 'stuck');
    const { host, issues } = mutantsHost();
    await (await drive(host)).tick();
    assert.deepStrictEqual(issues(), []);
  });

  it('files none for a step whose findings have no route, though it left survivors', async () => {
    ordered();
    run('implement', lived([clamp]), { mutants: [clamp] });
    assert.equal(log.state().batches.get('12-1')?.lane.kind, 'stuck');
    const { host, issues } = mutantsHost();
    await (await drive(host)).tick();
    assert.deepStrictEqual(issues(), []);
  });

  it('files none for survivors of an attempt that recorded no worktree', async () => {
    ordered();
    run('implement', done());
    run('brett', lived([clamp]), { mutants: [clamp] });
    run('implement', done());
    run('brett', lived([clamp]), { mutants: [clamp], worktree: false });
    assert.equal(log.state().batches.get('12-1')?.steps.get('taste')?.attempts.size, 1);
    ship();
    const { host, issues } = mutantsHost();
    await pass(effectsOf(host));
    assert.deepStrictEqual(issues(), []);
  });

  /** Brett's first round left a survivor, so `implement`'s second attempt is scheduled and Brett's is not. */
  const sentBack = (recipe: RecipeName = 'capped'): void => {
    ordered(recipe);
    run('implement', done());
    run('brett', lived([clamp]), { mutants: [clamp] });
    const batch = log.state().batches.get('12-1');
    assert.equal(batch?.steps.get('implement')?.attempts.get(2)?.phase, 'scheduled');
    assert.equal(batch?.steps.get('brett')?.attempts.size, 1);
  };

  it('files none while the one send-back is still running', async () => {
    sentBack();
    opened(web);
    const { host, api, issues, comments } = mutantsHost();
    const effects = effectsOf(host);
    await pass(effects);
    assert.deepStrictEqual(issues(), [], 'the send-back is scheduled and may kill the survivor');
    run('implement', done());
    assert.equal(
      log.state().batches.get('12-1')?.steps.get('brett')?.attempts.get(2)?.phase,
      'scheduled',
    );
    await pass(effects);
    assert.deepStrictEqual(issues(), [], 'the send-back ran, and Brett has not judged it yet');
    // Brett's second round kills the survivor: still none, for no survivor remains.
    run('brett', done(), { mutants: [] });
    assert.equal(log.state().batches.get('12-1')?.steps.get('taste')?.attempts.size, 1);
    await pass(effects);
    assert.deepStrictEqual(issues(), []);
    assert.deepStrictEqual(comments, []);
    assert.deepStrictEqual(
      api.requests.filter((request) => request.startsWith('POST ')),
      [],
    );
  });

  it('files one issue, for the survivors of the second round only, when a pass ran in the middle of the send-back', async () => {
    sentBack();
    const { host, issues } = mutantsHost();
    const effects = effectsOf(host);
    await pass(effects);
    run('implement', done());
    run('brett', lived([swapped]), { mutants: [swapped] });
    await pass(effects);
    ship();
    await pass(effects);
    assert.equal(issues().length, 1);
    assert.match(bodyOf(issues()[0]), /src\/add\.ts:2/);
    assert.doesNotMatch(bodyOf(issues()[0]), /src\/clamp\.ts/);
  });

  /** A Taster's round after the cap: `by` asks for a change, and Brett's next run is `ending`. */
  const afterTaster = (
    by: 'taste' | 'final',
    left: readonly MutantRecord[],
    ending: Ending = lived(left),
  ): void => {
    run(by, asksForChange);
    run('implement', done());
    run('brett', ending, { mutants: left });
  };

  it('lists every survivor on the pull request when a taste sent the batch back after the cap', async () => {
    sentBack('tasted');
    run('implement', done());
    run('brett', lived([clamp]), { mutants: [clamp] });
    const { host, comments } = mutantsHost();
    const effects = effectsOf(host);
    await pass(effects);
    // Taste asks for a change, `implement` runs again, and Brett's new pass leaves a survivor.
    afterTaster('taste', [swapped]);
    await pass(effects);
    run('taste', done());
    opened(web);
    await pass(effects);
    await pass(effects);
    const notes = comments.map(({ body }) => body).join('\n');
    assert.match(notes, clampLine);
    assert.match(notes, swapLine);
    assert.doesNotMatch(notes, /#\d/);
  });

  it('notes a survivor on the pull request once, though a later run left it again', async () => {
    sentBack('tasted');
    run('implement', done());
    run('brett', lived([clamp]), { mutants: [clamp] });
    afterTaster('taste', [{ ...clamp, keptFrom: 2 }, swapped]);
    opened(web);
    const { host, comments } = mutantsHost();
    await pass(effectsOf(host));
    assert.equal(comments.length, 2);
    const notes = comments.map(({ body }) => body).join('\n');
    assert.equal(notes.match(/clamp at ten/g)?.length, 1, notes);
    assert.match(notes, swapLine);
  });

  /** The section of a merged batch that left `clamp`, due over `host` and not yet applied. */
  const dueSection = (host: MutantsCapHost) => {
    atCap([clamp]);
    ship();
    const effects = effectsOf(host);
    const [key, ...more] = effects
      .due(log.state(), '12-1')
      .map((each) => effectKey.encode(each))
      .filter((each) => !log.state().effects.has(each) && !each.includes('follow-up.note'));
    assert.ok(key !== undefined && more.length === 0, 'one section is due');
    return { target: effects.target, key };
  };
  const pastDeadline = new Error('the effect is past its deadline');

  it('stops the search for the open mutants issue when the effect is aborted', async () => {
    const { host, api } = mutantsHost({ issues: [mutantsIssue()] });
    const effect = new AbortController();
    const { target: where, key } = dueSection({
      ...host,
      openIssuesWith: (repo, marker, signal) => {
        effect.abort(pastDeadline);
        return host.openIssuesWith(repo, marker, signal);
      },
    });
    await assert.rejects(where.apply(key, effect.signal), pastDeadline);
    assert.deepStrictEqual(api.requests, [], 'the search never reached GitHub');
  });

  it('stops the write of the mutants issue when the effect is aborted', async () => {
    const { host, issues } = mutantsHost({ issues: [mutantsIssue()] });
    const effect = new AbortController();
    const { target: where, key } = dueSection({
      ...host,
      setIssueBody: (repo, issue, body, signal) => {
        effect.abort(pastDeadline);
        return host.setIssueBody(repo, issue, body, signal);
      },
    });
    await assert.rejects(where.apply(key, effect.signal), pastDeadline);
    assert.equal(issues()[0]?.body, written);
  });

  it('stops the opening of a new mutants issue when the effect is aborted', async () => {
    const { host, issues } = mutantsHost();
    const effect = new AbortController();
    const { target: where, key } = dueSection({
      ...host,
      openIssue: (repo, title, body, labels, signal) => {
        effect.abort(pastDeadline);
        return host.openIssue(repo, title, body, labels, signal);
      },
    });
    await assert.rejects(where.apply(key, effect.signal), pastDeadline);
    assert.deepStrictEqual(issues(), []);
  });

  it('files nothing for a blocked run that sent no round while its route still had the send-back', async () => {
    ordered();
    run('implement', done());
    // Stuck on a finding no brewer may change, so no round is sent; a person retries the step.
    run('brett', lived([clamp], '.claude/rules/clamp.md'), { mutants: [clamp] });
    assert.equal(log.state().batches.get('12-1')?.lane.kind, 'stuck');
    accept({ kind: 'retry', batchId: '12-1', by: 'ann', via: 'terminal' });
    run('brett', done(), { mutants: [] });
    ship();
    const { host, issues, comments } = mutantsHost();
    await pass(effectsOf(host));
    assert.equal(log.state().batches.get('12-1')?.steps.get('brett')?.attempts.size, 2);
    assert.deepStrictEqual(issues(), []);
    assert.deepStrictEqual(comments, []);
  });

  it('keeps the survivor of an earlier capped run that the next run did not judge again', async () => {
    sentBack('tasted');
    run('implement', done());
    run('brett', lived([clamp]), { mutants: [clamp] });
    afterTaster('taste', [swapped]);
    const brett = log.state().batches.get('12-1')?.steps.get('brett');
    assert.deepStrictEqual([...(brett?.attempts.keys() ?? [])], [1, 2, 3]);
    assert.equal(log.state().batches.get('12-1')?.steps.get('taste')?.attempts.size, 2);
    ship();
    const { host, issues } = mutantsHost();
    await pass(effectsOf(host));
    assert.equal(issues().length, 1);
    assert.match(bodyOf(issues()[0]), clampLine);
    assert.match(bodyOf(issues()[0]), swapLine);
  });

  it('opens one follow-up for the survivors still alive when the batch merged', async () => {
    sentBack('tasted');
    run('implement', done());
    run('brett', lived([clamp, lowered]), { mutants: [clamp, lowered] });
    const { host, issues } = mutantsHost();
    const effects = effectsOf(host);
    await pass(effects);
    // The Taster's round keeps the clamp alive, kills the other and adds a third.
    const kept: MutantRecord = { ...clamp, keptFrom: 2 };
    afterTaster('taste', [kept, killed(lowered), swapped], lived([kept, swapped]));
    await pass(effects);
    ship();
    await pass(effects);
    await pass(effects);
    assert.equal(issues().length, 1);
    const body = bodyOf(issues()[0]);
    assert.equal(body.split('clamp at ten').length - 1, 1, body);
    assert.match(body, swapLine);
    assert.doesNotMatch(body, /one below the top/);
  });

  it('files nothing when a later run killed every survivor', async () => {
    sentBack('tasted');
    run('implement', done());
    run('brett', lived([clamp]), { mutants: [clamp] });
    const { host, issues, comments } = mutantsHost({ issues: [mutantsIssue()] });
    const effects = effectsOf(host);
    await pass(effects);
    afterTaster('taste', [killed(clamp)], done());
    ship();
    await pass(effects);
    assert.equal(issues().length, 1);
    assert.equal(issues()[0]?.body, written);
    assert.deepStrictEqual(comments, []);
  });

  it('lists one mutant once, whatever line a later run found it on, and tells mutants apart by file and edit', async () => {
    sentBack('twice');
    run('implement', done());
    run('brett', lived([clamp]), { mutants: [clamp] });
    const { host, issues } = mutantsHost();
    const effects = effectsOf(host);
    await pass(effects);
    // The Taster's round moved the clamp two lines down, so its kept survivor reads another line.
    // New are another mutant of that line, the same edit in another file, the same replacement of
    // another line of code, and one elsewhere.
    const keptClamp: MutantRecord = { ...clamp, line: 9, keptFrom: 2 };
    const otherClamp = mutantRecord({
      ...clamp,
      line: 9,
      replacement: 'if (n > 10) return 11;',
      description: 'clamp past ten',
    });
    const otherFile = mutantRecord({ ...clamp, file: 'src/limit.ts' });
    const otherCode = mutantRecord({ ...clamp, line: 12, original: 'if (n > 20) return 10;' });
    afterTaster('taste', [keptClamp, otherClamp, otherFile, otherCode, swapped]);
    await pass(effects);
    run('taste', done());
    // A second Taster's round keeps the same survivors.
    afterTaster('final', [
      { ...keptClamp, keptFrom: 2 },
      { ...otherClamp, keptFrom: 3 },
      { ...otherFile, keptFrom: 3 },
      { ...otherCode, keptFrom: 3 },
      { ...swapped, keptFrom: 3 },
    ]);
    await pass(effects);
    ship('12-1', ['taste', 'final']);
    await pass(effects);
    assert.equal(issues().length, 1);
    const body = bodyOf(issues()[0]);
    const clamps =
      /^src\/clamp\.ts:\d+: - if \(n > 10\) return 10; \/ \+ if \(n >= 10\) return 10;/gm;
    assert.equal(body.match(clamps)?.length, 1, body);
    assert.match(body, /clamp past ten/);
    assert.match(body, /swap the sum/);
    assert.match(body, /^src\/limit\.ts:7: - if \(n > 10\) return 10; /m);
    assert.match(body, /^src\/clamp\.ts:12: - if \(n > 20\) return 10; /m);
  });

  /** The ledger holds the issue an engine before this one opened at the cap for Brett's run 2. */
  const filedAtCap = (): void =>
    applied(
      effectKey.encode({ batchId: '12-1', stepId: 'brett', attempt: 2, effect: 'follow-up' }),
      40,
    );

  it('files nothing for survivors an issue the ledger already holds for the batch lists', async () => {
    atCap([clamp]);
    filedAtCap();
    ship();
    const { host, issues } = mutantsHost();
    await pass(effectsOf(host));
    assert.deepStrictEqual(issues(), []);
  });

  it('files the survivor an earlier follow-up only counted past its fifty', async () => {
    const many = numbered(51);
    sentBack('tasted');
    run('implement', done());
    run('brett', lived(many), { mutants: many });
    filedAtCap();
    afterTaster(
      'taste',
      many.map((each) => ({ ...each, keptFrom: 2 })),
    );
    ship();
    const { host, issues } = mutantsHost();
    await pass(effectsOf(host));
    assert.equal(issues().length, 1);
    assert.match(bodyOf(issues()[0]), /bug 51/);
    assert.doesNotMatch(bodyOf(issues()[0]), /bug 50/);
  });

  it('files a kept survivor that no earlier follow-up listed (regression test)', async () => {
    sentBack('tasted');
    run('implement', done());
    // At the cap with `clamp` left, and no pass files it before the Taster's round.
    run('brett', lived([clamp]), { mutants: [clamp] });
    afterTaster('taste', [{ ...clamp, keptFrom: 2 }, swapped]);
    ship();
    const { host, issues } = mutantsHost();
    await pass(effectsOf(host));
    assert.equal(issues().length, 1);
    assert.match(bodyOf(issues()[0]), /clamp at ten/);
    assert.match(bodyOf(issues()[0]), /swap the sum/);
  });

  it('still notes the survivors an earlier run left when the batch is later Stuck at that step', async () => {
    sentBack('tasted');
    run('implement', done());
    run('brett', lived([clamp]), { mutants: [clamp] });
    afterTaster('taste', [swapped], lived([swapped], '.claude/rules/clamp.md'));
    const lane = log.state().batches.get('12-1')?.lane;
    assert.equal(lane?.kind, 'stuck');
    opened(web);
    const { host, comments } = mutantsHost();
    await pass(effectsOf(host));
    assert.equal(comments.length, 1);
    assert.match(comments[0]?.body ?? '', clampLine);
    assert.doesNotMatch(comments[0]?.body ?? '', swapLine);
  });

  it('files none for a step a person skipped past while it was Stuck at the cap', async () => {
    atCap([clamp], lived([clamp], '.claude/rules/clamp.md'));
    assert.equal(log.state().batches.get('12-1')?.lane.kind, 'stuck');
    accept({ kind: 'skip', batchId: '12-1', by: 'ann', via: 'terminal' });
    const batch = log.state().batches.get('12-1');
    assert.notEqual(batch?.lane.kind, 'stuck', 'the skip moved the batch on');
    ship();
    const { host, issues } = mutantsHost();
    await pass(effectsOf(host));
    assert.deepStrictEqual(issues(), []);
  });

  it('files none for a step whose findings a person answered ignore while it was Stuck at the cap', async () => {
    atCap([clamp], lived([clamp], '.claude/rules/clamp.md'));
    assert.equal(log.state().batches.get('12-1')?.lane.kind, 'stuck');
    accept({
      kind: 'answer',
      batchId: '12-1',
      answers: [],
      findings: { fix: [], ignore: [1] },
      by: 'ann',
      via: 'terminal',
    });
    const batch = log.state().batches.get('12-1');
    assert.notEqual(batch?.lane.kind, 'stuck', 'the answer moved the batch on');
    assert.equal(batch?.skips?.get('brett'), undefined, 'a skip did not move it');
    ship();
    const { host, issues } = mutantsHost();
    await pass(effectsOf(host));
    assert.deepStrictEqual(issues(), []);
  });

  /** The note's and the mutants issue's text of the batch once its pull request merged. */
  const noteAndIssue = async (): Promise<{ notes: string; issue: string }> => {
    opened(web);
    ended('merged');
    const { host, comments, issues } = mutantsHost();
    await pass(effectsOf(host));
    return { notes: comments.map(({ body }) => body).join('\n'), issue: bodyOf(issues()[0]) };
  };
  /** The batch is Stuck at the step `stepId`, a stop of another step than Brett's. */
  const stuckAt = (stepId: string): void => {
    const lane = log.state().batches.get('12-1')?.lane;
    assert.ok(lane?.kind === 'stuck' && 'stepId' in lane.reason, JSON.stringify(lane));
    assert.equal(lane.reason.stepId, stepId);
  };

  it('lists the survivors in the note and the mutants issue when a later findings stop is answered', async () => {
    sentBack('tasted');
    run('implement', done());
    run('brett', lived([clamp]), { mutants: [clamp] });
    // A second capped run, with one survivor more, and then the Taster's rounds are used up.
    afterTaster('taste', [{ ...clamp, keptFrom: 2 }, swapped]);
    run('taste', asksForChange);
    stuckAt('taste');
    accept({
      kind: 'answer',
      batchId: '12-1',
      answers: [],
      findings: { fix: [], ignore: [1] },
      by: 'ann',
      via: 'terminal',
    });
    const { notes, issue } = await noteAndIssue();
    assert.match(notes, clampLine);
    assert.match(notes, swapLine);
    // The issue reads each survivor as the latest run that left it recorded it.
    assert.match(
      issue,
      /^src\/clamp\.ts:7: - if \(n > 10\) return 10; \/ \+ if \(n >= 10\) return 10;: clamp at ten \(kept from round 2\)$/m,
    );
    assert.match(issue, swapLine);
  });

  it('lists the survivors in the note and the mutants issue when a later stop is skipped', async () => {
    atCap([clamp]);
    run('taste', asksForChange);
    stuckAt('taste');
    accept({ kind: 'skip', batchId: '12-1', by: 'ann', via: 'terminal' });
    const { notes, issue } = await noteAndIssue();
    assert.match(notes, clampLine);
    assert.match(issue, clampLine);
  });

  it('files nothing for a step a person decided at its own stop once a later stop is skipped too', async () => {
    atCap([clamp], lived([clamp], '.claude/rules/clamp.md'));
    stuckAt('brett');
    accept({ kind: 'skip', batchId: '12-1', by: 'ann', via: 'terminal' });
    run('taste', asksForChange);
    stuckAt('taste');
    accept({ kind: 'skip', batchId: '12-1', by: 'ann', via: 'terminal' });
    assert.deepStrictEqual(await noteAndIssue(), { notes: '', issue: '' });
  });

  it("files the survivor of an earlier capped run though a person decided the step's later stop", async () => {
    sentBack('tasted');
    run('implement', done());
    run('brett', lived([clamp]), { mutants: [clamp] });
    // After the Taster's round the step stops on its own findings, which a person skips past.
    afterTaster('taste', [swapped], lived([swapped], '.claude/rules/add.md'));
    stuckAt('brett');
    accept({ kind: 'skip', batchId: '12-1', by: 'ann', via: 'terminal' });
    run('taste', done());
    const { notes, issue } = await noteAndIssue();
    assert.match(notes, clampLine);
    assert.match(issue, clampLine);
    // What the person decided on is left out.
    assert.doesNotMatch(issue, swapLine);
  });

  it('files nothing for a capped step that a route still sends back', async () => {
    ordered();
    run('implement', done());
    // Findings no brewer may change stop the batch with Brett's one send-back still unused.
    run('brett', lived([clamp], '.claude/rules/clamp.md'), { mutants: [clamp] });
    stuckAt('brett');
    accept({
      kind: 'rewind',
      batchId: '12-1',
      toStepId: 'implement',
      shas: { [target]: 'c'.repeat(40) },
      by: 'ann',
      via: 'terminal',
    });
    run('implement', done());
    run('brett', done());
    ship();
    const { host, issues, comments } = mutantsHost();
    await pass(effectsOf(host));
    assert.deepStrictEqual(issues(), []);
    assert.deepStrictEqual(comments, []);
  });

  it('is due for no batch that is unknown or not yet routed', () => {
    const effects = effectsOf(mutantsHost().host);
    assert.deepStrictEqual(effects.due(log.state(), 'nope'), []);
    accept({ kind: 'order', batchId: '12-1', order: { issue: 12 } });
    assert.deepStrictEqual(effects.due(log.state(), '12-1'), []);
  });

  it('files none for a batch whose path holds no attempt, as its send-back never started', () => {
    atCap([clamp]);
    opened(web);
    const state = log.state();
    const batch = state.batches.get('12-1');
    assert.ok(batch);
    const { path, ...unstarted } = batch;
    assert.ok(path?.length, 'the folded batch has a path');
    const effects = effectsOf(mutantsHost().host);
    assert.equal(effects.due(state, '12-1').length, 1, 'the batch with its path says something');
    const without = { ...state, batches: new Map(state.batches).set('12-1', unstarted) };
    assert.deepStrictEqual(effects.due(without, '12-1'), []);
  });

  it('files none while the send-back has started and not ended', async () => {
    sentBack();
    opened(web);
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({
        at: '2026-12-20T08:00:00.000Z',
        batchId: '12-1',
        stepId: 'implement',
        attempt: 2,
        worktree: {
          repo: target,
          path: '/w/implement',
          branch: 'implement',
          commit: 'd'.repeat(40),
        },
      }),
    });
    const { host, issues, comments } = mutantsHost();
    await pass(effectsOf(host));
    assert.deepStrictEqual(issues(), []);
    assert.deepStrictEqual(comments, []);
  });

  it('opens no mutants follow-up for a cancelled batch', async () => {
    atCap([clamp]);
    const { host, issues } = mutantsHost();
    const effects = effectsOf(host);
    await pass(effects);
    accept({ kind: 'cancel', batchId: '12-1', by: 'ann', via: 'terminal' });
    assert.equal(log.state().batches.get('12-1')?.lane.kind, 'cancelled');
    opened(web);
    await pass(effects);
    assert.deepStrictEqual(issues(), []);
  });

  it('refuses a key it gave none for', async () => {
    const { target: where } = effectsOf(mutantsHost().host);
    const key = effectKey.encode({ batchId: '12-1', stepId: 'brett', attempt: 2, effect: 'x' });
    await assert.rejects(where.find(key), /No mutants cap effect/);
    await assert.rejects(where.apply(key), /No mutants cap effect/);
  });

  const m1 = { number: 2, title: 'M1' };
  /** Issue 12 of the target, which a claimed order came from, in milestone M1. */
  const targetIssue: FakeApiIssue = {
    number: 12,
    labels: [],
    author: 'bob',
    title: 'An order',
    body: 'The order.',
    milestone: m1,
  };
  /** Batch `batchId`, ordered as `order`, leaves `clamp` at the cap in `repo` and merges. */
  const cappedOrder = (
    order: { issue: number; repo?: string } = { issue: 12, repo: target },
    batchId = '12-1',
    repo = target,
  ): void => {
    accept({ kind: 'order', batchId, order });
    accept({ kind: 'route', batchId, recipe: 'capped', reason: 'label', source: 'label' });
    for (let round = 0; round < 2; round++) {
      run('implement', done(), { batchId, repo });
      run('brett', lived([clamp]), { mutants: [clamp], batchId, repo });
    }
    ship(batchId);
  };
  /** The issues of `repo` that list the clamp. */
  const followUps = (api: ReturnType<typeof mutantsHost>['api'], repo = target) =>
    (api.issues[repo] ?? []).filter((issue) => clampLine.test(bodyOf(issue)));

  it('opens a mutants follow-up with the milestone of the issue its order came from', async () => {
    cappedOrder();
    const { host, api } = mutantsHost({ issues: [targetIssue] });
    await pass(effectsOf(host));
    assert.deepStrictEqual(
      followUps(api).map(({ milestone }) => milestone),
      [m1],
    );
  });

  it("gives a sub-order's mutants follow-up the milestone of the target issue its order was split from", async () => {
    accept({ kind: 'order', batchId: 'web-12', order: { issue: 12, repo: target } });
    applied(effectKey.encode({ batchId: 'web-12', effect: orderEffects.open }), 70);
    accept(decomposedCommand('web-12', [71], target));
    cappedOrder({ issue: 71 }, '71-1');
    const { host, api } = mutantsHost({ issues: [targetIssue] });
    await pass(effectsOf(host), '71-1');
    assert.deepStrictEqual(
      followUps(api).map(({ milestone }) => milestone),
      [m1],
    );
  });

  it("gives a mutants follow-up in another repository no milestone of the order's issue", async () => {
    cappedOrder({ issue: 12, repo: target }, '12-1', 'acme/lib');
    const { host, api } = mutantsHost({ issues: [targetIssue] });
    await pass(effectsOf(host));
    assert.deepStrictEqual(
      followUps(api, 'acme/lib').map(({ milestone }) => milestone),
      [undefined],
    );
  });

  it('keeps the milestone of the open mutants issue it adds the survivors to', async () => {
    cappedOrder();
    const m0 = { number: 1, title: 'M0' };
    const open = mutantsIssue({ milestone: m0 });
    const { host, api } = mutantsHost({ issues: [targetIssue, open] });
    await pass(effectsOf(host));
    assert.deepStrictEqual(
      followUps(api).map(({ number, milestone }) => ({ number, milestone })),
      [{ number: 7, milestone: m0 }],
    );
  });

  it("opens no mutants follow-up while the order's issue cannot be read", async () => {
    cappedOrder();
    const { host, api } = mutantsHost({ issues: [targetIssue] });
    const down = new Error('GitHub answered 502');
    const effects = effectsOf({
      ...host,
      milestone: async () => {
        throw down;
      },
    });
    await assert.rejects(pass(effects), down);
    assert.deepStrictEqual(followUps(api), []);
  });

  it("reads the milestone of the order's issue under the signal of the mutants effect", async () => {
    cappedOrder();
    const { host } = mutantsHost({ issues: [targetIssue] });
    const asked: Parameters<MutantsCapHost['milestone']>[] = [];
    const effects = effectsOf({
      ...host,
      milestone: async (...args) => {
        asked.push(args);
        return undefined;
      },
    });
    const keys = effects.due(log.state(), '12-1').map((key) => effectKey.encode(key));
    const section = keys.find((key) => !key.includes('follow-up.note'));
    assert.ok(section !== undefined, 'no section is due');
    const { signal } = new AbortController();
    await effects.target.apply(section, signal);
    assert.deepStrictEqual(
      asked.map(([repo, issue]) => [repo, issue]),
      [[target, 12]],
    );
    assert.equal(asked[0]?.[2], signal);
  });
});

const root = join(import.meta.dirname, '..', '..');
const readDoc = (...path: string[]) => readFileSync(join(root, 'docs', ...path), 'utf8');

describe('the mutants issue at the merge in the decision record and the tasting page (#2132)', () => {
  it('has a new ADR 2132 that amends 2068, which the tasting page links', () => {
    const name = readdirSync(join(root, 'docs', 'adr')).find((file) => file.startsWith('2132-'));
    assert.ok(name !== undefined, 'no docs/adr/2132-*.md');
    const text = readDoc('adr', name);
    assert.match(text, /^# 2132\. /m);
    const status = text.split('\n').find((line) => line.startsWith('Date: ')) ?? '';
    assert.match(status, /· Status: .*Amends .*\[2068\]\(2068-[^)]+\.md\)/);
    assert.match(readDoc('design', 'recipes', 'tasting.md'), /\]\(\.\.\/\.\.\/adr\/2132-/);
  });
});

describe("the survivors a later stop leaves in the mutants step's hands, in the decision record (#2194)", () => {
  it('has a new ADR 2194 that amends 2132', () => {
    const amending = readdirSync(join(root, 'docs', 'adr'))
      .filter((file) => file.startsWith('2194'))
      .map((file) => readDoc('adr', file))
      .map((text) => text.split('\n').find((line) => line.startsWith('Date: ')) ?? '');
    assert.ok(
      amending.some((status) => /· Status: .*Amends .*\[2132\]\(2132-[^)]+\.md\)/.test(status)),
      `no docs/adr/2194*.md amends 2132: ${JSON.stringify(amending)}`,
    );
  });
});

describe('the one mutants send-back in the design pages and the decision record (#2127)', () => {
  it('has a new ADR 2127 that amends 2068, 0461, 0441 and 1897', () => {
    const name = readdirSync(join(root, 'docs', 'adr')).find((file) => file.startsWith('2127-'));
    assert.ok(name !== undefined, 'no docs/adr/2127-*.md');
    const text = readDoc('adr', name);
    assert.match(text, /^# 2127\. /m);
    const status = text.split('\n').find((line) => line.startsWith('Date: ')) ?? '';
    assert.match(status, /· Status: .*Amends /);
    for (const amended of ['2068', '0461', '0441', '1897']) {
      assert.match(status, new RegExp(`\\[${amended}\\]\\(${amended}-[^)]+\\.md\\)`), amended);
    }
  });

  it("says the mutants send-back counts over the batch's life in the recipes and tasting pages, each linking ADR 2127", () => {
    // One sentence that names Brett's blocking step and the batch's life: the recipes page speaks
    // of the batch's life for a pull request's rounds already, which this does not match.
    const who = '(?:[Bb]rett|[Bb]locking|mutants)';
    const rule = new RegExp(`${who}[^.\\n]*batch's life|batch's life[^.\\n]*${who}`);
    for (const page of ['recipes.md', 'tasting.md']) {
      const text = readDoc('design', 'recipes', page);
      assert.match(text, rule, page);
      assert.match(text, /\]\(\.\.\/\.\.\/adr\/2127-[^)]+\.md\)/, page);
    }
  });
});
