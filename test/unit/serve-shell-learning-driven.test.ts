// A repitch batch and a stocktake batch driven through wireDriver on the learning clones of serve's
// shell (#1906): the shell's own worktrees and pushes, over a fake git, so each step that writes to
// the Brewery or a repository reaches its push in the right clone. No process starts.

import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { formatRule } from '../../src/brewers/house-yeast.ts';
import { wireDriver } from '../../src/cli/driver-wiring.ts';
import { serveShell } from '../../src/cli/serve-shell.ts';
import type { BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { bottleBranch } from '../../src/engine/pull-request.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { AUDITS_BRANCH } from '../../src/engine/stocktake.ts';
import type { LearningProposal } from '../../src/schemas/learning-list.ts';
import { managedClonePath, remoteBranch } from '../../src/workspace/attempt-worktrees.ts';
import { answeredList, repitchOrdered } from '../helpers/answered-list.ts';
import type { Call } from '../helpers/attempt-worktrees.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';
import {
  COMMITTED,
  callsOf,
  type LearningGitOptions,
  learningGit,
  MAIN,
} from '../helpers/learning-git.ts';
import { cite, proposalOf, RULE_PLACE } from '../helpers/learning-store.ts';
import { clone } from '../helpers/serve-brewery.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

const REMOTE_TIP = 'e'.repeat(40);
// The tip is built at run time; the findings file's folder names its first 12 characters.
const SHORT_TIP = 'abcdef012345';
const TIP = [SHORT_TIP, '6789'.repeat(7)].join('');
const finding = {
  file: 'src/wait.ts',
  line: 13,
  severity: 'major',
  what: 'WHAT-wired a wait with no deadline',
  example: 'a peer that never answers holds the batch for ever',
  confidence: 0.8,
};

/** Every file below `folder`, by its path from it, without git's own `.git` file. */
const filesBelow = (folder: string): string[] =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name !== '.git')
    .map((entry) => join(entry.parentPath, entry.name).slice(folder.length + 1));

describe("wireDriver on serve's learning clones (#1906)", () => {
  const f = serveFixture();

  /** serve's own shell over a fake git, whose learning clones the driver is wired with. */
  const realLearning = (git: LearningGitOptions) => {
    const made = learningGit(git);
    const shell = serveShell(f.setup, {
      root: join(f.dir.path, 'brewery'),
      git: made.git,
      out: () => {},
      listen: () => {},
    });
    return {
      ...made,
      learning: shell.learning ?? assert.fail("serve's shell gives no learning clones"),
    };
  };
  const breweryClone = () => managedClonePath(f.dir.path, f.setup.brewery);

  /** The repitch of issue 12, answered with the numbers `accepted`, driven for eight ticks. */
  const repitched = async (
    proposals: LearningProposal[],
    accepted: number[],
    git: LearningGitOptions = {},
  ) => {
    const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    const writeStep =
      loaded.recipes.find('repitch')?.steps[3] ?? assert.fail('repitch has no 4th step');
    const setup = { ...f.setup, recipes: loaded.recipes, brewers: loaded.brewers };
    const store = openSqliteEventStore(':memory:');
    const batchId = '12-1';
    store.replay([
      ...repitchOrdered(batchId, 12),
      ...answeredList(batchId, 1, proposals, accepted),
      eventBuilders['step.scheduled']({ batchId, stepId: 'crop', attempt: 2 }),
      eventBuilders['step.started']({ batchId, stepId: 'crop', attempt: 2 }),
      eventBuilders['step.finished']({
        batchId,
        stepId: 'crop',
        attempt: 2,
        outcome: {
          kind: 'succeeded',
          output: { status: 'done', summary: 'Written', assumptions: [] },
        },
      }),
      eventBuilders['step.scheduled']({
        batchId,
        stepId: writeStep,
        attempt: 1,
        deadlineAt: '2026-10-17T13:00:00.000Z',
      }),
    ]);
    const { learning, calls, added } = realLearning(git);
    const shell = f.shell({ openStore: () => store, learning });
    const { driver } = await wireDriver(
      setup,
      shell,
      { lock: f.lock },
      { takes: () => true, say: () => {}, report: () => {} },
    );
    for (let tick = 0; tick < 8; tick++) {
      await driver.tick();
      await driver.applyEffects();
    }
    return { driver, setup, batchId, calls, added };
  };

  const ruleOf = (id: string) =>
    formatRule(
      {
        id,
        scope: { globs: ['src/**'] },
        kind: 'semantic',
        source: 'learning list 1-1',
        because: 'It broke once.',
        created: '2026-10-01',
        status: 'active',
      },
      `${id} text`,
    );

  it("a repitch's accepted combine is written over the rules the Brewery's base holds, and retires them", async () => {
    const combine = {
      ...RULE_PLACE,
      id: 'one-way',
      kind: 'combine',
      text: 'Handle errors one way.',
      rules: ['dup-a', 'dup-b'],
    } as unknown as LearningProposal;
    const { added, driver } = await repitched([combine], [1], {
      files: {
        [MAIN]: {
          'house-yeast/dup-a.md': ruleOf('dup-a'),
          'house-yeast/dup-b.md': ruleOf('dup-b'),
        },
      },
    });
    const [worktree] = [...added.values()];
    const path = join(worktree?.path ?? assert.fail('nothing was written'), 'house-yeast');
    assert.match(readFileSync(join(path, 'one-way.md'), 'utf8'), /Handle errors one way/);
    for (const id of ['dup-a', 'dup-b']) {
      assert.match(readFileSync(join(path, `${id}.md`), 'utf8'), /"status": "retired"/);
    }
    assert.equal(driver.state().batches.get('12-1')?.lane.kind, 'on_tap');
  });

  it("a repitch's accepted rules reach their push, the Brewery's from its managed clone and a repository's from its own", async () => {
    const { setup, batchId, calls, added } = await repitched(
      [
        proposalOf('brewery-rule', 'A rule for the Brewery', [cite('1-1')]),
        proposalOf('web-rule', 'A rule for web', [cite('1-1')], { repo: 'acme/web' }),
      ],
      [1, 2],
    );

    const branchOf = (repo: string) => remoteBranch(setup.brewery, bottleBranch(batchId, repo));
    const pushes = callsOf(calls, 'push')
      .map((call) => [call[0], call.at(-2), call.at(-1)])
      .sort();
    assert.deepStrictEqual(
      pushes,
      [
        [breweryClone(), 'origin', `${COMMITTED}:refs/heads/${branchOf(setup.brewery)}`],
        [clone, 'origin', `${COMMITTED}:refs/heads/${branchOf('acme/web')}`],
      ].sort(),
    );
    // Each repository's rule was written into a worktree of its own clone, and committed there.
    const wrote = [...added.values()].map(({ path }) => ({ path, files: filesBelow(path) }));
    assert.equal(wrote.length, 2, JSON.stringify(wrote));
    assert.deepStrictEqual(
      callsOf(calls, 'commit')
        .map(([cwd]) => cwd)
        .sort(),
      wrote.map(({ path }) => path).sort(),
    );
    const brewery = wrote.find(({ files }) =>
      files.includes(join('house-yeast', 'brewery-rule.md')),
    );
    assert.ok(brewery !== undefined, JSON.stringify(wrote));
    const web = wrote.find(({ path }) => path !== brewery.path);
    const text = readFileSync(join(web?.path ?? '', web?.files[0] ?? ''), 'utf8');
    assert.match(text, /A rule for web/);
    // Both pull requests were opened from the branches pushed.
    assert.deepStrictEqual(
      f.api.pulls.map(({ head }) => head).sort(),
      [branchOf(setup.brewery), branchOf('acme/web')].sort(),
    );
  });

  describe('a stocktake', () => {
    /** The stocktake of issue 12 driven for sixteen ticks, its findings file written in the Brewery's clone. */
    const stocktaken = async (git: LearningGitOptions) => {
      const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
      assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
      const setup = { ...f.setup, recipes: loaded.recipes, brewers: loaded.brewers };
      const store = openSqliteEventStore(':memory:');
      const log = createCommandLog({ store, recipes: loaded.recipes });
      log.issue({ kind: 'order', batchId: '12-1', order: { issue: 12 } }, t0);
      const route = {
        kind: 'route',
        batchId: '12-1',
        recipe: 'stocktake',
        reason: 'label',
      } as const;
      assert.equal(log.issue({ ...route, source: 'label' }, t0).kind, 'accepted');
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
      const real = realLearning(git);
      const shell = f.shell({
        fetch: api.fetch,
        openStore: () => store,
        worktrees: async () => manager,
        runner: () => runner,
        push: () => fakeBranchPush(),
        learning: real.learning,
      });
      const { driver } = await wireDriver(
        setup,
        shell,
        { lock: f.lock },
        { takes: () => true, say: () => {}, report: () => {} },
      );
      for (let tick = 0; tick < 16; tick++) {
        await driver.tick();
        await driver.applyEffects();
      }
      return { driver, ...real };
    };

    /** The range the scan before the push read: the commits of the push, back to its start. */
    const scanned = (calls: readonly Call[]) =>
      callsOf(calls, 'rev-list')
        .filter(([cwd, , ...rest]) => cwd === breweryClone() && rest.includes('--merges'))
        .map((call) => call.filter((arg) => arg.startsWith('^')));

    it("writes the findings file in a worktree of the Brewery's managed clone and pushes foedrum/audits/stocktake from it, scanned from the Brewery's main", async () => {
      const { driver, calls, added } = await stocktaken({});
      // The report is pushed before the walk-through, which serve opens no session for.
      const lane = driver.state().batches.get('12-1')?.lane;
      assert.deepStrictEqual(lane?.kind === 'stuck' ? lane.reason : lane, {
        kind: 'waiting_for_session',
        stepId: 'walk-through',
      });
      assert.deepStrictEqual(
        callsOf(calls, 'push').map((call) => [call[0], call.at(-2), call.at(-1)]),
        [[breweryClone(), 'origin', `${COMMITTED}:refs/heads/${AUDITS_BRANCH}`]],
      );
      const [worktree] = [...added.values()];
      assert.equal(added.size, 1);
      assert.equal(worktree?.at, MAIN);
      const findings = join(worktree?.path ?? '', 'acme.web', 'findings.json');
      assert.ok(existsSync(findings), `${findings} was not written`);
      assert.deepStrictEqual(scanned(calls), [[`^${MAIN}`]]);
    });

    it('continues the audits branch from the tip the remote holds, and scans only what the remote lacks', async () => {
      const { calls, added } = await stocktaken({ remote: { [AUDITS_BRANCH]: REMOTE_TIP } });
      assert.deepStrictEqual(
        callsOf(calls, 'push').map((call) => [call[0], call.at(-2), call.at(-1)]),
        [[breweryClone(), 'origin', `${COMMITTED}:refs/heads/${AUDITS_BRANCH}`]],
      );
      assert.deepStrictEqual(
        [...added.values()].map(({ at }) => at),
        [REMOTE_TIP],
      );
      assert.deepStrictEqual(scanned(calls), [[`^${REMOTE_TIP}`]]);
    });
  });
});
