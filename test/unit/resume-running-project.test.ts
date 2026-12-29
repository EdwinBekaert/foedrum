// `foedrum resume` on a running batch whose recorded commit of a repository's own files cannot be
// read: the batch waits, the resume says why once, and it goes on when the commit can be read.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { projectLoader } from '../../src/cli/project-loader.ts';
import { type RunningResume, runResumeRunning } from '../../src/cli/resume-running.ts';
import type { ServeShell } from '../../src/cli/serve.ts';
import { attemptKey } from '../../src/engine/attempt-key.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { append } from '../helpers/barkeeper.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { FAKE_COMMIT, fakeWorktreeMerge, fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { projectGit } from '../helpers/project-git.ts';
import {
  BREWERY,
  FIRST,
  projectSetup,
  projectStout,
  WEB,
  WEB_CLONE,
} from '../helpers/project-serve.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const t0 = new Date('2026-10-23T12:00:00.000Z');
const draft1 = { batchId: '12-1', stepId: 'draft', attempt: 1 };

describe("runResumeRunning over a repository's own files", () => {
  let dir: TempDir;
  let store: EventStore;
  let lines: string[];
  let started: string[];

  beforeEach(() => {
    dir = makeTempDir('resume-running-project');
    const inner = openSqliteEventStore(':memory:');
    store = { ...inner, close: () => {} };
    lines = [];
    started = [];
  });
  afterEach(() => dir.remove());

  it('says once why the batch waits when its recorded commit cannot be read, and goes on once it can', async () => {
    const project = projectGit({ [WEB_CLONE]: { [FIRST]: projectStout() } });
    // The Cellar's own setup, which keeps the files it read when the resume starts anew.
    const cellar = projectSetup(dir.path);
    const base = await projectLoader(project.git, () => cellar).pinning(async () => FIRST)(WEB);
    const log = createCommandLog({
      store,
      recipes: cellar.recipes,
      repositories: cellar.repositories,
    });
    for (const command of [
      { kind: 'order', batchId: '12-1', order: { issue: 12 } },
      { kind: 'route', batchId: '12-1', recipe: 'stout', reason: 'label', source: 'label', base },
    ] as const) {
      assert.equal(log.issue(command, t0).kind, 'accepted');
    }
    const path = join(dir.path, 'acme.web', 'attempts', '12-1', 'draft', '1');
    append(store, [
      eventBuilders['step.started']({
        ...draft1,
        at: '2026-10-15T12:00:00.000Z',
        session: {
          id: '0f8fad5b-d9cb-469f-a165-70867728950e',
          agent: 'claude_sub',
          worktree: path,
        },
        worktree: { repo: WEB, path, branch: 'foedrum/12-1/draft/1', commit: FAKE_COMMIT },
      }),
    ]);
    store.withTransaction((tx) => {
      const expiresAt = new Date(t0.getTime() + 60_000);
      tx.putBatchLease({ batchId: '12-1', owner: 'cellar', expiresAt });
      tx.putLease({ attemptKey: attemptKey.encode(draft1), owner: 'cellar', expiresAt });
    });
    // The commit cannot be read as the resume opens its driver.
    project.lost.add(FIRST);
    let ticks = 0;
    const runner = fakeBrewerRunner((attempt) => {
      started.push(`${attempt.ref.stepId}#${attempt.ref.attempt}`);
      return behave.succeed();
    });
    const shell: ServeShell = {
      out: (line) => lines.push(line),
      signal: new AbortController().signal,
      clock: () => t0,
      wait: async () => {
        ticks++;
        // The Cellar stops its run of draft#1 once the batch was taken over from it.
        const handed = store
          .eventsAfter(0)
          .some(({ event }) => event.type === 'batch.taken_over' && event.resumes === 'draft');
        const ended = store
          .eventsAfter(0)
          .some(({ event }) => event.type === 'step.finished' && event.attempt === 1);
        if (handed && !ended) {
          const claude = { version: '2.1.301', model: 'claude-haiku-5-5' };
          const stopped = log.issue(
            { kind: 'finish', ...draft1, ending: { kind: 'cancelled' }, claude },
            t0,
          );
          assert.equal(stopped.kind, 'accepted');
          store.withTransaction((tx) => tx.releaseLease(attemptKey.encode(draft1)));
        }
        if (ticks === 4) project.lost.delete(FIRST);
        if (ticks > 20) assert.fail(`resume did not stop:\n${lines.join('\n')}`);
      },
      lock: () => fakeLock('resume-4242'),
      openStore: () => store,
      stateBranch: () => ({
        start: async () => ({ decision: 'ready' }),
        flush: async () => ({ kind: 'unchanged' }),
      }),
      worktrees: async () => fakeWorktrees({ root: join(dir.path, 'acme.web', 'attempts') }),
      merge: () => fakeWorktreeMerge(),
      push: () => fakeBranchPush(),
      runner: () => runner,
      exec: () => Promise.reject(new Error('no check step runs here')),
      setup: () => Promise.reject(new Error('no repository setup runs here')),
      gh: ghOver(
        fakeGitHubApi({
          login: 'ann',
          issues: {
            [BREWERY]: [{ number: 12, labels: [], author: 'ann', title: 'Add', body: 'Add it.' }],
          },
        }).fetch,
      ).exec,
      git: project.git,
    };
    const request: RunningResume = {
      batchId: '12-1',
      stepId: 'draft',
      owner: 'resume-4242',
      by: 'ann',
      via: 'terminal',
    };

    const result = await runResumeRunning(projectSetup(dir.path), shell, request);

    assert.equal(result, 0, lines.join('\n'));
    const said = lines.filter((line) => /#12 waits: .*cannot be read/.test(line));
    assert.equal(said.length, 1, lines.join('\n'));
    assert.deepStrictEqual(started, ['draft#2']);
  });
});
