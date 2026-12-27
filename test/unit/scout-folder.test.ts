// Where a Hop scout's session runs: claude tells a session its working folder and what git says
// there, and a scout reads web pages, so it never runs in a repository's worktree. No process starts.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { type ResumeSetup, type ResumeShell, runResume } from '../../src/cli/resume.ts';
import type { ServeRepository } from '../../src/cli/serve-config.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { attemptSessionEvent, eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { lateSession } from '../helpers/late-id-agent.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { claudeOnDisk } from '../helpers/session-agent.ts';

const at = '2026-10-15T12:00:00.000Z';
const deadlineAt = '2026-10-17T13:00:00.000Z';
const now = new Date('2026-10-22T12:00:00.000Z');
const workRoot = join('/work-root', 'zephyrco.brewery');
const worktreeOf = (stepId: string) => join(workRoot, 'zephyrco.ledger', stepId);
const folderOf = (session: string) => join(tmpdir(), `foedrum-scout-${session}`);

const loaded = loadRecipes({
  recipes: [
    {
      path: 'recipes/pale.jsonc',
      text: recipeText('pale', [
        brewerStep('scout', 'hop-scout'),
        brewerStep('brew', 'brewmaster'),
      ]),
    },
  ],
  brewers: [
    { path: 'brewers/brewmaster.md', text: brewerText('brewmaster') },
    {
      path: 'brewers/hop-scout.md',
      text: brewerText('hop-scout', {
        inputs: [{ name: 'questions', from: 'outside-questions' }],
        output: { doc: 'hop-scout.md', schema: 'scouting' },
      }),
    },
  ],
});
assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
const { brewers } = loaded;
const models = claudeModels({ standard: 'claude-sonnet-5-5' });

const ref = (stepId: string) => ({ batchId: '12-1', stepId, attempt: 1 });
const ordered = [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'pale', reason: 'label' }),
];
const running = (stepId: string, session: string): Event[] => [
  eventBuilders['step.scheduled']({ ...ref(stepId), deadlineAt }),
  eventBuilders['step.started']({
    ...ref(stepId),
    at,
    session: { id: session, agent: 'claude_sub', worktree: worktreeOf(stepId) },
    worktree: {
      repo: 'zephyrco/ledger',
      path: worktreeOf(stepId),
      branch: `foedrum/12-1/${stepId}/1`,
      commit: 'c'.repeat(40),
    },
  }),
];

describe("the folder of a Hop scout's attempt", () => {
  const planOf = async (stepId: string, session: string) => {
    const made: string[] = [];
    const events = [...ordered, ...running(stepId, session)];
    const plans = createAttemptPlans({
      state: () => fold(events),
      brewers,
      models,
      repoTools: () => [],
      clone: (repo) => join('/clones', repo),
      git: async () => ({ code: 0, stdout: '', stderr: '' }),
      sandbox: false,
      workRoot,
      env: { base: {}, forced: {} },
      platform: 'linux',
      orderText: async () => 'Keep the live lines in place.',
      orderComments: async () => [],
      files: { read: () => ({ kind: 'missing' }), makeFolder: (path) => made.push(path) },
      repositories: [{ repo: 'zephyrco/ledger', base: 'origin/main' }],
    });
    const limits = { outDoc: { file: 'out.md', schema: OutDocFrontmatter } };
    const plan = await plans.plan({ ref: ref(stepId), limits });
    return { cwd: plan.cwd, made };
  };

  it('is one in the temp folder named from its session alone, made before it runs', async () => {
    for (const session of [randomUUID(), randomUUID()]) {
      const { cwd, made } = await planOf('scout', session);
      assert.equal(cwd, folderOf(session));
      assert.ok(made.includes(folderOf(session)), made.join('\n'));
    }
  });

  it('is one of its own in the temp folder for an attempt with no session id yet, and read there once it has one', async () => {
    const reading = loadRecipes({
      recipes: [
        {
          path: 'recipes/pale.jsonc',
          text: recipeText('pale', [
            brewerStep('scout', 'hop-scout'),
            brewerStep('brew', 'brewmaster'),
          ]),
        },
      ],
      brewers: [
        {
          path: 'brewers/brewmaster.md',
          text: brewerText('brewmaster', { inputs: [{ name: 'scouted', from: 'step:scout' }] }),
        },
        {
          path: 'brewers/hop-scout.md',
          text: brewerText('hop-scout', { output: { doc: 'hop-scout.md', schema: 'scouting' } }),
        },
      ],
    });
    assert.ok(reading.valid, reading.valid ? '' : reading.problems.join('\n'));
    /** A batch whose scout runs a session that has no id yet. */
    const scouting = (batchId: string): Event[] => {
      const scout = { batchId, stepId: 'scout', attempt: 1 };
      return [
        eventBuilders['batch.ordered']({ batchId, order: { issue: 12 }, routeBy: deadlineAt }),
        recipeChosenBy.label({ batchId, recipe: 'pale', reason: 'label' }),
        eventBuilders['step.scheduled']({ ...scout, deadlineAt }),
        eventBuilders['step.started']({
          ...scout,
          at,
          session: lateSession(worktreeOf('scout')),
          worktree: {
            repo: 'zephyrco/ledger',
            path: worktreeOf('scout'),
            branch: `foedrum/${batchId}/scout/1`,
            commit: 'c'.repeat(40),
          },
        }),
      ];
    };
    const events = [...scouting('12-1'), ...scouting('13-1')];
    const made: string[] = [];
    const read: string[] = [];
    const plans = createAttemptPlans({
      state: () => fold(events),
      brewers: reading.brewers,
      models,
      repoTools: () => [],
      clone: (repo) => join('/clones', repo),
      git: async () => ({ code: 0, stdout: '', stderr: '' }),
      sandbox: false,
      workRoot,
      env: { base: {}, forced: {} },
      platform: 'linux',
      orderText: async () => 'Keep the live lines in place.',
      orderComments: async () => [],
      files: {
        read: (path) => {
          read.push(path);
          return { kind: 'text', text: '---\n{ "status": "done" }\n---\nLooked up.\n' };
        },
        makeFolder: (path) => made.push(path),
      },
      repositories: [{ repo: 'zephyrco/ledger', base: 'origin/main' }],
    });
    const limits = { outDoc: { file: 'out.md', schema: OutDocFrontmatter } };

    const first = await plans.plan({ ref: ref('scout'), limits });
    const second = await plans.plan({ ref: { ...ref('scout'), batchId: '13-1' }, limits });
    assert.notEqual(first.cwd, second.cwd);
    for (const { cwd } of [first, second]) {
      assert.equal(dirname(cwd), tmpdir());
      assert.ok(made.includes(cwd), made.join('\n'));
    }

    events.push(
      attemptSessionEvent({ ...ref('scout'), sessionId: 'other-7' }),
      eventBuilders['step.finished']({
        ...ref('scout'),
        at,
        outcome: { kind: 'succeeded', output: { status: 'done' } },
      }),
      ...running('brew', randomUUID()),
    );
    await plans.plan({ ref: ref('brew'), limits });
    assert.deepEqual(read, [join(first.cwd, 'hop-scout.md')]);
  });

  it('leaves another brewer in its worktree', async () => {
    const { cwd } = await planOf('brew', randomUUID());
    assert.equal(cwd, worktreeOf('brew'));
  });

  it("is where another brewer's input of the scout step reads its out doc", async () => {
    const session = randomUUID();
    const reading = loadRecipes({
      recipes: [
        {
          path: 'recipes/pale.jsonc',
          text: recipeText('pale', [
            brewerStep('scout', 'hop-scout'),
            brewerStep('brew', 'brewmaster'),
          ]),
        },
      ],
      brewers: [
        {
          path: 'brewers/brewmaster.md',
          text: brewerText('brewmaster', { inputs: [{ name: 'scouted', from: 'step:scout' }] }),
        },
        {
          path: 'brewers/hop-scout.md',
          text: brewerText('hop-scout', { output: { doc: 'hop-scout.md', schema: 'scouting' } }),
        },
      ],
    });
    assert.ok(reading.valid, reading.valid ? '' : reading.problems.join('\n'));
    const events = [
      ...ordered,
      ...running('scout', session),
      eventBuilders['step.finished']({
        ...ref('scout'),
        at,
        outcome: { kind: 'succeeded', output: { status: 'done' } },
      }),
      ...running('brew', randomUUID()),
    ];
    const read: string[] = [];
    const plans = createAttemptPlans({
      state: () => fold(events),
      brewers: reading.brewers,
      models,
      repoTools: () => [],
      clone: (repo) => join('/clones', repo),
      git: async () => ({ code: 0, stdout: '', stderr: '' }),
      sandbox: false,
      workRoot,
      env: { base: {}, forced: {} },
      platform: 'linux',
      orderText: async () => 'Keep the live lines in place.',
      orderComments: async () => [],
      files: {
        read: (path) => {
          read.push(path);
          return { kind: 'text', text: '---\n{ "status": "done" }\n---\nLooked up.\n' };
        },
        makeFolder: () => {},
      },
      repositories: [{ repo: 'zephyrco/ledger', base: 'origin/main' }],
    });
    const limits = { outDoc: { file: 'out.md', schema: OutDocFrontmatter } };
    await plans.plan({ ref: ref('brew'), limits });
    assert.deepEqual(read, [join(folderOf(session), 'hop-scout.md')]);
  });
});

/** The plan of attempt `attempt` of `stepId` after `events`: its prompt and the files it read. */
const plannedAfter = async (events: readonly Event[], stepId: string, attempt: number) => {
  const read: string[] = [];
  const plans = createAttemptPlans({
    state: () => fold([...events]),
    brewers,
    models,
    repoTools: () => [],
    clone: (repo) => join('/clones', repo),
    git: async () => ({ code: 0, stdout: '', stderr: '' }),
    sandbox: false,
    workRoot,
    env: { base: {}, forced: {} },
    platform: 'linux',
    orderText: async () => 'Keep the live lines in place.',
    orderComments: async () => [],
    files: {
      read: (path) => {
        read.push(path);
        return { kind: 'missing' };
      },
      makeFolder: () => {},
    },
    repositories: [{ repo: 'zephyrco/ledger', base: 'origin/main' }],
  });
  const limits = { outDoc: { file: 'out.md', schema: OutDocFrontmatter } };
  const { prompt } = await plans.plan({ ref: { ...ref(stepId), attempt }, limits });
  return { prompt, read };
};

const finished = (stepId: string, reason?: string): Event =>
  eventBuilders['step.finished']({
    ...ref(stepId),
    at,
    outcome:
      reason === undefined
        ? { kind: 'succeeded', output: { status: 'done' } }
        : { kind: 'failed', retryable: false, reason },
  });

/** `running` as attempt `attempt`, which the route from step `from` scheduled when it names one. */
const runningAs = (stepId: string, attempt: number, from?: string): Event[] => [
  eventBuilders['step.scheduled']({
    ...ref(stepId),
    attempt,
    deadlineAt,
    ...(from === undefined ? {} : { route: { from, why: 'findings' as const } }),
  }),
  eventBuilders['step.started']({
    ...ref(stepId),
    attempt,
    at,
    session: { id: randomUUID(), agent: 'claude_sub', worktree: worktreeOf(stepId) },
    worktree: {
      repo: 'zephyrco/ledger',
      path: worktreeOf(stepId),
      branch: `foedrum/12-1/${stepId}/${attempt}`,
      commit: 'c'.repeat(40),
    },
  }),
];

describe('what reaches a Hop scout besides its questions', () => {
  const note = 'Ask what zephyrco keeps in its ledger';
  const session = randomUUID;

  /** Each thing a step is told of the order, with the attempt of a step that it goes to. */
  const told: [string, string, number, (stepId: string) => Event[]][] = [
    [
      "a person's rewind note",
      'rewind',
      2,
      (stepId) => [
        ...running(stepId, session()),
        finished(stepId),
        eventBuilders['batch.rewound']({
          batchId: '12-1',
          toStepId: stepId,
          by: 'octocat',
          via: 'terminal',
          shas: { 'zephyrco/ledger': 'a'.repeat(40) },
          note,
        }),
        ...runningAs(stepId, 2),
      ],
    ],
    [
      "a person's note with a choice of proposals",
      'answer-note',
      1,
      (stepId) => [
        eventBuilders['batch.resumed']({ batchId: '12-1', action: 'answer', note }),
        ...running(stepId, session()),
      ],
    ],
    [
      "a route's findings",
      'route',
      2,
      (stepId) => [
        ...running(stepId, session()),
        finished(stepId),
        ...running('taste', session()),
        finished('taste', `blocked (findings): ${note}`),
        ...runningAs(stepId, 2, 'taste'),
      ],
    ],
  ];
  for (const [what, name, attempt, events] of told) {
    it(`leaves out ${what}, which another brewer is given`, async () => {
      const other = await plannedAfter([...ordered, ...events('brew')], 'brew', attempt);
      assert.ok(other.prompt.includes(`name="${name}"`), other.prompt);
      const scout = await plannedAfter([...ordered, ...events('scout')], 'scout', attempt);
      assert.ok(!scout.prompt.includes(`name="${name}"`), scout.prompt);
      assert.ok(!scout.prompt.includes(note), scout.prompt);
    });
  }

  it("is where a findings route from the scout reads the scout's out doc", async () => {
    const scouted = randomUUID();
    const events = [
      ...ordered,
      ...running('scout', scouted),
      finished('scout', 'blocked (findings): a page moved'),
      ...runningAs('brew', 1, 'scout'),
    ];
    const { read } = await plannedAfter(events, 'brew', 1);
    assert.deepEqual(read, [join(folderOf(scouted), 'hop-scout.md')]);
  });
});

describe('foedrum resume of a finished Hop scout', () => {
  const session = randomUUID();
  afterEach(() => rmSync(folderOf(session), { recursive: true, force: true }));

  /** Resumes the finished scout, and checks that claude opens in its folder and in no worktree. */
  const assertOpensInFolder = async (): Promise<void> => {
    const store = openSqliteEventStore(':memory:');
    const log = createCommandLog({
      store,
      recipes: fakeRecipes({ pale: fakeRecipe({ steps: ['scout'], maxAttempts: 1 }) }),
    });
    const [, start] = running('scout', session);
    assert.ok(start);
    for (const command of [
      { kind: 'order', batchId: '12-1', order: { issue: 12 } },
      { kind: 'route', batchId: '12-1', recipe: 'pale', reason: 'label', source: 'label' },
      { kind: 'record', event: start },
      // Its recipe's one step: the batch ends with it.
      { kind: 'finish', ...ref('scout'), ending: { kind: 'succeeded', output: {} } },
    ] as Parameters<typeof log.issue>[0][]) {
      assert.equal(log.issue(command, now).kind, 'accepted', JSON.stringify(command));
    }

    const setup: ResumeSetup = {
      workRoot,
      repositories: [{ repo: 'zephyrco/ledger', tools: [] } as unknown as ServeRepository],
      models,
      brewers,
      claude: join('/bin', 'claude'),
      sandbox: true,
      brewerEnv: { base: {}, forced: {} },
    };
    const folders: string[] = [];
    const shell: ResumeShell = {
      cwd: join('/brewery'),
      running: () => assert.fail('no running batch is taken over'),
      openStore: () => ({ ...store, close: () => {} }),
      setup: async () => ({ kind: 'ready', setup }),
      worktrees: async () => assert.fail('a scout needs no worktree'),
      ...claudeOnDisk,
      writeSettings: () => {},
      writeSystemPrompt: () => {},
      terminal: { tty: true },
      env: {},
      platform: 'linux',
      claude: async (_program, _args, folder) => {
        assert.ok(existsSync(folder), folder);
        folders.push(folder);
        return 0;
      },
      now: () => now,
      heartbeat: () => () => {},
      say: () => {},
      pid: 4242,
    };
    const result = await runResume({ batch: '12-1' }, shell);
    store.close();
    assert.deepEqual(result, { exitCode: 0, stdout: '', stderr: '' });
    assert.deepEqual(folders, [folderOf(session)]);
  };

  it('opens its session in that folder, made again, and recreates no worktree', async () => {
    await assertOpensInFolder();
  });

  it('opens its session in that folder when it still exists', async () => {
    mkdirSync(folderOf(session));
    await assertOpensInFolder();
  });
});
