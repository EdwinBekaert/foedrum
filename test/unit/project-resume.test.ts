// `foedrum resume` of a finished attempt in a repository with files of its own: they are read at
// the commit the attempt was scheduled under, so the session is the project's brewer's, held to the
// project's limits. Git, the worktrees and claude are fakes; no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { projectLoader } from '../../src/cli/project-loader.ts';
import { type ResumeShell, runResume } from '../../src/cli/resume.ts';
import type { ServeSetup } from '../../src/cli/serve-config.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { append } from '../helpers/barkeeper.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { FAKE_COMMIT } from '../helpers/fake-worktrees.ts';
import { type ProjectGit, projectGit } from '../helpers/project-git.ts';
import {
  FIRST,
  LATER,
  laterVersion,
  projectSetup,
  projectStout,
  WEB,
  WEB_CLONE,
} from '../helpers/project-serve.ts';
import { claudeOnDisk } from '../helpers/session-agent.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const t0 = new Date('2026-12-28T12:00:00.000Z');
const SESSION = '0f8fad5b-d9cb-469f-a165-70867728950e';
const draft = { batchId: '12-1', stepId: 'draft', attempt: 1 };

describe("foedrum resume of a finished attempt over a repository's own files", () => {
  let dir: TempDir;
  let store: EventStore;
  let project: ProjectGit;
  let prompts: string[];
  let settings: { permissions: Record<string, unknown> }[];
  let started: (readonly string[])[];

  /** Batch `12-1` on the project's `stout` at `FIRST`, whose `draft#1` failed. */
  beforeEach(async () => {
    dir = makeTempDir('project-resume');
    store = openSqliteEventStore(':memory:');
    project = projectGit({
      [WEB_CLONE]: { [FIRST]: projectStout(), [LATER]: projectStout(laterVersion) },
    });
    prompts = [];
    settings = [];
    started = [];
    const routing = projectSetup(dir.path);
    await projectLoader(project.git, () => routing).pinning(async () => FIRST)(WEB);
    const log = createCommandLog({
      store,
      recipes: routing.recipes,
      repositories: routing.repositories,
    });
    for (const command of [
      { kind: 'order', batchId: '12-1', order: { issue: 12 } },
      {
        kind: 'route',
        batchId: '12-1',
        recipe: 'stout',
        reason: 'label',
        source: 'label',
        base: FIRST,
      },
    ] as const) {
      assert.equal(log.issue(command, t0).kind, 'accepted');
    }
    const path = join(dir.path, 'acme.web', 'attempts', '12-1', 'draft', '1');
    append(store, [
      eventBuilders['step.started']({
        ...draft,
        session: { id: SESSION, agent: 'claude_sub', worktree: path },
        worktree: { repo: WEB, path, branch: 'foedrum/12-1/draft/1', commit: FAKE_COMMIT },
      }),
    ]);
    const ending = { kind: 'failed', retryable: false, reason: 'tests fail' } as const;
    assert.equal(log.issue({ kind: 'finish', ...draft, ending }, t0).kind, 'accepted');
  });
  afterEach(() => {
    store.close();
    dir.remove();
  });

  /** Resumes `draft#1` in a process that has read nothing of the repository yet. */
  const resume = (setup: ServeSetup = projectSetup(dir.path)) => {
    const shell: ResumeShell = {
      cwd: join(dir.path, 'brewery'),
      git: project.git,
      running: () => assert.fail('no running batch is taken over'),
      openStore: () => ({ ...store, close: () => {} }),
      setup: async () => ({ kind: 'ready', setup }),
      worktrees: async () => ({
        recreate: async (ref, commit) => ({
          path: join(dir.path, 'acme.web', 'attempts', ref.batchId, ref.stepId, '1'),
          branch: `foedrum/${ref.batchId}/${ref.stepId}/1`,
          commit,
        }),
        checkout: () => assert.fail('no Brewery order is resumed here'),
      }),
      ...claudeOnDisk,
      writeSettings: (_file, written) => {
        settings.push(written as { permissions: Record<string, unknown> });
      },
      writeSystemPrompt: (_file, text) => {
        prompts.push(text);
      },
      terminal: { tty: true },
      env: {},
      platform: 'linux',
      claude: async (_program, args) => {
        started.push(args);
        return 0;
      },
      now: () => t0,
      heartbeat: () => () => {},
      say: () => {},
      pid: 4242,
    };
    return runResume({ batch: '12-1', step: 'draft#1' }, shell);
  };

  const openedAsProjects = (result: { exitCode: number; stderr: string }) => {
    assert.equal(result.exitCode, 0, result.stderr);
    const [args = []] = started;
    assert.equal(args[args.indexOf('--model') + 1], 'claude-haiku-5-5');
    assert.match(prompts[0] ?? '', /npm run first/);
    assert.doesNotMatch(prompts[0] ?? '', /npm run later/);
    assert.equal(settings[0]?.permissions.blockReadsOutsideWorkingDirectories, true);
  };

  it("opens it with the project's brewer at the recorded commit, held to the project's limits", async () => {
    openedAsProjects(await resume());
  });

  it('keeps the project’s files once the repository turned them off', async () => {
    openedAsProjects(
      await resume(projectSetup(dir.path, { settings: { [WEB]: { projectFiles: false } } })),
    );
  });

  it('reads the commit the attempt was scheduled under, also of a batch cancelled after a later choice', async () => {
    append(store, [
      recipeChosenBy.human({
        batchId: '12-1',
        recipe: 'stout',
        base: LATER,
        projectFiles: true,
        origin: 'project',
      }),
      eventBuilders['batch.cancelled']({ batchId: '12-1' }),
    ] satisfies Event[]);

    openedAsProjects(await resume());
  });

  it('keeps them for that attempt when a later choice, with nothing committed, counted them no more', async () => {
    append(store, [
      recipeChosenBy.human({
        batchId: '12-1',
        recipe: 'stout',
        base: LATER,
        projectFiles: false,
        origin: 'brewery',
      }),
      eventBuilders['batch.cancelled']({ batchId: '12-1' }),
    ] satisfies Event[]);

    openedAsProjects(await resume());
  });

  it('opens nothing when that commit cannot be read, and says why', async () => {
    project.lost.add(FIRST);

    const result = await resume();

    assert.equal(result.exitCode, 1);
    assert.match(
      result.stderr,
      new RegExp(
        `^foedrum resume: attempt draft#1 of batch 12-1: its files at ${FIRST} cannot be read: .*not a tree object`,
      ),
    );
    assert.deepStrictEqual(started, []);
    assert.deepStrictEqual(store.currentLeases(t0), []);
  });
});
