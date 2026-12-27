// `foedrum resume` at a batch Stuck at a step that chooses a verdict: it opens the
// check's session as for any attempt that ended, appends no event, and leaves the batch Stuck at its
// verdict, so the person still answers brew or close. An in-memory store, fake worktrees and a fake
// claude: no process starts.

import assert from 'node:assert/strict';
import { join, sep } from 'node:path';
import { describe, it } from 'node:test';
import { type ResumeSetup, type ResumeShell, runResume } from '../../src/cli/resume.ts';
import type { ServeRepository } from '../../src/cli/serve-config.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Question } from '../../src/schemas/step-outcome.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';
import { claudeOnDisk } from '../helpers/session-agent.ts';

const cwd = join(sep, 'brewery');
const workRoot = join(sep, 'work-root');
const at = new Date('2026-10-22T12:00:00.000Z');
const session = '0f8fad5b-d9cb-469f-a165-70867728950e';

const loaded = loadRecipes({
  recipes: [
    {
      path: 'recipes/report.jsonc',
      text: recipeText('report', [{ id: 'check', brewer: 'inspector', chooses: 'verdict' }]),
    },
  ],
  brewers: [
    {
      path: 'brewers/inspector.md',
      text: brewerText('inspector', {
        output: { doc: 'verdict.md', schema: 'infectionVerdict' },
      }),
    },
  ],
});
assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));

const repository = {
  repo: 'acme/api',
  source: 'local',
  base: 'origin/main',
  clone: join(sep, 'clones', 'api'),
  tools: [],
} as unknown as ServeRepository;
const setup: ResumeSetup = {
  workRoot,
  repositories: [repository],
  models: claudeModels({ standard: 'claude-sonnet-5-5' }),
  brewers: loaded.brewers,
  claude: join(sep, 'bin', 'claude'),
  sandbox: true,
  brewerEnv: { base: { PATH: '/bin' }, forced: { GIT_TERMINAL_PROMPT: '0' } },
};

describe('foedrum resume at a verdict stop (ADR 1730)', () => {
  it('opens the check, appends nothing and leaves the batch Stuck at its verdict', async () => {
    const store = openSqliteEventStore(':memory:');
    try {
      const log = createCommandLog({ store, recipes: loaded.recipes });
      const path = join(workRoot, 'attempts', '21-1', 'check', '1');
      const asked: Question = {
        q: 'Close the report as not a bug, or brew it anyway?',
        options: ['close', 'brew'],
        recommended: 'close',
        whyBlocking: 'Closing comments on the report in public, so a person decides',
        verdict: 'not_a_bug',
        evidence: ['order 212 built the fix'],
      };
      const commands: Parameters<typeof log.issue>[0][] = [
        { kind: 'order', batchId: '21-1', order: { issue: 21 } },
        { kind: 'route', batchId: '21-1', recipe: 'report', reason: 'label', source: 'label' },
        {
          kind: 'record',
          event: eventBuilders['step.started']({
            at: '2026-10-15T12:00:00.000Z',
            batchId: '21-1',
            stepId: 'check',
            attempt: 1,
            session: { id: session, agent: 'claude_sub', worktree: path },
            worktree: {
              repo: 'acme/api',
              path,
              branch: 'foedrum/21-1/check/1',
              commit: 'a'.repeat(40),
            },
          }),
        },
        {
          kind: 'finish',
          batchId: '21-1',
          stepId: 'check',
          attempt: 1,
          ending: { kind: 'needs_input', questions: [asked] },
        },
      ];
      for (const command of commands) {
        assert.equal(log.issue(command, at).kind, 'accepted', JSON.stringify(command));
      }
      const before = fold(store.eventsAfter(0).map(({ event }) => event)).batches.get('21-1')?.lane;
      assert.ok(before?.kind === 'stuck' && before.reason.kind === 'needs_input');
      assert.equal(before.reason.choosesVerdict, true);
      const last = store.lastEventId();
      const started: string[] = [];
      const shell: ResumeShell = {
        cwd,
        running: () => assert.fail('no running batch is taken over'),
        openStore: () => ({ ...store, close: () => {} }),
        setup: async () => ({ kind: 'ready', setup }),
        worktrees: async () => ({
          recreate: async (ref, commit) => ({
            path,
            branch: `foedrum/${ref.batchId}/${ref.stepId}/1`,
            commit,
          }),
          checkout: () => assert.fail('no Brewery order is resumed here'),
        }),
        ...claudeOnDisk,
        writeSettings: () => {},
        writeSystemPrompt: () => {},
        terminal: { tty: true },
        env: { TERM: 'xterm-256color', LANG: 'C.UTF-8', HOME: '/home/ada' },
        platform: 'linux',
        claude: async (_program, _args, folder) => {
          started.push(folder);
          return 0;
        },
        now: () => at,
        heartbeat: () => () => {},
        say: () => {},
        pid: 4242,
      };
      const result = await runResume({ batch: '21-1' }, shell);
      assert.deepEqual(result, { exitCode: 0, stdout: '', stderr: '' });
      assert.deepEqual(started, [path]);
      assert.equal(store.lastEventId(), last);
      const after = fold(store.eventsAfter(0).map(({ event }) => event)).batches.get('21-1')?.lane;
      assert.deepEqual(after, before);
    } finally {
      store.close();
    }
  });
});
