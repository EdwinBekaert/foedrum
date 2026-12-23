// A survivor a later run of the mutants step dropped, its line rewritten or its file deleted, is not
// filed (#2148): no code of it is left to test. The run is the real one on a fake git, its end goes
// through the real command log on a store in memory, and the mutants effects file on a fake GitHub
// API. No process starts and no test runs.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { mutated } from '../../src/checks/mutant-run.ts';
import type { AttemptEnd } from '../../src/engine/brewer-runner.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { mutantsCapEffects } from '../../src/engine/mutants-cap.ts';
import { pullRequestKey } from '../../src/engine/pull-request.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { MutantRecord } from '../../src/schemas/events.ts';
import { MutantsOutDoc } from '../../src/schemas/out-doc.ts';
import type { Git } from '../../src/workspace/git.ts';
import { brettMap, passingRun } from '../helpers/brett-mutated.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { done } from '../helpers/follow-on-endings.ts';
import { type Mutant, mutantEdit } from '../helpers/mutant-edit.ts';
import { asksForChange, lived } from '../helpers/mutants-cap-endings.ts';
import { mutantsHost } from '../helpers/mutants-host.ts';
import { mutantRecord } from '../helpers/readings.ts';

const web = 'https://github.com/acme/web/pull/31';
const now = new Date('2026-12-20T09:00:00.000Z');
const base = 'a'.repeat(40);
/** Where the run at the cap tested, and where the run after the Taster's round did. */
const tested = 'd'.repeat(40);
const later = 'e'.repeat(40);

/** Brett's survivors go back to `implement` once, and so do the findings of `taste`. */
const recipes = fakeRecipes({
  tasted: fakeRecipe({
    steps: ['implement', 'brett', 'taste'],
    blockingBrett: ['brett'],
    routes: { brett: { findings: 'implement' }, taste: { findings: 'implement' } },
    maxRounds: 1,
    pullRequests: [web],
  }),
});

/** The survivor the later run keeps: no run of the step touches its line. */
const stays = mutantRecord({
  file: 'src/add.mjs',
  line: 1,
  original: 'export const one = 1;',
  replacement: 'export const one = 0;',
  description: 'one is zero',
});
const survivorIn = (file: string, line: number): MutantRecord =>
  mutantRecord({
    file,
    line,
    original: 'export const two = 2;',
    replacement: 'export const two = 3;',
    description: 'two is three',
  });

const ONE = 'export const one = 1;\n';

describe('mutantsCapEffects, a survivor a later run of the step dropped (#2148)', () => {
  let store: EventStore;
  let log: CommandLog;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    accept({ kind: 'order', batchId: '12-1', order: { issue: 12 } });
    accept({
      kind: 'route',
      batchId: '12-1',
      recipe: 'tasted',
      reason: 'label',
      source: 'label',
    });
  });
  afterEach(() => store.close());

  const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = log.issue(command, now);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  /** The scheduled attempt of `stepId`, started in a worktree at `commit`. */
  const start = (stepId: string, commit: string) => {
    const attempts = log.state().batches.get('12-1')?.steps.get(stepId)?.attempts;
    const attempt = Math.max(...(attempts?.keys() ?? []));
    assert.equal(attempts?.get(attempt)?.phase, 'scheduled', `${stepId} is scheduled`);
    const ref = { batchId: '12-1', stepId, attempt };
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({
        at: '2026-12-20T08:00:00.000Z',
        ...ref,
        worktree: { repo: 'acme/web', path: `/w/${stepId}`, branch: stepId, commit },
      }),
    });
    return ref;
  };
  const run = (
    stepId: string,
    ending: Ending,
    { commit = base, mutants }: { commit?: string; mutants?: readonly MutantRecord[] } = {},
  ): void => {
    const ref = start(stepId, commit);
    accept({ kind: 'finish', ...ref, ending, ...(mutants === undefined ? {} : { mutants }) });
  };

  /**
   * The batch whose `dropped` survivor Brett left at the cap, and whose run after the Taster's round
   * reads `diff` of what changed since and runs the `proposed` mutants, which no test catches, then
   * merged; the issues and comments filed for it.
   */
  const filedAfter = async (
    dropped: MutantRecord,
    diff: readonly string[],
    contents: Record<string, string>,
    proposed: readonly Mutant[] = [],
  ): Promise<string> => {
    const survivors = [stays, dropped];
    run('implement', done());
    run('brett', lived(survivors), { commit: base, mutants: survivors });
    run('implement', done());
    run('brett', lived(survivors), { commit: tested, mutants: survivors });
    run('taste', asksForChange, { commit: tested });
    run('implement', done(), { commit: tested });

    const git: Git = async (_cwd, args) => {
      if (args.includes('cat-file')) {
        const content = contents[args.at(-1) ?? ''];
        if (content !== undefined) return { code: 0, stdout: content, stderr: '' };
      } else if (args.includes('diff')) {
        const round = args.includes('--no-color') && args.includes(tested);
        return { code: 0, stdout: round ? [...diff, ''].join('\n') : '', stderr: '' };
      }
      return { code: 128, stdout: '', stderr: `fatal: unexpected git ${args.join(' ')}` };
    };
    const ref = start('brett', later);
    const {
      session: _session,
      receipt: _receipt,
      outDoc: _outDoc,
      ...end
    } = await mutated({
      runner: {
        start: () => ({
          ended: Promise.resolve<AttemptEnd>({
            ending: {
              kind: 'succeeded',
              output: {
                status: 'done',
                summary: 'Mutants',
                mutants: proposed.map((each) => ({ ...each })),
              },
            },
          }),
          stop: () => {},
        }),
        progress: () => undefined,
      },
      state: () => log.state(),
      mutates: () => true,
      git,
      clone: () => '/clone',
      testMap: async () => brettMap,
      // Every run passes, so a proposed mutant survives; with none proposed, nothing runs.
      tree: () => async (_commit, use) => use('/scratch'),
      testRun: async () => {
        assert.ok(proposed.length > 0, 'no test runs for a run that proposes no mutant');
        return passingRun;
      },
      platform: 'linux',
      clock: () => now,
    }).start({
      ref,
      limits: { outDoc: { file: 'mutants.md', schema: MutantsOutDoc }, blocking: true },
    }).ended;
    assert.deepStrictEqual(
      end.mutants?.map(({ description, verdict }) => [description, verdict.kind]),
      ['one is zero', ...proposed.map(({ description }) => description)].map((description) => [
        description,
        'survived',
      ]),
      'the later run keeps the one survivor whose line it left, beside those it found',
    );
    accept({ kind: 'finish', ...ref, ...end });
    run('taste', done(), { commit: later });
    accept({
      kind: 'record',
      event: eventBuilders['effect.applied']({
        key: effectKey.encode(pullRequestKey('12-1')),
        result: web,
      }),
    });
    accept({
      kind: 'record',
      event: eventBuilders['pull_request.ended']({
        batchId: '12-1',
        pullRequest: web,
        state: 'merged',
      }),
    });

    const { host, issues, comments } = mutantsHost();
    const effects = mutantsCapEffects({ recipes, host, subOrderLines: 1500 });
    for (const key of effects.due(log.state(), '12-1')) {
      const encoded = effectKey.encode(key);
      if (log.state().effects.has(encoded)) continue;
      await effects.target.find(encoded);
      const result = await effects.target.apply(encoded);
      accept({ kind: 'record', event: eventBuilders['effect.applied']({ key: encoded, result }) });
    }
    return [...issues(), ...comments].map(({ body }) => body ?? '').join('\n');
  };

  it('files no survivor whose line a later run found rewritten', async () => {
    const filed = await filedAfter(
      survivorIn('src/add.mjs', 2),
      [
        'diff --git a/src/add.mjs b/src/add.mjs',
        '--- a/src/add.mjs',
        '+++ b/src/add.mjs',
        '@@ -2 +2 @@',
        '-export const two = 2;',
        '+export const two = 1 + 1;',
      ],
      {
        [`${tested}:src/add.mjs`]: `${ONE}export const two = 2;\n`,
        [`${later}:src/add.mjs`]: `${ONE}export const two = 1 + 1;\n`,
      },
    );
    assert.match(filed, /one is zero/);
    assert.doesNotMatch(filed, /two is three/);
  });

  it('files a new survivor of a line a later run found rewritten, and not the old one on it', async () => {
    const filed = await filedAfter(
      survivorIn('src/add.mjs', 2),
      [
        'diff --git a/src/add.mjs b/src/add.mjs',
        '--- a/src/add.mjs',
        '+++ b/src/add.mjs',
        '@@ -2 +2 @@',
        '-export const two = 2;',
        '+export const two = 1 + 1;',
      ],
      {
        [`${tested}:src/add.mjs`]: `${ONE}export const two = 2;\n`,
        [`${later}:src/add.mjs`]: `${ONE}export const two = 1 + 1;\n`,
        // What `git cat-file -t` says of the test file the new mutant names.
        [`${later}:test/add.test.mjs`]: 'blob\n',
      },
      [
        mutantEdit({
          line: 2,
          original: 'export const two = 1 + 1;',
          replacement: 'export const two = 1 - 1;',
          description: 'two is zero',
          tests: ['test/add.test.mjs'],
        }),
      ],
    );
    assert.match(filed, /src\/add\.mjs:2: .*two is zero/);
    assert.doesNotMatch(filed, /two is three/);
  });

  it('files no survivor whose file a later run found deleted', async () => {
    const filed = await filedAfter(
      survivorIn('src/gone.mjs', 1),
      [
        'diff --git a/src/gone.mjs b/src/gone.mjs',
        'deleted file mode 100644',
        '--- a/src/gone.mjs',
        '+++ /dev/null',
        '@@ -1 +0,0 @@',
        '-export const two = 2;',
      ],
      {},
    );
    assert.match(filed, /one is zero/);
    assert.doesNotMatch(filed, /two is three/);
  });

  it('files a survivor whose line a later run found moved within its file', async () => {
    const [two, three] = ['export const two = 2;', 'export const three = 3;'];
    const filed = await filedAfter(
      survivorIn('src/add.mjs', 2),
      [
        'diff --git a/src/add.mjs b/src/add.mjs',
        '--- a/src/add.mjs',
        '+++ b/src/add.mjs',
        '@@ -2 +1,0 @@',
        `-  ${two}`,
        '@@ -3,0 +3 @@',
        `+${two}`,
      ],
      {
        [`${tested}:src/add.mjs`]: `${ONE}  ${two}\n${three}\n`,
        [`${later}:src/add.mjs`]: `${ONE}${three}\n${two}\n`,
      },
    );
    assert.match(filed, /two is three/);
  });

  it('files a survivor whose line a later run found moved to another file', async () => {
    const filed = await filedAfter(
      survivorIn('src/old.mjs', 1),
      [
        'diff --git a/src/new.mjs b/src/new.mjs',
        'new file mode 100644',
        '--- /dev/null',
        '+++ b/src/new.mjs',
        '@@ -0,0 +1 @@',
        '+  export const two = 2;',
        'diff --git a/src/old.mjs b/src/old.mjs',
        'deleted file mode 100644',
        '--- a/src/old.mjs',
        '+++ /dev/null',
        '@@ -1 +0,0 @@',
        '-export const two = 2;',
      ],
      {},
    );
    assert.match(filed, /two is three/);
  });
});
