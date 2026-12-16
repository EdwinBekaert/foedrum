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

// The tip is built at run time; the findings file's folder names its first 12 characters, since the
// Brewery's push reads a full sha as a key.
const SHORT_TIP = 'abcdef012345';
const TIP = [SHORT_TIP, '6789'.repeat(7)].join('');
const AUDIT_COMMIT = '6'.repeat(40);

const finding = {
  file: 'src/wait.ts',
  line: 13,
  severity: 'major',
  what: 'WHAT-wired a wait with no deadline',
  example: 'a peer that never answers holds the batch for ever',
  confidence: 0.8,
};

describe('wireDriver: the stocktake recipe (#1888)', () => {
  const f = serveFixture();

  /** The stocktake of issue 12 driven for twelve ticks, with the Brewery's clone or without it. */
  const stocktaken = async (clone: boolean) => {
    const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    const setup = { ...f.setup, recipes: loaded.recipes, brewers: loaded.brewers };
    const store = openSqliteEventStore(':memory:');
    const log = createCommandLog({ store, recipes: loaded.recipes });
    log.issue({ kind: 'order', batchId: '12-1', order: { issue: 12 } }, t0);
    const route = { kind: 'route', batchId: '12-1', recipe: 'stocktake', reason: 'label' } as const;
    assert.equal(log.issue({ ...route, source: 'label' }, t0).kind, 'accepted');

    // The order is the body of the Brewery issue: the one repository and the one lens it names.
    const api = fakeGitHubApi({
      login: 'ann',
      issues: {
        'acme/brewery': [
          {
            number: 12,
            labels: ['recipe:stocktake'],
            author: 'ann',
            title: 'Take stock of web',
            body: 'acme/web\nlenses: security\n',
          },
        ],
      },
    });
    const manager = fakeWorktrees({ root: join(f.dir.path, 'attempts'), baseTip: () => TIP });
    const runner: BrewerRunner = {
      start: ({ ref }) => {
        const findings =
          ref.stepId === 'refute'
            ? [{ ...finding, refuted: false, reason: 'nothing rules it out' }]
            : [finding];
        const output = { status: 'done', summary: 'Done', assumptions: [], findings };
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
    const worktree: LearningWorktree = {
      open: async (branch) => `/audits/${branch}`,
      write: async (_path, files) => {
        written.push(...files);
      },
      commit: async (_path, message) => {
        messages.push(message);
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
      { takes: () => true, say: () => {}, report: () => {} },
    );
    for (let tick = 0; tick < 12; tick++) {
      await driver.tick();
      await driver.applyEffects();
    }
    const read = manager.calls.flatMap((call: WorktreeCall) =>
      call.kind === 'fromCommit' ? [`${call.ref.stepId} ${call.sha}`] : [],
    );
    return { driver, api, read, pushed, written };
  };

  it('reads the order from the Brewery issue, reads the recorded commit, and reports on the issue and in foedrum/audits', async () => {
    const { driver, api, read, pushed, written } = await stocktaken(true);
    const lane = driver.state().batches.get('12-1')?.lane;
    assert.equal(lane?.kind, 'on_tap', JSON.stringify(lane));
    // The one lens of the order, then the sceptic, each at the commit the batch recorded.
    assert.deepEqual(read, [`security ${TIP}`, `refute ${TIP}`]);
    assert.deepEqual(pushed, [`${AUDIT_COMMIT} ${AUDITS_BRANCH}`]);
    assert.deepEqual(
      written.map(({ path }) => path),
      [`acme.web-${SHORT_TIP}/findings.json`],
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
    const lane = driver.state().batches.get('12-1')?.lane;
    assert.equal(lane?.kind, 'on_tap', JSON.stringify(lane));
    assert.deepEqual([pushed, written], [[], []]);
    const comments = api.comments.get('acme/brewery#12') ?? [];
    const report = comments.filter(({ body }) => body.includes('Stocktake of `acme/web`'));
    assert.equal(report.length, 1, comments.map(({ body }) => body).join('\n---\n'));
    assert.match(report[0]?.body ?? '', /WHAT-wired/);
    assert.match(report[0]?.body ?? '', /findings file is not written/);
    assert.doesNotMatch(report[0]?.body ?? '', /findings\.json/);
  });
});
