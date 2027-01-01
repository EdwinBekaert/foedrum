// What reads the worktree or the branch of a session that took over an earlier attempt's worktree:
// such a session has neither of its own. Plain events, fake git and a fake host.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { surveyed } from '../../src/checks/survey.ts';
import { baseMergeKey } from '../../src/engine/base-merge.ts';
import type { AttemptEnd } from '../../src/engine/brewer-runner.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending, RecordedEvent } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { type MergeBriefHost, mergeBriefEffects } from '../../src/engine/merge-brief-post.ts';
import { pullRequestKey, pushKey } from '../../src/engine/pull-request.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { OutDocFrontmatter, SurveyOutDoc } from '../../src/schemas/out-doc.ts';
import type { Git } from '../../src/workspace/git.ts';
import { recipeText, writerFile } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const deadlineAt = '2026-10-22T13:00:00.000Z';
const base = 'c'.repeat(40);
const sessionOf = (end: string) => ['0f8fad5b', 'd9cb', '469f', 'a165', end].join('-');
const S1 = sessionOf('70867728950e');
const S2 = sessionOf('70867728950f');
const crashed = { kind: 'failed', retryable: true, reason: 'claude crashed' } as const;

/**
 * Attempt 1 of `stepId` ran in a worktree of its own and moved on; attempt 2 took that worktree
 * over. With `resumedAfter`, attempt 2 failed and attempt 3 resumes its session. `merged` is a
 * merge of the base recorded at the start of attempt 1.
 */
const takenOver = (
  stepId: string,
  { resumedAfter = false, merged = undefined as { base: string; merged: string } | undefined } = {},
): Event[] => {
  const ref = (attempt: number) => ({ batchId: '12-1', stepId, attempt });
  const path = join('/work', stepId, '1');
  const session = { agent: 'claude_sub', worktree: path };
  const branch = `foedrum/12-1/${stepId}/1`;
  return [
    eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
    recipeChosenBy.label({ batchId: '12-1', recipe: 'pale', reason: 'label' }),
    eventBuilders['step.scheduled']({ ...ref(1), deadlineAt }),
    eventBuilders['step.started']({
      ...ref(1),
      session: { ...session, id: S1 },
      worktree: { repo: 'acme/api', path, branch, commit: base },
    }),
    ...(merged === undefined
      ? []
      : [
          eventBuilders['effect.applied']({
            key: effectKey.encode(baseMergeKey(ref(1))),
            result: merged,
          }),
        ]),
    eventBuilders['step.finished']({ ...ref(1), outcome: crashed, movedOn: true }),
    eventBuilders['step.scheduled']({ ...ref(2), deadlineAt, retry: true }),
    eventBuilders['step.started']({
      ...ref(2),
      session: { ...session, id: S2, workingCopyOf: 1 },
    }),
    ...(resumedAfter
      ? [
          eventBuilders['step.finished']({ ...ref(2), outcome: crashed }),
          eventBuilders['step.scheduled']({ ...ref(3), deadlineAt, retry: true }),
          eventBuilders['step.started']({
            ...ref(3),
            session: { ...session, id: S2, resumes: S2 },
          }),
        ]
      : []),
  ];
};

describe('the testMapOnly guard of a survey in a worktree it took over', () => {
  const proposed: AttemptEnd = {
    ending: { kind: 'succeeded', output: { status: 'done', summary: 'P', map: 'new' } },
  };

  it('leaves the end of an attempt the state has no record of, reading no commits', async () => {
    const listed: string[] = [];
    const survey = surveyed({
      runner: {
        start: () => ({ ended: Promise.resolve(proposed), stop: () => {} }),
        progress: () => undefined,
      },
      state: () => fold([]),
      surveys: () => true,
      mapOnly: () => true,
      testMap: async () => ({ kind: 'none' }),
      keptIn: () => 'repo',
      git: async (_cwd, args) => {
        listed.push(args.join(' '));
        return { code: 0, stdout: 'src/app.ts\0', stderr: '' };
      },
      clone: () => join('/clones', 'api'),
    });

    const end = await survey.start({
      ref: { batchId: '12-1', stepId: 'survey', attempt: 1 },
      limits: { outDoc: { file: 'survey.md', schema: SurveyOutDoc } },
    }).ended;

    assert.deepEqual(end, proposed);
    assert.deepEqual(listed, []);
  });

  for (const [what, resumedAfter, attempt] of [
    ['a session that took it over', false, 2],
    ['a session that resumes that one', true, 3],
  ] as const) {
    it(`reads the commits on the branch of the attempt that made it, for ${what}`, async () => {
      const state = fold(takenOver('survey', { resumedAfter }));
      const listed: string[] = [];
      const survey = surveyed({
        runner: {
          start: () => ({ ended: Promise.resolve(proposed), stop: () => {} }),
          progress: () => undefined,
        },
        state: () => state,
        surveys: () => true,
        mapOnly: () => true,
        testMap: async () => ({ kind: 'none' }),
        keptIn: () => 'repo',
        git: async (_cwd, args) => {
          listed.push(args.join(' '));
          return { code: 0, stdout: '.foedrum/test-map.jsonc\0src/app.ts\0', stderr: '' };
        },
        clone: () => join('/clones', 'api'),
      });

      const end = await survey.start({
        ref: { batchId: '12-1', stepId: 'survey', attempt },
        limits: { outDoc: { file: 'survey.md', schema: SurveyOutDoc } },
      }).ended;

      assert.equal(end.ending.kind, 'failed');
      assert.deepEqual(listed, [
        `diff --name-only -z --no-renames ${base} refs/heads/foedrum/12-1/survey/1`,
      ]);
    });
  }
});

describe('the plan of a session that takes over a worktree its batch merged the base in', () => {
  it('asks for the merge on the branch of the attempt that made the worktree', async () => {
    const tip = 'e'.repeat(40);
    const state = fold(takenOver('implement', { merged: { base: tip, merged: 'd'.repeat(40) } }));
    // Only the first attempt's branch was made: git fails on any other, as on no such ref.
    const git: Git = async (_cwd, args) =>
      args.at(-1) === 'refs/heads/foedrum/12-1/implement/1'
        ? { code: 0, stdout: '', stderr: '' }
        : { code: 128, stdout: '', stderr: `fatal: Not a valid object name ${args.at(-1)}\n` };
    const loaded = loadRecipes({
      recipes: [
        {
          path: 'recipes/pale.jsonc',
          text: recipeText(
            'pale',
            [brewerStep('implement', 'cellarman'), { id: 'open', action: 'openPullRequest' }],
            { testFirst: false },
          ),
        },
      ],
      brewers: [
        writerFile('cellarman', {
          inputs: [
            { name: 'order', from: 'order' },
            { name: 'testChanged', from: 'test-changed' },
          ],
        }),
      ],
    });
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    const checks = { build: null, typecheck: null, lint: null, format: null, test: 'npm test' };

    const plan = await createAttemptPlans({
      state: () => state,
      brewers: loaded.brewers,
      models: claudeModels({ standard: 'claude-sonnet-5-5' }),
      repoTools: () => [],
      repoChecks: () => ({ ...checks, testChanged: 'node changed.ts --base {base}' }),
      clone: (repo) => join('/clones', repo),
      git,
      sandbox: false,
      workRoot: '/root',
      env: { base: {}, forced: {} },
      platform: 'linux',
      orderText: async () => 'Add a --json flag.',
      orderComments: async () => [],
      files: { read: () => ({ kind: 'missing' }), makeFolder: () => {} },
    }).plan({
      ref: { batchId: '12-1', stepId: 'implement', attempt: 2 },
      limits: { outDoc: { file: 'out.md', schema: OutDocFrontmatter } },
    });

    assert.match(plan.prompt, new RegExp(`node changed\\.ts --base ${tip}`));
  });
});

describe('the merge brief of a batch whose survey and Taster took over a worktree', () => {
  it('names the commit the Taster tasted and why the test map changed', async (t) => {
    const recipes = fakeRecipes({
      mapped: fakeRecipe({
        steps: ['survey', 'taste', 'open'],
        actions: { open: 'openPullRequest' },
        pullRequests: [],
        maxAttempts: 3,
      }),
    });
    const store = openSqliteEventStore(':memory:');
    t.after(() => store.close());
    const log = createCommandLog({ store, recipes });
    const now = new Date('2026-10-26T09:00:00.000Z');
    const url = 'https://github.com/acme/web/pull/12';
    const head = 'a'.repeat(40);
    const accept = (command: Parameters<typeof log.issue>[0]): void => {
      const decision = log.issue(command, now);
      assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    };
    const record = (event: RecordedEvent): void => accept({ kind: 'record', event });
    const run = (stepId: string, attempt: number, ending: Ending, start: object = {}): void => {
      const ref = { batchId: 'web-7', stepId, attempt };
      record(eventBuilders['step.started']({ ...ref, ...start }));
      accept({ kind: 'finish', ...ref, ending });
    };
    const succeeded = (output: object): Ending => ({
      kind: 'succeeded',
      output: { status: 'done', summary: 'Done', ...output },
    });
    const own = (stepId: string) => ({
      session: { id: S1, agent: 'claude_sub', worktree: `/w/${stepId}` },
      worktree: { repo: 'acme/web', path: `/w/${stepId}`, branch: stepId, commit: base },
    });
    const taken = (stepId: string) => ({
      session: { id: S2, agent: 'claude_api', worktree: `/w/${stepId}`, workingCopyOf: 1 },
    });

    accept({ kind: 'order', batchId: 'web-7', order: { issue: 7 } });
    accept({ kind: 'route', batchId: 'web-7', recipe: 'mapped', reason: 'l', source: 'label' });
    run('survey', 1, crashed, own('survey'));
    run('survey', 2, succeeded({ map: 'new' }), taken('survey'));
    run('taste', 1, crashed, own('taste'));
    const verdict = { assumptions: [], verdict: 'approve', findings: [], riskLeft: [] };
    run('taste', 2, succeeded(verdict), taken('taste'));
    record(eventBuilders['step.started']({ batchId: 'web-7', stepId: 'open', attempt: 1 }));
    for (const [key, result] of [
      [pushKey('web-7', 1), { branch: 'foedrum/web-7', commit: head, from: 'start' }],
      [pullRequestKey('web-7'), url],
    ] as const) {
      record(eventBuilders['effect.applied']({ key: effectKey.encode(key), result }));
    }
    const opened = { batchId: 'web-7', stepId: 'open', attempt: 1 };
    accept({ kind: 'finish', ...opened, ending: succeeded({ assumptions: [] }) });
    record(
      eventBuilders['pull_request.checks_finished']({
        batchId: 'web-7',
        pullRequest: url,
        head,
        checks: [{ name: 'ci/build', kind: 'check_run', conclusion: 'success' }],
      }),
    );
    const bodies: string[] = [];
    const host: MergeBriefHost = {
      find: async () => undefined,
      create: async (_repo, _number, body) => bodies.push(body),
      title: async () => 'Add a --json flag',
      hidden: async () => 'gone',
      hide: async () => 'gone',
    };
    const effects = mergeBriefEffects({ host, recipes, redProof: () => undefined });

    for (const key of effects.due(log.state(), 'web-7')) {
      await effects.target.apply(effectKey.encode(key));
    }

    const [body = ''] = bodies;
    assert.match(body, /\n- Tasted at `cccccccc`; 0 fix rounds since\./);
    assert.match(body, /\n- The test map of acme\/web is new: the Maltster proposed it\./);
  });
});
