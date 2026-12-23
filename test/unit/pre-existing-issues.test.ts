// A pre-existing finding of the security lens becomes a Brewery issue once its batch's pull request
// merged: one issue per finding the step its findings route went back to left as there before the
// change, through the ledger, with the label that marks it and no recipe, and the status comment
// links it. A Finer's test findings go to the target's leftovers issue instead.

import assert from 'node:assert/strict';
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
import { combineEffects } from '../../src/engine/effects.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { mutantsCapEffects } from '../../src/engine/mutants-cap.ts';
import {
  PRE_EXISTING,
  type PreExistingHost,
  preExistingIssueEffects,
} from '../../src/engine/pre-existing-issues.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { type StatusComments, statusEffects } from '../../src/engine/status-comment.ts';
import type { Disposition, TastingFinding } from '../../src/schemas/out-doc.ts';
import { StatusRevision } from '../../src/schemas/status-comment.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { filedOf, itemsOf } from '../helpers/leftovers.ts';
import { type Lost, mutantsHost } from '../helpers/mutants-host.ts';
import { statusCommentOf } from '../helpers/status-comment.ts';

const brewery = 'alice/brewery';
const web = 'https://github.com/acme/web/pull/31';
const lib = 'https://github.com/acme/lib/pull/8';
const now = new Date('2026-11-08T09:00:00.000Z');
/** When a batch is ordered: before every later command and every pass, which are at `now`. */
const orderedAt = new Date('2026-11-08T07:00:00.000Z');
const recipes = fakeRecipes({
  // One Taster whose findings go back to implement once.
  lined: fakeRecipe({
    steps: ['implement', 'taste'],
    routes: { taste: { findings: 'implement' } },
    maxRounds: 1,
    pullRequests: [web],
  }),
  // The same Taster, its step reading through the security lens.
  secured: fakeRecipe({
    steps: ['implement', 'taste'],
    routes: { taste: { findings: 'implement' } },
    maxRounds: 1,
    pullRequests: [web],
    lenses: { taste: ['diff/security'] },
  }),
  // The same Taster with two rounds back.
  twice: fakeRecipe({
    steps: ['implement', 'taste'],
    routes: { taste: { findings: 'implement' } },
    maxRounds: 2,
    pullRequests: [web],
  }),
  // Two Tasters in a line, each sending its findings back to implement.
  pair: fakeRecipe({
    steps: ['implement', 'taste', 'audit'],
    routes: { taste: { findings: 'implement' }, audit: { findings: 'implement' } },
    maxRounds: 1,
    pullRequests: [web],
  }),
  // The lined Taster's batch opening two pull requests.
  both: fakeRecipe({
    steps: ['implement', 'taste'],
    routes: { taste: { findings: 'implement' } },
    maxRounds: 1,
    pullRequests: [web, lib],
  }),
  // A Finer after implement, with no Taster.
  fined: fakeRecipe({ steps: ['implement', 'fine'], pullRequests: [web] }),
  // A Finer before the Taster, whose round back to implement runs it again.
  refined: fakeRecipe({
    steps: ['implement', 'fine', 'taste'],
    routes: { taste: { findings: 'implement' } },
    maxRounds: 1,
    pullRequests: [web],
  }),
  // A Finer that sends findings back to implement itself.
  sentBack: fakeRecipe({
    steps: ['implement', 'fine'],
    routes: { fine: { findings: 'implement' } },
    maxRounds: 1,
    pullRequests: [web],
  }),
  // The lined Taster's batch opening no pull request.
  none: fakeRecipe({
    steps: ['implement', 'taste'],
    routes: { taste: { findings: 'implement' } },
    maxRounds: 1,
    pullRequests: [],
  }),
});

/** A finding there before the change, and one the change made. */
const old: TastingFinding = {
  file: 'src/old.ts',
  line: 9,
  severity: 'minor',
  lens: 'diff/security',
  why: 'The retry loop sleeps without a jitter',
  introduced: false,
  confidence: 0.5,
};
const made: TastingFinding = {
  file: 'src/new.ts',
  line: 3,
  severity: 'major',
  why: 'The flag is read twice',
  introduced: true,
  confidence: 0.9,
};
const leftAsIt: Disposition = {
  file: 'src/old.ts',
  line: 9,
  disposition: 'pre-existing',
  why: 'The loop is on main as it was',
};
const fixedIt: Disposition = { file: 'src/new.ts', line: 3, disposition: 'fixed' };

const done = (dispositions: Disposition[] = []): Ending => ({
  kind: 'succeeded',
  output: { status: 'done', summary: 'Done', assumptions: [], dispositions },
});
const blocked = (findings: TastingFinding[]): Ending => ({
  kind: 'blocked',
  blockerKind: 'findings',
  summary: 'Changes asked',
  findings,
});
const approved: Ending = {
  kind: 'succeeded',
  output: { status: 'done', summary: 'Tasted', assumptions: [], verdict: 'approve', findings: [] },
};

/** A Taster's approval that kept `findings` and sent no round. */
const approvedWith = (findings: TastingFinding[]): Ending => ({
  kind: 'succeeded',
  // The round trip leaves an out doc's JSON: the findings' optional keys are not `undefined` there.
  output: {
    status: 'done',
    summary: 'Tasted',
    assumptions: [],
    verdict: 'approve',
    findings: JSON.parse(JSON.stringify(findings)),
  },
});

interface Opened {
  number: number;
  title: string;
  body: string;
  labels: readonly string[];
}

/**
 * The Brewery's issues and labels in memory, numbered from 40 so no number is the order's; an open
 * that `lost` names lands and then throws, as an answer lost on the way back.
 */
const breweryInMemory = (lost = 0) => {
  const issues: Opened[] = [];
  const labels: string[] = [];
  let opens = 0;
  const host: PreExistingHost = {
    findIssue: async (marker) => {
      const found = issues.find(({ body }) => body.includes(marker));
      return found === undefined ? undefined : { number: found.number, id: found.number * 100 };
    },
    openIssue: async (title, body, on) => {
      const number = 40 + issues.length;
      issues.push({ number, title, body, labels: on });
      if (++opens === lost) throw new Error('killed before the answer came');
      return { number, id: number * 100 };
    },
    createLabel: async (repo, label) => {
      assert.equal(repo, brewery);
      if (!labels.includes(label)) labels.push(label);
    },
  };
  return { host, issues, labels };
};

/** Status comments kept in memory, and their bodies. */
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

describe('preExistingIssueEffects (ADR 0356)', () => {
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

  const drive = async (effects: DriverEffects, comments?: StatusComments): Promise<Driver> => {
    const driver = await openDriver({
      store,
      runner: { start: () => assert.fail('no attempt starts'), progress: () => undefined },
      recipes,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      effects:
        comments === undefined
          ? effects
          : combineEffects(
              effects,
              statusEffects({ brewery, comments, recipes, clock: () => now }),
            ),
      report: (notice) => notices.push(notice),
    });
    drivers.push(driver);
    return driver;
  };
  const open = (host: PreExistingHost, comments?: StatusComments): Promise<Driver> =>
    drive(preExistingIssueEffects({ host, brewery, recipes }), comments);
  const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = log.issue(
      command,
      'kind' in command && command.kind === 'order' ? orderedAt : now,
    );
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  /** The scheduled attempt of `stepId`, started and ended with `ending`. */
  const run = (stepId: string, ending: Ending, batchId = '12-1'): void => {
    const attempts = log.state().batches.get(batchId)?.steps.get(stepId)?.attempts;
    const attempt = Math.max(...(attempts?.keys() ?? []));
    assert.equal(attempts?.get(attempt)?.phase, 'scheduled', `${stepId} is scheduled`);
    const ref = { batchId, stepId, attempt };
    const worktree = {
      repo: 'acme/web',
      path: `/w/${stepId}`,
      branch: stepId,
      commit: 'c'.repeat(40),
    };
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref, worktree }),
    });
    accept({ kind: 'finish', ...ref, ending });
  };
  /**
   * Batch 12-1 of the Brewery issue #12 brewed on tap: the Taster's first round finds `findings`,
   * implement answers with `dispositions`, and the second round approves.
   */
  const onTap = (findings: TastingFinding[], dispositions: Disposition[]): void => {
    accept({ kind: 'order', batchId: '12-1', order: { issue: 12 } });
    accept({ kind: 'route', batchId: '12-1', recipe: 'lined', reason: 'label', source: 'label' });
    run('implement', done());
    run('taste', blocked(findings));
    run('implement', done(dispositions));
    run('taste', approved);
    assert.equal(log.state().batches.get('12-1')?.lane.kind, 'on_tap');
  };
  /** Whether the status comment showed the end of batch 12-1, as the store folds it now. */
  const shown = (): boolean | undefined =>
    createCommandLog({ store, recipes }).state().batches.get('12-1')?.endShown;
  const ended = (state: 'merged' | 'closed'): void =>
    accept({
      kind: 'record',
      event: eventBuilders['pull_request.ended']({ batchId: '12-1', pullRequest: web, state }),
    });

  it('opens one Brewery issue with the finding and the label once the pull request merged', async () => {
    onTap([made, old], [fixedIt, leftAsIt]);
    const brewery = breweryInMemory();
    const driver = await open(brewery.host);
    await driver.tick();
    assert.equal(brewery.issues.length, 0, 'none while the pull request is open');
    ended('merged');
    await driver.tick();
    assert.equal(brewery.issues.length, 1);
    const [issue] = brewery.issues;
    assert.equal(issue?.title, 'Pre-existing: diff/security, minor in src/old.ts:9');
    assert.deepStrictEqual(issue?.labels, [PRE_EXISTING]);
    assert.ok(brewery.labels.includes(PRE_EXISTING), 'the label is made before the issue');
    const body = issue?.body ?? '';
    assert.match(body, /The retry loop sleeps without a jitter/);
    assert.match(body, /The loop is on main as it was/);
    assert.match(body, /acme\/web#31/);
    assert.match(body, /#12\b/);
    assert.doesNotMatch(body, /The flag is read twice/, 'a fixed finding opens none');
    const key = effectKey.encode({ batchId: '12-1', effect: 'pre-existing.taste.1.2' });
    assert.ok(body.includes(effectMarker(key)), 'the body carries its key');
    assert.deepStrictEqual(
      store.findEffect({ batchId: '12-1', effect: 'pre-existing.taste.1.2' }),
      {
        result: { number: 40, id: 4000 },
      },
    );
    assert.deepStrictEqual(notices, []);
  });

  it('gives the search for its issue the time the batch was ordered', async () => {
    onTap([old], [leftAsIt]);
    ended('merged');
    const searched: (string | undefined)[] = [];
    const driver = await open({
      ...breweryInMemory().host,
      findIssue: async (_marker, _signal, orderedAt) => {
        searched.push(orderedAt);
        return undefined;
      },
    });
    await driver.tick();
    assert.deepStrictEqual(searched, [orderedAt.toISOString()]);
  });

  it('opens none when the pull request closed without merging', async () => {
    onTap([old], [leftAsIt]);
    ended('closed');
    const brewery = breweryInMemory();
    const driver = await open(brewery.host);
    await driver.tick();
    assert.equal(brewery.issues.length, 0);
    assert.equal(
      store.findEffect({ batchId: '12-1', effect: 'pre-existing.taste.1.1' }),
      undefined,
    );
  });

  it('finds an issue whose answer was lost and opens it no second time', async () => {
    onTap([old], [leftAsIt]);
    ended('merged');
    const brewery = breweryInMemory(1);
    const driver = await open(brewery.host);
    await driver.tick();
    await driver.tick();
    assert.equal(brewery.issues.length, 1);
    assert.deepStrictEqual(
      store.findEffect({ batchId: '12-1', effect: 'pre-existing.taste.1.1' }),
      {
        result: { number: 40, id: 4000 },
      },
    );
  });

  it('leaves a secret out of the issue and shows Markdown and mentions as text', async () => {
    const token = `ghp_${'a1B2'.repeat(9)}`;
    onTap(
      [{ ...old, why: `Ping @alice about <b>this</b> loop` }],
      [{ ...leftAsIt, why: `The token ${token} was there` }],
    );
    ended('merged');
    const brewery = breweryInMemory();
    const driver = await open(brewery.host);
    await driver.tick();
    const body = brewery.issues[0]?.body ?? '';
    assert.doesNotMatch(body, /ghp_/);
    assert.match(body, /\\\[left out: a text of step implement that looks like a secret\\\]/);
    assert.match(body, /Ping &#64;alice about &lt;b&gt;this&lt;\/b&gt; loop/);
  });

  it('opens none for a batch whose status comment showed its end before this record', async () => {
    onTap([old], [leftAsIt]);
    ended('merged');
    const { comments, latest } = commentsInMemory();
    const quiet = breweryInMemory();
    // A driver that kept no such record: the comment shows the end, and nothing opens the issue.
    const status = await openDriver({
      store,
      runner: { start: () => assert.fail('no attempt starts'), progress: () => undefined },
      recipes,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      effects: statusEffects({ brewery, comments, recipes, clock: () => now }),
      report: (notice) => notices.push(notice),
    });
    await status.tick();
    status.close();
    assert.deepStrictEqual(notices, []);
    assert.equal(shown(), true, 'the end is shown');
    assert.match(latest(), /batch `12-1`/);
    const driver = await open(quiet.host);
    await driver.tick();
    assert.equal(quiet.issues.length, 0);
  });

  it('opens none for a batch whose end was shown, after a mark and its recovery cleared the flag', async () => {
    onTap([old], [leftAsIt]);
    ended('merged');
    const { comments } = commentsInMemory();
    const status = await openDriver({
      store,
      runner: { start: () => assert.fail('no attempt starts'), progress: () => undefined },
      recipes,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      effects: statusEffects({ brewery, comments, recipes, clock: () => now }),
      report: (notice) => notices.push(notice),
    });
    await status.tick();
    status.close();
    assert.equal(shown(), true, 'the end is shown');
    const since = now.toISOString();
    const failing = eventBuilders['batch.failing']({
      batchId: '12-1',
      pass: 'effects',
      summary: 'down',
      since,
    });
    // What a driver records of a batch whose passes kept failing, and of its recovery.
    store.withTransaction((tx) => {
      tx.append(failing);
      tx.append(eventBuilders['batch.recovered']({ batchId: '12-1' }));
    });
    assert.notEqual(shown(), true, 'the mark took the flag away');
    const quiet = breweryInMemory();
    const driver = await open(quiet.host);
    await driver.tick();
    assert.equal(quiet.issues.length, 0);
  });

  it('cuts a long title at 200 characters, never inside one', async () => {
    // The place puts a character of two UTF-16 units across the 200th unit of the title.
    const prefix = 'Pre-existing: diff/security, minor in ';
    // Short words, since one long run of letters looks like a secret and is left out whole.
    const words = 'one-two '.repeat(40).slice(0, 199 - prefix.length - 'src/'.length);
    const file = `src/${words}${String.fromCodePoint(0x1f600)}${' three'.repeat(8)}.ts`;
    onTap([{ ...old, file }], [{ ...leftAsIt, file }]);
    ended('merged');
    const brewery = breweryInMemory();
    const driver = await open(brewery.host);
    await driver.tick();
    const title = brewery.issues[0]?.title ?? '';
    assert.equal(title, [...`${prefix}${file}:9`].slice(0, 200).join(''));
  });

  it('titles the issue with the place as it is, not escaped as Markdown', async () => {
    onTap([{ ...old, file: 'src/__init__.py' }], [{ ...leftAsIt, file: 'src/__init__.py' }]);
    ended('merged');
    const brewery = breweryInMemory();
    const driver = await open(brewery.host);
    await driver.tick();
    assert.equal(
      brewery.issues[0]?.title,
      'Pre-existing: diff/security, minor in src/__init__.py:9',
    );
  });

  it('collapses a run of whitespace in an issue title to one space', async () => {
    // A finding's file holds no CR or LF, so its blank line is made of two line separators. An
    // approval keeps the file as written; a round that asked for changes records it flattened.
    const file = 'src/two  spaces\t\ttabs\u2028\u2028blank.ts';
    ordered('lined');
    run('implement', done());
    run('taste', approvedWith([{ ...old, file }]));
    const [issue] = await opened();
    assert.equal(
      issue?.title,
      'Pre-existing: diff/security, minor in src/two spaces tabs blank.ts:9',
    );
  });

  it('says the intake does not order the issue, and promises no brew from a label', async () => {
    onTap([old], [leftAsIt]);
    ended('merged');
    const brewery = breweryInMemory();
    const driver = await open(brewery.host);
    await driver.tick();
    const body = brewery.issues[0]?.body ?? '';
    assert.match(body, /\nIt has no recipe label, so the intake does not order it\.\n/);
    assert.doesNotMatch(body, /brews once/);
  });

  /** Batch 12-1 ordered with `recipe`. */
  const ordered = (recipe: string): void => {
    accept({ kind: 'order', batchId: '12-1', order: { issue: 12 } });
    accept({ kind: 'route', batchId: '12-1', recipe, reason: 'label', source: 'label' });
  };
  /** The issues opened for batch 12-1 once its pull request merged, and the ledger's keys. */
  const opened = async (pullRequests: readonly string[] = [web]) => {
    for (const pullRequest of pullRequests) {
      const event = eventBuilders['pull_request.ended']({
        batchId: '12-1',
        pullRequest,
        state: 'merged',
      });
      accept({ kind: 'record', event });
    }
    const brewery = breweryInMemory();
    const driver = await open(brewery.host);
    await driver.tick();
    return brewery.issues;
  };
  const other: TastingFinding = { ...old, file: 'src/other.ts', why: 'Another old defect' };
  const leftOther: Disposition = { ...leftAsIt, file: 'src/other.ts' };

  it('opens one issue each for findings at the first place of two rounds: regression test', async () => {
    ordered('twice');
    run('implement', done());
    run('taste', blocked([old]));
    run('implement', done([leftAsIt]));
    run('taste', blocked([other]));
    run('implement', done([leftOther]));
    run('taste', approved);
    assert.equal((await opened()).length, 2);
    for (const effect of ['pre-existing.taste.1.1', 'pre-existing.taste.2.1']) {
      assert.ok(store.findEffect({ batchId: '12-1', effect }), effect);
    }
  });

  it('opens one issue each for findings at the first place of two Tasters: regression test', async () => {
    ordered('pair');
    run('implement', done());
    run('taste', blocked([old]));
    run('implement', done([leftAsIt]));
    run('taste', approved);
    run('audit', blocked([other]));
    run('implement', done([leftOther]));
    run('taste', approved);
    run('audit', approved);
    assert.equal((await opened()).length, 2);
    for (const effect of ['pre-existing.taste.1.1', 'pre-existing.audit.1.1']) {
      assert.ok(store.findEffect({ batchId: '12-1', effect }), effect);
    }
  });

  it('opens none while one of two pull requests closed without merging: regression test', async () => {
    ordered('both');
    run('implement', done());
    run('taste', blocked([old]));
    run('implement', done([leftAsIt]));
    run('taste', approved);
    const event = eventBuilders['pull_request.ended']({
      batchId: '12-1',
      pullRequest: lib,
      state: 'closed',
    });
    accept({ kind: 'record', event });
    assert.equal((await opened([web])).length, 0);
  });

  it('opens none for a batch on tap with no pull request: regression test', async () => {
    ordered('none');
    run('implement', done());
    run('taste', blocked([old]));
    run('implement', done([leftAsIt]));
    run('taste', approved);
    assert.equal(log.state().batches.get('12-1')?.lane.kind, 'on_tap');
    assert.equal((await opened([])).length, 0);
  });

  it("leaves a secret in a finding's place out of the title: regression test", async () => {
    const file = `src/ghp_${'a1B2'.repeat(9)}.ts`;
    onTap([{ ...old, file }], [{ ...leftAsIt, file }]);
    const [issue] = await opened();
    assert.equal(
      issue?.title,
      'Pre-existing: diff/security, minor in [left out: a text of step taste that looks like a secret]',
    );
  });

  /**
   * The body's line that says who found the finding of the lens `lens`, in the issue opened: the
   * step reads through the security lens, so the finding is a security one whatever lens it names.
   */
  const foundByLine = async (lens: string): Promise<string | undefined> => {
    ordered('secured');
    run('implement', done());
    run('taste', blocked([{ ...old, lens }]));
    run('implement', done([leftAsIt]));
    run('taste', approved);
    const [issue] = await opened();
    return issue?.body.split('\n').find((line) => line.startsWith('- Found by '));
  };

  it("shows Markdown in a finding's lens as text in the body", async () => {
    assert.equal(
      await foundByLine('diff/old_code'),
      '- Found by `taste` in its attempt 1: diff/old\\_code, minor in src/old.ts:9',
    );
  });

  it("leaves a secret in a finding's lens out of the line that names it in the body", async () => {
    const leaked = ['ghp', 'a1b2'.repeat(9)].join('_');
    assert.equal(
      await foundByLine(`diff/${leaked}`),
      '- Found by `taste` in its attempt 1: \\[left out: a text of step taste that looks like a secret\\] in src/old.ts:9',
    );
  });

  it('opens the issue after open revisions of the status comment, and links it: regression test', async () => {
    onTap([old], [leftAsIt]);
    const brewery = breweryInMemory();
    const { comments, latest } = commentsInMemory();
    const driver = await open(brewery.host, comments);
    await driver.tick();
    const revision = store.findEffect({ batchId: '12-1', effect: 'status.1' });
    assert.equal(StatusRevision.parse(revision?.result).open, true, 'an open revision');
    assert.equal(brewery.issues.length, 0);
    ended('merged');
    await driver.tick();
    assert.equal(brewery.issues.length, 1);
    assert.match(latest(), /\*\*Filed\*\*\n- #40: /);
    assert.equal(shown(), true);
  });

  /** Asserts that the one line under Filed of `comment` links #40 and says nothing of it. */
  const assertOnlyOpened = (comment: string): void => {
    const filed = filedOf(comment);
    assert.equal(filed.length, 1, comment);
    assert.match(filed[0] ?? '', /^- #40\b.*Brewery/);
    assert.doesNotMatch(filed[0] ?? '', /src\/old\.ts|diff\/|minor|jitter|security/);
  };

  it('links each opened issue in the status comment', async () => {
    onTap([old], [leftAsIt]);
    ended('merged');
    const brewery = breweryInMemory();
    const { comments, latest } = commentsInMemory();
    const driver = await open(brewery.host, comments);
    await driver.tick();
    assert.equal(brewery.issues.length, 1);
    assertOnlyOpened(latest());
    assert.equal(shown(), true);
  });

  describe('a finding the Taster marked as there before the change on an approval that sent no round (#1434)', () => {
    /** Batch 12-1 on tap after a Taster approved at once with `findings`. */
    const approvedOnce = (findings: TastingFinding[]): void => {
      ordered('lined');
      run('implement', done());
      run('taste', approvedWith(findings));
      assert.equal(log.state().batches.get('12-1')?.lane.kind, 'on_tap');
    };

    it("opens its Brewery issue with the Taster's words once the pull request merged, and none before", async () => {
      approvedOnce([old]);
      const brewery = breweryInMemory();
      const driver = await open(brewery.host);
      await driver.tick();
      assert.equal(brewery.issues.length, 0, 'none while the pull request is open');
      ended('merged');
      await driver.tick();
      assert.equal(brewery.issues.length, 1);
      const [issue] = brewery.issues;
      assert.equal(issue?.title, 'Pre-existing: diff/security, minor in src/old.ts:9');
      assert.deepStrictEqual(issue?.labels, [PRE_EXISTING]);
      assert.ok(brewery.labels.includes(PRE_EXISTING), 'the label is made before the issue');
      const body = issue?.body ?? '';
      assert.match(body, /The retry loop sleeps without a jitter/);
      assert.match(body, /acme\/web#31/);
      assert.match(body, /#12\b/);
      const key = effectKey.encode({ batchId: '12-1', effect: 'pre-existing.taste.1.1' });
      assert.ok(body.includes(effectMarker(key)), 'the body carries its key');
      assert.deepStrictEqual(
        store.findEffect({ batchId: '12-1', effect: 'pre-existing.taste.1.1' }),
        { result: { number: 40, id: 4000 } },
      );
      assert.deepStrictEqual(notices, []);
    });

    it('opens one issue for the pre-existing finding and none for a minor one the change introduced beside it', async () => {
      const nit: TastingFinding = { ...made, severity: 'minor' };
      approvedOnce([nit, old]);
      const issues = await opened();
      assert.equal(issues.length, 1);
      assert.match(issues[0]?.title ?? '', /src\/old\.ts:9/);
      assert.doesNotMatch(issues[0]?.body ?? '', /The flag is read twice/);
      const key = { batchId: '12-1', effect: 'pre-existing.taste.1.2' };
      assert.ok(store.findEffect(key), 'keyed by its place among the round findings');
    });

    /** `count` findings there before the change, each at a place of its own. */
    const oldFindings = (count: number): TastingFinding[] =>
      Array.from({ length: count }, (_, at) => ({ ...old, file: `src/old${at + 1}.ts` }));

    it('opens ten issues for twelve marked findings, the ten the merge brief lists, and none for the last two (#1755)', async () => {
      approvedOnce(oldFindings(12));
      const issues = await opened();
      assert.equal(issues.length, 10);
      for (let at = 1; at <= 10; at++) {
        assert.ok(
          store.findEffect({ batchId: '12-1', effect: `pre-existing.taste.1.${at}` }),
          `finding ${at} is filed`,
        );
      }
      for (const at of [11, 12]) {
        assert.equal(
          store.findEffect({ batchId: '12-1', effect: `pre-existing.taste.1.${at}` }),
          undefined,
          `finding ${at} is not filed`,
        );
      }
      assert.equal(issues.filter(({ title }) => /src\/old1[12]\.ts/.test(title)).length, 0);
    });

    it('opens an issue for each of ten marked findings: regression test', async () => {
      approvedOnce(oldFindings(10));
      assert.equal((await opened()).length, 10);
    });

    it('opens none when the pull request closed without merging', async () => {
      approvedOnce([old]);
      ended('closed');
      const brewery = breweryInMemory();
      const driver = await open(brewery.host);
      await driver.tick();
      assert.equal(brewery.issues.length, 0);
    });

    it('opens it no second time on the next pass', async () => {
      approvedOnce([old]);
      ended('merged');
      const brewery = breweryInMemory();
      const driver = await open(brewery.host);
      await driver.tick();
      await driver.tick();
      assert.equal(brewery.issues.length, 1);
    });

    /** Batch 12-1 on tap after taste approved with `first`, audit asked for changes, and taste approved with `second`. */
    const approvedTwice = (first: TastingFinding[], second: TastingFinding[]): void => {
      ordered('pair');
      run('implement', done());
      run('taste', approvedWith(first));
      run('audit', blocked([made]));
      run('implement', done());
      run('taste', approvedWith(second));
      run('audit', approved);
      assert.equal(log.state().batches.get('12-1')?.lane.kind, 'on_tap');
    };

    it('opens the issue of a finding an earlier approving round marked when the next round approved with none, once', async () => {
      approvedTwice([old], []);
      ended('merged');
      const brewery = breweryInMemory();
      const driver = await open(brewery.host);
      await driver.tick();
      await driver.tick();
      assert.equal(brewery.issues.length, 1);
      assert.match(brewery.issues[0]?.body ?? '', /The retry loop sleeps without a jitter/);
      assert.match(brewery.issues[0]?.body ?? '', /#12\b/);
    });

    it('opens one issue for a finding both approving rounds marked, beside one only the first marked, on every pass', async () => {
      const other: TastingFinding = { ...old, file: 'src/other.ts', why: 'Another old defect' };
      approvedTwice([old, other], [old]);
      ended('merged');
      const brewery = breweryInMemory();
      const driver = await open(brewery.host);
      await driver.tick();
      await driver.tick();
      assert.equal(brewery.issues.length, 2);
      const bodies = brewery.issues.map(({ body }) => body).join('\n');
      assert.equal(bodies.match(/The retry loop sleeps without a jitter/g)?.length, 1);
    });

    it('is linked in the status comment as filed', async () => {
      approvedOnce([old]);
      ended('merged');
      const brewery = breweryInMemory();
      const { comments, latest } = commentsInMemory();
      const driver = await open(brewery.host, comments);
      await driver.tick();
      assert.equal(brewery.issues.length, 1);
      assertOnlyOpened(latest());
    });

    it("leaves a secret in the Taster's words out of the issue", async () => {
      const leaked = ['ghp', 'a1B2'.repeat(9)].join('_');
      approvedOnce([{ ...old, why: `The key ${leaked} was there` }]);
      const [issue] = await opened();
      assert.doesNotMatch(issue?.body ?? '', /ghp_/);
      assert.match(issue?.body ?? '', /left out: a text of step taste that looks like a secret/);
    });

    it('opens no issue for a minor finding the change introduced: regression test', async () => {
      approvedOnce([{ ...made, severity: 'minor' }]);
      assert.equal((await opened()).length, 0);
    });

    it("opens none when another Taster's route went back to implement and it answered the finding as fixed: regression test", async () => {
      ordered('pair');
      run('implement', done());
      run('taste', approvedWith([old]));
      run('audit', blocked([made]));
      run(
        'implement',
        done([fixedIt, { step: 'taste', file: 'src/old.ts', line: 9, disposition: 'fixed' }]),
      );
      run('taste', approved);
      run('audit', approved);
      assert.equal((await opened()).length, 0);
    });
  });

  describe('a round of a Taster that asked for changes with a finding there before the change (#1434)', () => {
    it('opens one issue when the brewer left the finding as pre-existing, as before: regression test', async () => {
      ordered('lined');
      run('implement', done());
      run('taste', blocked([made, old]));
      run('implement', done([fixedIt, leftAsIt]));
      run('taste', approved);
      const issues = await opened();
      assert.equal(issues.length, 1);
      assert.match(issues[0]?.body ?? '', /The loop is on main as it was/);
    });

    it("opens none when the brewer disposed of nothing at the finding, whatever the Taster's mark: regression test", async () => {
      ordered('lined');
      run('implement', done());
      run('taste', blocked([old]));
      run('implement', done());
      run('taste', approved);
      assert.equal((await opened()).length, 0);
    });

    it("opens none when the brewer's disposition is fixed, whatever the Taster's mark: regression test", async () => {
      ordered('lined');
      run('implement', done());
      run('taste', blocked([old]));
      run('implement', done([{ file: 'src/old.ts', line: 9, disposition: 'fixed' }]));
      run('taste', approved);
      assert.equal((await opened()).length, 0);
    });

    it("opens none when the brewer's disposition is dismissed, whatever the Taster's mark: regression test", async () => {
      ordered('lined');
      run('implement', done());
      run('taste', blocked([old]));
      const dismissed: Disposition = {
        file: 'src/old.ts',
        line: 9,
        disposition: 'dismissed',
        why: 'The loop is no defect',
      };
      run('implement', done([dismissed]));
      run('taste', approved);
      assert.equal((await opened()).length, 0);
    });
  });

  describe("a Finer's test findings", () => {
    const weak = {
      file: 'test/old.test.ts',
      line: 4,
      why: 'The assertion passes whatever the loop returns',
    };
    const stale = { file: 'test/other.test.ts', why: 'The name promises a case it never runs' };
    type TestFinding = { file: string; line?: number; why: string };
    /** A done Finer's end that changed nothing and reported `testFindings`. */
    const reported = (testFindings: readonly TestFinding[]): Ending => ({
      kind: 'succeeded',
      output: {
        status: 'done',
        summary: 'Fined',
        assumptions: [],
        unchanged: 'Already small',
        testFindings: testFindings.map((finding) => ({ ...finding })),
      },
    });
    /** Batch 12-1 on tap after implement and a Finer that reported `testFindings`. */
    const finedOnce = (testFindings: readonly TestFinding[]): void => {
      ordered('fined');
      run('implement', done());
      run('fine', reported(testFindings));
      assert.equal(log.state().batches.get('12-1')?.lane.kind, 'on_tap');
    };
    /** Batch 12-1 on tap after the Finer reported `first`, then `second` after a Taster's round. */
    const finedTwice = (first: TestFinding[], second: TestFinding[]): void => {
      ordered('refined');
      run('implement', done());
      run('fine', reported(first));
      run('taste', blocked([made]));
      run('implement', done([fixedIt]));
      run('fine', reported(second));
      run('taste', approved);
      assert.equal(log.state().batches.get('12-1')?.lane.kind, 'on_tap');
    };

    /**
     * Both filing effects, over a target and a Brewery of their own, on a driver, with the status
     * comment when `comments` is given.
     */
    const filing = async ({ comments, lost }: { comments?: StatusComments; lost?: Lost } = {}) => {
      const github = mutantsHost(lost === undefined ? {} : { lost });
      const inBrewery = breweryInMemory();
      const effects = combineEffects(
        preExistingIssueEffects({ host: inBrewery.host, brewery, recipes }),
        mutantsCapEffects({ host: github.host, recipes, subOrderLines: 1500 }),
      );
      const driver = await drive(effects, comments);
      /** The bodies of the target's issues. */
      const bodies = (): string[] => github.issues().map(({ body }) => body ?? '');
      return { driver, github, inBrewery, bodies };
    };
    /** The items and body of the one leftovers issue once the pull request merged. */
    const filed = async () => {
      ended('merged');
      const { driver, bodies, inBrewery } = await filing();
      await driver.tick();
      assert.equal(bodies().length, 1);
      const [body = ''] = bodies();
      return { body, items: itemsOf(body), inBrewery };
    };

    it('lists each in the leftovers issue once the pull request merged, and nothing before', async () => {
      finedOnce([weak, stale]);
      const { driver, bodies, inBrewery } = await filing();
      await driver.tick();
      assert.deepStrictEqual(bodies(), [], 'none while the pull request is open');
      ended('merged');
      await driver.tick();
      await driver.tick();
      assert.equal(bodies().length, 1);
      const [body = ''] = bodies();
      const [first = '', second = '', ...more] = itemsOf(body);
      assert.deepStrictEqual(more, []);
      for (const part of [/test\/old\.test\.ts:4/, /fine/, /passes whatever the loop returns/]) {
        assert.match(first, part);
      }
      assert.match(second, /test\/other\.test\.ts/);
      assert.match(second, /The name promises a case it never runs/);
      assert.match(body, /Already wrong/);
      assert.match(body, /acme\/web#31/);
      assert.doesNotMatch(`${first}${second}`, /Taster/, 'no Taster found it');
      assert.deepStrictEqual(inBrewery.issues, []);
      assert.deepStrictEqual(notices, []);
    });

    it('finds the issue of a test finding whose answer was lost, and opens no second', async () => {
      finedOnce([weak]);
      ended('merged');
      const { driver, bodies } = await filing({ lost: { issue: true } });
      await driver.tick();
      await driver.tick();
      await driver.tick();
      assert.equal(bodies().length, 1);
      assert.equal(itemsOf(bodies()[0] ?? '').length, 1);
    });

    it('opens none for a test finding when the pull request closed without merging: regression test', async () => {
      finedOnce([weak]);
      ended('closed');
      const { driver, bodies, inBrewery } = await filing();
      await driver.tick();
      assert.deepStrictEqual(bodies(), []);
      assert.deepStrictEqual(inBrewery.issues, []);
    });

    it("files those of the Finer's latest done attempt, not those of an earlier one", async () => {
      const kept = { ...stale, why: 'The fake answers what no tool does' };
      finedTwice([weak, stale], [kept]);
      const { items } = await filed();
      assert.equal(items.length, 1);
      assert.match(items[0] ?? '', /The fake answers what no tool does/);
    });

    it("opens none of an earlier attempt's when the latest done one reports none: regression test", async () => {
      finedTwice([weak], []);
      ended('merged');
      const { driver, bodies, inBrewery } = await filing();
      await driver.tick();
      assert.deepStrictEqual(bodies(), []);
      assert.deepStrictEqual(inBrewery.issues, []);
    });

    it('puts the test findings of an attempt in one section, under one key', async () => {
      finedTwice([], [weak, stale]);
      const { body, items } = await filed();
      assert.equal(items.length, 2);
      assert.equal(body.split('### Batch `12-1`').length - 1, 1, body);
      // The issue's own marker and the section's.
      assert.equal(body.match(/<!-- foedrum:/g)?.length, 2, body);
    });

    it('files each of twelve, past the ten the merge brief lists of a Taster', async () => {
      const twelve = Array.from({ length: 12 }, (_, at) => ({
        ...weak,
        file: `test/case${at + 1}.test.ts`,
      }));
      finedOnce(twelve);
      const { items } = await filed();
      assert.deepStrictEqual(
        items.map((item) => /test\/case\d+\.test\.ts/.exec(item)?.[0]),
        twelve.map(({ file }) => file),
      );
    });

    it('lists one beside the Brewery issue of a security finding the Taster marked', async () => {
      ordered('refined');
      run('implement', done());
      run('fine', reported([weak]));
      run('taste', approvedWith([old]));
      const { items, inBrewery } = await filed();
      assert.equal(items.length, 1);
      assert.match(items[0] ?? '', /test\/old\.test\.ts:4/);
      assert.equal(inBrewery.issues.length, 1);
      assert.match(inBrewery.issues[0]?.title ?? '', /src\/old\.ts:9/);
    });

    it('leaves a secret in its why out of the item', async () => {
      const leaked = ['ghp', 'a1B2'.repeat(9)].join('_');
      finedOnce([{ ...weak, why: `The key ${leaked} is in the fixture` }]);
      const { body } = await filed();
      assert.doesNotMatch(body, /ghp_/);
      assert.match(body, /left out: a text of step fine that looks like a secret/);
    });

    it('leaves a secret in its file out of the item', async () => {
      const file = `test/${['ghp', 'a1B2'.repeat(9)].join('_')}.ts`;
      finedOnce([{ ...weak, file }]);
      const { body } = await filed();
      assert.match(body, /left out: a text of step fine that looks like a secret/);
      assert.doesNotMatch(body, /ghp_/);
    });

    it('shows Markdown and mentions in its why and its file as text', async () => {
      const file = 'test/<i>.test.ts';
      finedOnce([{ file, why: 'Ping @alice about <b>this</b> test' }]);
      const { body } = await filed();
      assert.match(body, /Ping &#64;alice about &lt;b&gt;this&lt;\/b&gt; test/);
      assert.match(body, /test\/&lt;i&gt;/);
      assert.doesNotMatch(body, /@alice|<b>|<i>/);
    });

    it("cuts a why longer than GitHub's longest body", async () => {
      finedOnce([{ ...weak, why: 'long words '.repeat(10_000) }]);
      const { body } = await filed();
      assert.match(body, /long words long words/);
      assert.ok(body.length < 65_536, String(body.length));
    });

    it('cuts a why of 2,001 characters to 2,000, the last an ellipsis', async () => {
      // Words, since one long run of a letter is left out as a secret.
      const why = `${'word '.repeat(400)}x`;
      assert.equal(why.length, 2_001);
      finedOnce([{ ...weak, why }]);
      const { items } = await filed();
      assert.ok(items[0]?.includes(`${why.slice(0, 1_999)}…`), items[0]);
      assert.ok(!items[0]?.includes(why), items[0]);
    });

    it('cuts a long file at 200 characters in its item', async () => {
      finedOnce([{ ...weak, file: `test/${'one-two '.repeat(60)}.ts` }]);
      const { items } = await filed();
      assert.match(items[0] ?? '', /test\/one-two one-two/);
      // 26 of them are 208 characters.
      assert.ok(!items[0]?.includes('one-two '.repeat(26)), items[0]);
    });

    it('is linked in the status comment as filed, which then shows the end', async () => {
      finedOnce([weak]);
      ended('merged');
      const { comments, latest } = commentsInMemory();
      const { driver, github } = await filing({ comments });
      await driver.tick();
      await driver.tick();
      const [issue] = github.issues();
      assert.ok(issue);
      const lines = filedOf(latest());
      assert.equal(lines.length, 1, latest());
      assert.match(lines[0] ?? '', new RegExp(`acme/web#${issue.number}\\b.*\\b1 item\\b`));
      assert.equal(shown(), true);
    });

    it('says in its item that it is a test finding, and nothing of before the change', async () => {
      finedOnce([weak]);
      const { items } = await filed();
      assert.match(items[0] ?? '', /test finding/);
      assert.doesNotMatch(items[0] ?? '', /before the change/);
    });

    it("is counted with a Taster's finding on the one Filed line of the status comment", async () => {
      ordered('refined');
      run('implement', done());
      run('fine', reported([weak]));
      run('taste', approvedWith([{ ...old, lens: 'diff/correctness' }]));
      ended('merged');
      const { comments, latest } = commentsInMemory();
      const { driver } = await filing({ comments });
      await driver.tick();
      await driver.tick();
      const lines = filedOf(latest());
      assert.equal(lines.length, 1, latest());
      assert.match(lines[0] ?? '', /\b2 items\b/);
      assert.doesNotMatch(lines[0] ?? '', /old\.test\.ts|src\/old\.ts/);
    });

    it("files a step's Taster finding before its test finding", async () => {
      ordered('sentBack');
      run('implement', done());
      run('fine', blocked([{ ...old, lens: 'diff/correctness' }]));
      run('implement', done([leftAsIt]));
      run('fine', reported([weak]));
      const { items } = await filed();
      assert.deepStrictEqual(
        items.map((item) => /src\/old\.ts:9|test\/old\.test\.ts:4/.exec(item)?.[0]),
        ['src/old.ts:9', 'test/old.test.ts:4'],
      );
    });

    it('says on a Filed line that an issue opened in the Brewery, never what it is', () => {
      finedOnce([weak]);
      const batch = log.state().batches.get('12-1');
      assert.ok(batch);
      const opened = [{ number: 40, stepId: 'fine', what: 'minor in src/old.ts:9, a jitter' }];
      assertOnlyOpened(statusCommentOf(batch, { filed: opened }));
    });
  });

  it('keeps the status comment open until the issue it links is opened', async () => {
    onTap([old], [leftAsIt]);
    ended('merged');
    const brewery = breweryInMemory();
    let down = true;
    const failing: PreExistingHost = {
      ...brewery.host,
      openIssue: async (...args) => {
        if (down) throw new Error('GitHub is down');
        return brewery.host.openIssue(...args);
      },
    };
    const { comments, latest } = commentsInMemory();
    const driver = await open(failing, comments);
    await driver.tick();
    assert.equal(brewery.issues.length, 0);
    assert.equal(notices.length, 1, 'the open failed');
    assert.notEqual(shown(), true, 'the end is not shown without the link');
    down = false;
    await driver.tick();
    assert.equal(brewery.issues.length, 1);
    assert.match(latest(), /\*\*Filed\*\*\n- #40: /);
    assert.equal(shown(), true);
  });
});
