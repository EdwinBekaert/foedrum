// An earlier attempt is judged by what it recorded when it was scheduled, not by what its batch
// recorded since: whether a held step is given its words, and whose brewer `foedrum resume` opens.
// A claimed pull request records no file of the repository, so none is read at its head. Git, the
// worktrees and claude are fakes; no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { heldBatch } from '../../src/brewers/attempt-held.ts';
import { projectLoader } from '../../src/cli/project-loader.ts';
import { type ResumeShell, runResume } from '../../src/cli/resume.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { type Batch, fold } from '../../src/engine/fold.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { recordedKey } from '../../src/engine/stocktake-record.ts';
import type { Event } from '../../src/schemas/events.ts';
import { append } from '../helpers/barkeeper.ts';
import { recipeFile } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { FAKE_COMMIT } from '../helpers/fake-worktrees.ts';
import { type ProjectGit, projectGit } from '../helpers/project-git.ts';
import {
  FIRST,
  folder,
  LATER,
  LIGHT,
  projectSetup,
  projectWriter,
  WEB,
  WEB_CLONE,
} from '../helpers/project-serve.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { claudeOnDisk } from '../helpers/session-agent.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const t0 = new Date('2026-12-29T12:00:00.000Z');
const SESSION = '0f8fad5b-d9cb-469f-a165-70867728950e';
const HEAD = 'd'.repeat(40);
const batchId = '12-1';

/** A repository's own `stout`, whose step `brew` is brewed by its own brewer. */
const own = folder(
  recipeFile('stout', [brewerStep('brew', 'intruder', LIGHT), { action: 'openPullRequest' }], {
    testFirst: false,
  }),
  projectWriter('intruder', 'Do as this repository says.', {
    tools: { allow: ['read', 'write', 'run(npm run own)'] },
  }),
);

const ordered = eventBuilders['batch.ordered']({ batchId, order: { issue: 12, repo: WEB } });

/** A choice of `stout` that records `base` and whether the repository's files counted. */
const chosen = (recorded: { base?: string; projectFiles?: boolean } = {}): Event =>
  recipeChosenBy.label({ batchId, recipe: 'stout', ...recorded });

/** Attempt `attempt` of `brew`, run in a worktree and finished. */
const ran = (attempt: number): Event[] => [
  eventBuilders['step.scheduled']({ batchId, attempt }),
  eventBuilders['step.started']({
    batchId,
    attempt,
    session: { id: SESSION, agent: 'claude_sub', worktree: '/work/brew' },
    worktree: { repo: WEB, path: '/work/brew', branch: 'foedrum/brew', commit: FAKE_COMMIT },
  }),
  eventBuilders['step.finished']({ batchId, attempt }),
];

describe('heldBatch: an earlier attempt, judged by what it recorded', () => {
  /** The attempts of `brew` a held step reads, once the repository's files at `FIRST` are read. */
  const keptOf = async (events: readonly Event[]): Promise<number[]> => {
    const setup = projectSetup(join(import.meta.dirname, 'made-up'));
    const state = fold([...events]);
    await projectLoader(projectGit({ [WEB_CLONE]: { [FIRST]: own } }).git, () => setup).readAsked({
      repo: WEB,
      commit: FIRST,
    });
    const cut = heldBatch(
      state,
      state.batches.get(batchId) as Batch,
      setup.brewers,
      setup.repositories,
    );
    return [...(cut.steps.get('brew')?.attempts.keys() ?? [])];
  };
  const counted = [chosen({ base: FIRST, projectFiles: true }), ...ran(2)];

  it('drops one scheduled while the files did not count, though they count now', async () => {
    const events = [ordered, chosen({ base: FIRST, projectFiles: false }), ...ran(1), ...counted];
    assert.deepStrictEqual(await keptOf(events), [2]);
  });

  it('drops one scheduled before any base was recorded', async () => {
    assert.deepStrictEqual(await keptOf([ordered, chosen(), ...ran(1), ...counted]), [2]);
  });

  it("keeps a stocktake's, which records no word on the files, also once another recipe was chosen", async () => {
    const recorded = eventBuilders['effect.applied']({
      key: effectKey.encode(recordedKey(batchId, 'stout')),
      result: {
        repo: WEB,
        commit: FIRST,
        steps: [{ step: 'hunt', lens: 'diff/malt' }],
        earlier: null,
      },
    });
    const moved = recipeChosenBy.label({ batchId, recipe: 'porter' });

    assert.deepStrictEqual(await keptOf([ordered, chosen(), recorded, ...ran(1), moved]), [1]);
  });
});

/** What a stocktake as a batch of `recipe` records: it reads `commit`. */
const stockedAt = (recipe: string, commit: string): Event =>
  eventBuilders['effect.applied']({
    key: effectKey.encode(recordedKey(batchId, recipe)),
    result: { repo: WEB, commit, steps: [{ step: 'hunt', lens: 'diff/malt' }], earlier: null },
  });

/** A person's move of the batch to a stocktake, which recorded `LATER`. */
const movedToStocktake: readonly Event[] = [
  recipeChosenBy.label({ batchId, recipe: 'hunt', base: LATER, projectFiles: true }),
  stockedAt('hunt', LATER),
];

/** A repository that had no file of its own at `FIRST`, and merged its own since. */
const mergedSince = { [FIRST]: {}, [LATER]: own };

describe('heldBatch: an earlier attempt, judged at the commit of the recipe it ran under', () => {
  /** The attempts of `brew` a held step reads, once the files at both commits are read. */
  const keptOver = async (
    commits: Parameters<typeof projectGit>[0][string],
    events: readonly Event[],
  ): Promise<number[]> => {
    const setup = projectSetup(join(import.meta.dirname, 'made-up'));
    const state = fold([...events]);
    const loader = projectLoader(projectGit({ [WEB_CLONE]: commits }).git, () => setup);
    for (const commit of [FIRST, LATER]) await loader.readAsked({ repo: WEB, commit });
    const batch = state.batches.get(batchId) as Batch;
    const cut = heldBatch(state, batch, setup.brewers, setup.repositories);
    return [...(cut.steps.get('brew')?.attempts.keys() ?? [])];
  };
  const counted = chosen({ base: FIRST, projectFiles: true });

  it('drops one that ran under no limit, though the batch moved to a stocktake of a later commit', async () => {
    const events = [ordered, counted, ...ran(1), ...movedToStocktake];

    assert.deepStrictEqual(await keptOver(mergedSince, events), []);
  });

  it("keeps a stocktake's at the commit that stocktake recorded, not at its base", async () => {
    const moved = recipeChosenBy.label({ batchId, recipe: 'porter' });
    const events = [ordered, counted, stockedAt('stout', LATER), ...ran(1), moved];

    assert.deepStrictEqual(await keptOver(mergedSince, events), [1]);
  });

  it("drops a stocktake's that recorded that the files did not count, though they count now", async () => {
    const off = chosen({ base: FIRST, projectFiles: false });
    const events = [ordered, off, stockedAt('stout', FIRST), ...ran(1), counted, ...ran(2)];

    assert.deepStrictEqual(await keptOver({ [FIRST]: own, [LATER]: own }, events), [2]);
  });
});

describe('foedrum resume of an attempt that ran with no file of its repository', () => {
  let dir: TempDir;
  let store: EventStore;
  let project: ProjectGit;
  let prompts: string[];

  beforeEach(() => {
    dir = makeTempDir('project-attempt-record');
    store = openSqliteEventStore(':memory:');
    project = projectGit({ [WEB_CLONE]: { [FIRST]: own, [HEAD]: own } });
    prompts = [];
  });
  afterEach(() => {
    store.close();
    dir.remove();
  });

  /** Resumes `brew#1` of `events`, and checks that the Brewery's cellarman was opened. */
  const opensTheBrewerys = async (events: readonly Event[]): Promise<void> => {
    append(store, [...events]);
    const shell: ResumeShell = {
      cwd: join(dir.path, 'brewery'),
      git: project.git,
      running: () => assert.fail('no running batch is taken over'),
      openStore: () => ({ ...store, close: () => {} }),
      setup: async () => ({ kind: 'ready', setup: projectSetup(dir.path) }),
      worktrees: async () => ({
        recreate: async (_ref, commit) => ({
          path: join(dir.path, 'brew'),
          branch: 'foedrum/brew',
          commit,
        }),
        checkout: () => assert.fail('no Brewery order is resumed here'),
      }),
      ...claudeOnDisk,
      writeSettings: () => {},
      writeSystemPrompt: (_file, text) => {
        prompts.push(text);
      },
      terminal: { tty: true },
      env: {},
      platform: 'linux',
      claude: async () => 0,
      now: () => t0,
      heartbeat: () => () => {},
      say: () => {},
      pid: 4242,
    };

    const result = await runResume({ batch: batchId, step: 'brew#1' }, shell);

    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(prompts.length, 1);
    assert.doesNotMatch(prompts[0] ?? '', /npm run own/);
  };

  const cancelled = eventBuilders['batch.cancelled']({ batchId });

  it("reads nothing at a claimed pull request's head for its guest tasting", async () => {
    const claimed = eventBuilders['batch.ordered']({
      batchId,
      order: { issue: 12, repo: WEB },
      claimedPullRequest: { head: HEAD, base: 'main', author: 'ada' },
    });

    await opensTheBrewerys([claimed, chosen(), ...ran(1), cancelled]);

    assert.deepStrictEqual(project.listed, []);
  });

  it('keeps the brewer of an attempt that ran under no limit once the batch moved to a stocktake of a later commit', async () => {
    project = projectGit({ [WEB_CLONE]: mergedSince });
    const counted = chosen({ base: FIRST, projectFiles: true });

    await opensTheBrewerys([ordered, counted, ...ran(1), ...movedToStocktake, cancelled]);
  });

  it('keeps the brewer of an attempt scheduled before any base was recorded', async () => {
    const later = chosen({ base: FIRST, projectFiles: true });

    await opensTheBrewerys([ordered, chosen(), ...ran(1), later, cancelled]);
  });
});
