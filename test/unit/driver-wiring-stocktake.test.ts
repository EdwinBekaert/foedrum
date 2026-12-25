// A stocktake batch driven through wireDriver (#1888): the driver wiring reads the order from the
// Brewery issue's body, every attempt reads the repository at the commit the batch recorded, and the
// report is committed to the Brewery's foedrum/audits and commented on the Brewery issue, which are
// the factory's own wiring; where the shell gives no clone of the Brewery, the report is the
// comment alone and nothing is pushed. No process starts: fake worktrees, a fake push and a fake
// code host.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { wireDriver } from '../../src/cli/driver-wiring.ts';
import type { ServeShell } from '../../src/cli/serve.ts';
import type { BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { ChangedFile } from '../../src/engine/learning-changes.ts';
import type { LearningWorktree } from '../../src/engine/learning-pull-requests.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { AUDITS_BRANCH } from '../../src/engine/stocktake.ts';
import { auditsScan } from '../helpers/fake-audits-scan.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { fakeWorktrees, type WorktreeCall } from '../helpers/fake-worktrees.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

// The tip is built at run time; the findings file names its first 12 characters, since the
// Brewery's push reads a full sha as a key.
const SHORT_TIP = 'abcdef012345';
const TIP = [SHORT_TIP, '6789'.repeat(7)].join('');
const AUDIT_COMMIT = '6'.repeat(40);
// The commit the last stocktake of the repository read, as its findings file names it and as the
// repository's clone resolves it.
const SHORT_EARLIER = '0123456789ab';
const EARLIER = [SHORT_EARLIER, 'cdef'.repeat(7)].join('');
const FILE = 'acme.web/findings.json';

const finding = {
  file: 'src/wait.ts',
  line: 13,
  severity: 'major',
  what: 'WHAT-wired a wait with no deadline',
  example: 'a peer that never answers holds the batch for ever',
  confidence: 0.8,
};

/** An open finding of the last stocktake, as its findings file holds it. */
const earlierFinding = {
  ...finding,
  recipe: 'stocktake',
  step: 'security',
  lens: 'diff/security',
  file: 'src/old.ts',
  line: 40,
  what: 'WHAT-earlier a lock held across a call',
  refuted: false,
  fixed: false,
  reason: 'nothing rules it out',
};

/** What a recheck is given and what the Stocktaker and the sceptic say of the earlier findings. */
interface Recheck {
  /** The text of the findings file the audits branch holds for the repository. */
  earlier?: string;
  claims?: Record<string, string | number>[];
  answers?: Record<string, string | number | boolean>[];
}

const lastFile = (findings: readonly object[] = [earlierFinding]): string =>
  JSON.stringify({
    repo: 'acme/web',
    recipes: { stocktake: { commit: SHORT_EARLIER, lenses: ['diff/security'] } },
    findings,
  });

describe('wireDriver: the stocktake recipe (#1888)', () => {
  const f = serveFixture();

  /**
   * The driver with the stocktake of issue 12 ordered, with the Brewery's clone or without it.
   * `order` orders another one, `change` has serve take over changed files, and each commit in the
   * Brewery's clone waits for `committing`.
   */
  const wired = async (
    clone: boolean,
    recheck: Recheck = {},
    committing: () => Promise<void> = async () => {},
  ) => {
    const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    const setup = { ...f.setup, recipes: loaded.recipes, brewers: loaded.brewers };
    let current = setup;
    const store = openSqliteEventStore(':memory:');
    const log = createCommandLog({ store, recipes: loaded.recipes });
    const order = (issue: number): void => {
      const batchId = `${issue}-1`;
      log.issue({ kind: 'order', batchId, order: { issue } }, t0);
      const route = { kind: 'route', batchId, recipe: 'stocktake', reason: 'label' } as const;
      assert.equal(log.issue({ ...route, source: 'label' }, t0).kind, 'accepted');
    };
    order(12);

    // The order is the body of the Brewery issue: the one repository and the one lens it names.
    const api = fakeGitHubApi({
      login: 'ann',
      issues: {
        'acme/brewery': [12, 13].map((number) => ({
          number,
          labels: ['recipe:stocktake'],
          author: 'ann',
          title: 'Take stock of web',
          body: 'acme/web\nlenses: security\n',
        })),
      },
    });
    const manager = fakeWorktrees({
      root: join(f.dir.path, 'attempts'),
      baseTip: () => TIP,
      resolveCommit: (name) => (name === SHORT_EARLIER ? EARLIER : undefined),
    });
    const runner: BrewerRunner = {
      start: ({ ref }) => {
        const refuting = ref.stepId === 'refute';
        const findings = refuting
          ? [{ ...finding, refuted: false, reason: 'nothing rules it out' }]
          : [finding];
        const rechecks = refuting ? recheck.answers : recheck.claims;
        const output = {
          status: 'done',
          summary: 'Done',
          assumptions: [],
          findings,
          ...(rechecks === undefined ? {} : { earlier: rechecks }),
        };
        return {
          ended: Promise.resolve({ ending: { kind: 'succeeded', output } }),
          stop: () => {},
        };
      },
      progress: () => undefined,
    };
    const written: ChangedFile[] = [];
    const messages: string[] = [];
    const pushed: string[] = [];
    const opened: string[] = [];
    const reads: { path: string; file: string }[] = [];
    const worktree: LearningWorktree = {
      open: async (branch) => {
        opened.push(branch);
        return `/audits/${branch}`;
      },
      write: async (_path, files) => {
        written.push(...files);
      },
      read: async (path, file) => {
        reads.push({ path, file });
        return file === FILE ? recheck.earlier : undefined;
      },
      commit: async (_path, message) => {
        messages.push(message);
        await committing();
        return AUDIT_COMMIT;
      },
    };
    const push = fakeBranchPush({
      // The Brewery's clone holds no commit of the repository read, so the scan reads a full sha in
      // the message, a path or the findings file as a long hexadecimal string, as the real scan does.
      secretScan: async (_from, to) =>
        auditsScan(
          to,
          messages.join('\n'),
          Object.fromEntries(written.map(({ path, text }) => [path, text])),
        ),
      push: async (commit, branch) => {
        pushed.push(`${commit} ${branch}`);
      },
    });
    const learning: Pick<ServeShell, 'learning'> = clone
      ? {
          learning: {
            brewery: () => ({ worktree, push, base: 'main' }),
            repository: () => ({ worktree, push }),
          },
        }
      : {};
    const shell = f.shell({
      fetch: api.fetch,
      openStore: () => store,
      worktrees: async () => manager,
      runner: () => runner,
      // What a pull request of the repository would push goes through the fixture's own push.
      push: () => push,
      ...learning,
    });
    const { driver } = await wireDriver(
      setup,
      shell,
      { lock: f.lock },
      { takes: () => true, say: () => {}, report: () => {}, live: () => current },
    );
    const change = (): void => {
      current = { ...current };
    };
    return { driver, api, pushed, written, opened, reads, manager, order, change };
  };

  /** The stocktake of issue 12 driven for sixteen ticks, with the Brewery's clone or without it. */
  const stocktaken = async (clone: boolean, recheck: Recheck = {}) => {
    const { order: _, change: _change, ...seen } = await wired(clone, recheck);
    for (let tick = 0; tick < 16; tick++) {
      await seen.driver.tick();
      await seen.driver.applyEffects();
    }
    const read = seen.manager.calls.flatMap((call: WorktreeCall) =>
      call.kind === 'fromCommit' ? [`${call.ref.stepId} ${call.sha}`] : [],
    );
    return { ...seen, read };
  };

  /** The findings of the one findings file the stocktake wrote, as the JSON it is. */
  const filedIn = (written: readonly ChangedFile[]) => {
    assert.equal(written.length, 1, JSON.stringify(written.map(({ path }) => path)));
    const parsed: unknown = JSON.parse(written[0]?.text ?? 'null');
    return parsed as {
      recipes?: { stocktake?: { commit: string } };
      findings: Record<string, unknown>[];
    };
  };

  /** What batch 12-1 is Stuck on, or the lane it is in when it is not Stuck. */
  const waiting = (driver: Awaited<ReturnType<typeof stocktaken>>['driver']): unknown => {
    const lane = driver.state().batches.get('12-1')?.lane;
    return lane?.kind === 'stuck' ? lane.reason : lane;
  };

  /** The report comment of the stocktake on the Brewery issue. */
  const commentOf = (api: Awaited<ReturnType<typeof stocktaken>>['api']): string => {
    const comments = api.comments.get('acme/brewery#12') ?? [];
    return comments.find(({ body }) => body.includes('Stocktake of `acme/web`'))?.body ?? '';
  };

  it('reads the order from the Brewery issue, reads the recorded commit, and reports on the issue and in foedrum/audits', async () => {
    const { driver, api, read, pushed, written } = await stocktaken(true);
    // The report is out before the walk-through: the batch then waits for the engineer's session,
    // which no serve opens, instead of ending or holding the report back.
    assert.deepEqual(waiting(driver), { kind: 'waiting_for_session', stepId: 'walk-through' });
    // The one lens of the order, then the sceptic, each at the commit the batch recorded.
    assert.deepEqual(read, [`security ${TIP}`, `refute ${TIP}`]);
    assert.deepEqual(pushed, [`${AUDIT_COMMIT} ${AUDITS_BRANCH}`]);
    assert.deepEqual(
      written.map(({ path }) => path),
      [FILE],
    );
    // A first stocktake of the repository has nothing to recheck: its finding is new, not fixed.
    const filed = filedIn(written);
    assert.equal(filed.recipes?.stocktake?.commit, SHORT_TIP);
    assert.deepEqual(
      filed.findings.map(({ what, fixed, refuted }) => [what, fixed, refuted]),
      [[finding.what, false, false]],
    );
    const comments = api.comments.get('acme/brewery#12') ?? [];
    const report = comments.filter(({ body }) => body.includes('Stocktake of `acme/web`'));
    assert.equal(report.length, 1, comments.map(({ body }) => body).join('\n---\n'));
    assert.match(report[0]?.body ?? '', /WHAT-wired/);
    // The comment is not scanned by the push: it names the commit in full.
    assert.ok((report[0]?.body ?? '').includes(TIP), report[0]?.body);
  });

  it('comments the report alone, saying the findings file is not written, where the shell gives no clone of the Brewery', async () => {
    const { driver, api, pushed, written } = await stocktaken(false);
    assert.deepEqual(waiting(driver), { kind: 'waiting_for_session', stepId: 'walk-through' });
    assert.deepEqual([pushed, written], [[], []]);
    const comments = api.comments.get('acme/brewery#12') ?? [];
    const report = comments.filter(({ body }) => body.includes('Stocktake of `acme/web`'));
    assert.equal(report.length, 1, comments.map(({ body }) => body).join('\n---\n'));
    assert.match(report[0]?.body ?? '', /WHAT-wired/);
    assert.match(report[0]?.body ?? '', /findings file is not written/);
    assert.doesNotMatch(report[0]?.body ?? '', /findings\.json/);
  });

  it('opens the audits worktree for no other stocktake while a report is committed in it, also after serve took over changed files', async () => {
    let finish = (): void => {};
    const finished = new Promise<void>((resolve) => (finish = resolve));
    let reach = (): void => {};
    const reached = new Promise<void>((resolve) => (reach = resolve));
    let committing = false;
    const { driver, opened, order, change } = await wired(true, {}, () => {
      committing = true;
      reach();
      return finished;
    });
    // The tick that commits ends only once the commit does.
    let ticked: Promise<void> = Promise.resolve();
    for (let tick = 0; tick < 16 && !committing; tick++) {
      ticked = driver.tick();
      await Promise.race([ticked, reached]);
    }
    assert.ok(committing, 'the report of 12-1 was never committed');
    change();
    order(13);
    const before = opened.length;
    // The start of 13-1 reads the last findings file, by the setup taken over since.
    const driven = driver.drive();
    for (let turn = 0; turn < 50; turn++) await new Promise((resolve) => setImmediate(resolve));
    const meanwhile = opened.length - before;
    finish();
    await Promise.all([ticked, driven]);
    assert.equal(meanwhile, 0, 'the worktree was opened again under the commit');
    assert.ok(opened.length > before, '13-1 never opened the worktree');
  });

  describe('rechecks the last stocktake of the repository (ADR 1881a)', () => {
    const claim = (more: Record<string, string | number> = {}) => ({
      id: 1,
      state: 'fixed',
      file: 'src/old.ts',
      line: 40,
      reason: 'CLAIM the lock is gone',
      ...more,
    });
    const answer = (fixed: boolean) => ({ id: 1, fixed, reason: `ANSWER-${fixed}` });
    const recheck = (
      claims: Record<string, string | number>[],
      answers: Record<string, string | number | boolean>[],
    ): Recheck => ({
      earlier: lastFile(),
      claims,
      answers,
    });
    /** The finding the file holds for the earlier one, and the one made now. */
    const settled = async (given: Recheck) => {
      const { written, api } = await stocktaken(true, given);
      const { findings } = filedIn(written);
      const old = findings.find(({ what }) => String(what).includes('WHAT-earlier'));
      const made = findings.find(({ what }) => String(what).includes('WHAT-wired'));
      assert.equal(findings.length, 2, JSON.stringify(findings));
      return { old, made, findings, comment: commentOf(api) };
    };

    it('reads the findings file from the audits branch for the recheck and again at the report, and the earlier commit in the repository’s clone once', async () => {
      const { reads, opened, manager } = await stocktaken(true, recheck([], []));
      assert.deepEqual(
        reads.map(({ file }) => file),
        [FILE, FILE],
      );
      assert.ok(opened.includes(AUDITS_BRANCH), opened.join(', '));
      assert.ok(reads.every(({ path }) => path === `/audits/${AUDITS_BRANCH}`));
      assert.deepEqual(manager.resolved, [SHORT_EARLIER]);
    });

    it('marks the earlier finding fixed when a Stocktaker found it fixed and the sceptic confirmed it, and keeps it, with the sceptic’s reason, before the new finding', async () => {
      const { old, made, findings, comment } = await settled(recheck([claim()], [answer(true)]));
      assert.equal(findings[0], old, 'the earlier finding comes first');
      assert.equal(old?.fixed, true);
      assert.equal(old?.refuted, false);
      assert.equal(old?.reason, 'ANSWER-true');
      assert.equal(made?.fixed, false);
      // A fixed finding no longer stands: the comment shows the new one only.
      assert.match(comment, /WHAT-wired/);
      assert.doesNotMatch(comment, /WHAT-earlier/);
    });

    it('keeps the new file and line of an earlier finding a Stocktaker found standing elsewhere', async () => {
      const standing = claim({ state: 'standing', file: 'src/moved/old.ts', line: 77 });
      const { old, comment } = await settled(recheck([standing], [answer(false)]));
      assert.equal(old?.file, 'src/moved/old.ts');
      assert.equal(old?.line, 77);
      assert.equal(old?.fixed, false);
      assert.equal(old?.what, earlierFinding.what);
      assert.equal(old?.lens, 'diff/security');
      assert.match(comment, /src\/moved\/old\.ts:77/);
    });

    it('leaves an earlier finding open, where it was, when the sceptic does not confirm a Stocktaker’s claim that it is fixed', async () => {
      const { old, comment } = await settled(recheck([claim()], [answer(false)]));
      assert.equal(old?.fixed, false);
      assert.deepEqual([old?.file, old?.line], ['src/old.ts', 40]);
      assert.match(comment, /WHAT-earlier/);
    });

    it('leaves an earlier finding open when the sceptic gave no answer to it', async () => {
      const { old, comment } = await settled(recheck([claim()], []));
      assert.equal(old?.fixed, false);
      assert.match(comment, /WHAT-earlier/);
    });

    it('leaves an earlier finding open when only the sceptic says it is fixed', async () => {
      const { old } = await settled(recheck([], [answer(true)]));
      assert.equal(old?.fixed, false);
    });

    it('leaves an earlier finding open when no Stocktaker or sceptic rechecked it at all', async () => {
      const { old, comment } = await settled({ earlier: lastFile() });
      assert.equal(old?.fixed, false);
      assert.deepEqual([old?.file, old?.line], ['src/old.ts', 40]);
      assert.match(comment, /WHAT-earlier/);
    });

    it('does not carry a finding the last stocktake refuted or found fixed into this one, and carries the one still open', async () => {
      const kept = [
        { ...earlierFinding, what: 'WHAT-earlier-refuted', refuted: true },
        earlierFinding,
        { ...earlierFinding, what: 'WHAT-earlier-fixed', fixed: true },
      ];
      const { written, manager } = await stocktaken(true, { earlier: lastFile(kept) });
      assert.deepEqual(manager.resolved, [SHORT_EARLIER]);
      assert.deepEqual(
        filedIn(written).findings.map(({ what }) => what),
        [earlierFinding.what, finding.what],
      );
    });

    it('writes no key of the earlier file into the findings file, and still pushes it', async () => {
      const key = ['ghp', 'D'.repeat(36)].join('_');
      const leaky = { ...earlierFinding, example: `the header carries ${key}` };
      const { written, pushed } = await stocktaken(true, { earlier: lastFile([leaky]) });
      const text = written[0]?.text ?? '';
      assert.ok(!text.includes(key), 'the key reached the findings file');
      assert.match(text, /WHAT-earlier/);
      assert.deepEqual(pushed, [`${AUDIT_COMMIT} ${AUDITS_BRANCH}`]);
    });

    it('comments the stocktake and writes no file, rechecking nothing, where the shell gives no clone of the Brewery', async () => {
      const { written, manager, driver } = await stocktaken(
        false,
        recheck([claim()], [answer(true)]),
      );
      assert.deepEqual(written, []);
      assert.deepEqual(manager.resolved, []);
      assert.deepEqual(waiting(driver), { kind: 'waiting_for_session', stepId: 'walk-through' });
    });
  });
});
