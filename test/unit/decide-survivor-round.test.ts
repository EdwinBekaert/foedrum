// The round Brett's survivors send back. With test-first on it goes to the Gauger, and nothing
// inside it sends it back again: the findings of the Taster of its tests stay open for the final
// Taster and the batch goes on. With test-first off it goes to the first step the batch ran after
// the Gauger, and Brett's next attempt runs the survivors again.
// The recipe is the default deep-brew, the command log the real one on a store in memory, and the
// prompts are planned on an injected git; no process starts.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import type { OutDocRead } from '../../src/brewers/runner.ts';
import { mutated } from '../../src/checks/mutant-run.ts';
import type { AttemptEnd } from '../../src/engine/brewer-runner.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { ONLY_WHEN_SENT } from '../../src/engine/recipes.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { survivorFinding, survivorText } from '../../src/engine/survivors.ts';
import type { MutantRecord } from '../../src/schemas/events.ts';
import { MutantsOutDoc } from '../../src/schemas/out-doc.ts';
import type { CommitTree } from '../../src/workspace/merge-tree-git.ts';
import { brettMap, CLONE, gitOk } from '../helpers/brett-mutated.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { done } from '../helpers/follow-on-endings.ts';
import { claudeModels } from '../helpers/models.ts';
import { type Mutant, mutantEdit } from '../helpers/mutant-edit.ts';
import { testFirstOffEntry, testFirstOffPlan } from '../helpers/planned-sub-order.ts';
import { mutantRecord } from '../helpers/readings.ts';
import { baseline, code, ran, survivedAdd } from '../helpers/survivor-claims.ts';

const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
const { recipes, brewers } = loaded;

const batchId = '12-1';
const now = new Date('2026-12-22T09:00:00.000Z');
const COMMIT = 'c'.repeat(40);

const survivor = mutantRecord({
  file: 'src/clamp.ts',
  line: 7,
  original: 'if (n > 10) return 10;',
  replacement: 'if (n >= 10) return 10;',
  description: 'clamp at ten',
});

const blockedOn = (
  file: string,
  line: number,
  why: string,
  ofGauger?: readonly number[],
): Ending => ({
  kind: 'blocked',
  blockerKind: 'findings',
  summary: why,
  findings: [{ file, line, severity: 'major', why, introduced: true, confidence: 0.9 }],
  ...(ofGauger === undefined ? {} : { ofGauger }),
});
const lived = blockedOn('src/clamp.ts', 7, 'the tests let a mutant survive: clamp at ten');
const weakTest = blockedOn('test/clamp.test.ts', 4, 'The boundary at ten is never asserted');

describe('the round the mutants step sent back (ADR 2127)', () => {
  let store: EventStore;
  let log: CommandLog;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
  });
  afterEach(() => store.close());

  const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = log.issue(command, now);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  const batch = () => log.state().batches.get(batchId);
  /** The attempts that are scheduled and not yet started, as `step#attempt`. */
  const scheduled = (): string[] =>
    [...(batch()?.steps.values() ?? [])].flatMap((step) =>
      [...step.attempts.values()]
        .filter(({ phase }) => phase === 'scheduled')
        .map(({ attempt }) => `${step.id}#${attempt}`),
    );
  const routeOfLatest = (stepId: string) => {
    const attempts = batch()?.steps.get(stepId)?.attempts;
    return attempts?.get(Math.max(...attempts.keys()))?.route;
  };
  const start = (stepId: string, commit = COMMIT) => {
    const next = scheduled().find((each) => each.startsWith(`${stepId}#`));
    assert.ok(next !== undefined, `${stepId} is scheduled, not ${scheduled().join(', ')}`);
    const ref = { batchId, stepId, attempt: Number(next.slice(stepId.length + 1)) };
    const path = join('/work', `${stepId}-${ref.attempt}`);
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({
        at: '2026-12-22T08:00:00.000Z',
        ...ref,
        session: { id: randomUUID(), agent: 'claude_sub', worktree: path },
        worktree: { repo: 'acme/api', path, branch: `foedrum/12-1/${stepId}`, commit },
      }),
    });
    return ref;
  };
  const run = (
    stepId: string,
    ending: Ending,
    mutants?: readonly MutantRecord[],
    commit?: string,
  ): void => {
    const ref = start(stepId, commit);
    accept({ kind: 'finish', ...ref, ending, ...(mutants === undefined ? {} : { mutants }) });
  };
  /** Runs each scheduled step to a success until `stepId` is among those scheduled. */
  const until = (stepId: string): void => {
    for (let ran = 0; ran < 20; ran++) {
      const waiting = scheduled();
      if (waiting.some((each) => each.startsWith(`${stepId}#`))) return;
      const [next = ''] = waiting;
      run(next.slice(0, next.indexOf('#')), done());
    }
    assert.fail(`the batch never reached ${stepId}: ${JSON.stringify(batch()?.lane)}`);
  };
  const ordered = (): void => {
    accept({ kind: 'order', batchId, order: { issue: 12 } });
    accept({ kind: 'route', batchId, recipe: 'deep-brew', reason: 'label', source: 'label' });
  };
  /** The mutants step's survivor goes back to the Gauger, whose round red proves. */
  const survivorRound = (): void => {
    until('mutants');
    run('mutants', lived, [survivor]);
    run('taste', done());
    assert.deepStrictEqual(routeOfLatest('gauge'), { from: 'mutants', why: 'findings' });
    run('gauge', done());
    run('red', done());
  };
  /** The findings of the Taster of the tests sent nothing back: the code is written next. */
  const wentOn = (): void => {
    assert.equal(batch()?.lane.kind, 'brewing', JSON.stringify(batch()?.lane));
    assert.deepStrictEqual(
      scheduled().map((each) => each.slice(0, each.indexOf('#'))),
      ['implement'],
    );
  };

  /** The prompt of the scheduled attempt of `stepId`, once it started; `outDoc` is each file's read. */
  const promptOf = async (
    stepId: string,
    outDoc: OutDocRead = { kind: 'missing' },
  ): Promise<string> => {
    const ref = start(stepId);
    const plans = createAttemptPlans({
      state: () => log.state(),
      brewers,
      models: claudeModels({
        light: 'claude-haiku-5-5',
        standard: 'claude-sonnet-5-6',
        strong: 'claude-opus-5-6',
      }),
      repoTools: () => [],
      clone: (repo) => join('/clones', repo),
      sandbox: false,
      workRoot: join('/root'),
      env: { base: { PATH: '/usr/bin' }, forced: {} },
      platform: 'linux',
      orderText: async () => 'Clamp at ten.',
      orderComments: async () => [],
      git: async (_cwd, args) => ({
        code: 0,
        stdout: args[0] === 'log' ? 'f00dfee Clamp\n' : 'diff --git a/x b/x\n',
        stderr: '',
      }),
      files: {
        read: (): OutDocRead => outDoc,
        makeFolder: () => {},
      },
      random: () => Buffer.alloc(16, 7),
    });
    const { prompt } = await plans.plan({ ref, limits: plans.limits(ref) });
    return prompt;
  };
  /** The prompt of the scheduled attempt of the final Taster, once it started. */
  const finalPrompt = (): Promise<string> => promptOf('taste');

  it("goes on past taste-tests' findings in a survivor round and keeps them open for the final Taster", async () => {
    ordered();
    survivorRound();
    run('taste-tests', weakTest);
    wentOn();
    until('taste');
    const prompt = await finalPrompt();
    const at = prompt.indexOf('name="earlierFindings">');
    assert.ok(at >= 0, 'the final Taster is given no earlier findings');
    assert.match(
      prompt.slice(at, prompt.indexOf('\n</untrusted-input', at)),
      /major in test\/clamp\.test\.ts:4: The boundary at ten is never asserted\n\s*open/,
    );
  });

  it("goes on past taste-tests' findings in a survivor round when its route has no round left", () => {
    ordered();
    until('taste-tests');
    for (let round = 0; round < 2; round++) {
      run('taste-tests', weakTest);
      run('gauge', done());
      run('red', done());
    }
    run('taste-tests', done());
    survivorRound();
    run('taste-tests', weakTest);
    wentOn();
  });

  it("goes on past taste-tests' findings in a survivor round the red step sent back once", () => {
    ordered();
    until('mutants');
    run('mutants', lived, [survivor]);
    run('taste', done());
    run('gauge', done());
    run('red', {
      kind: 'failed',
      retryable: false,
      reason:
        'the red proof of step gauge failed: new test "clamps" fails on the round\'s own code',
    });
    assert.deepStrictEqual(routeOfLatest('gauge'), { from: 'red', why: 'failed' });
    run('gauge', done());
    run('red', done());
    run('taste-tests', weakTest);
    wentOn();
  });

  it('sends a survivor round back when the failing test is named like the no-kill refusal', () => {
    ordered();
    until('mutants');
    run('mutants', lived, [survivor]);
    run('taste', done());
    run('gauge', done());
    const quoted =
      'the red proof of step gauge failed: no new test fails on a surviving mutant: clamp';
    run('red', {
      kind: 'failed',
      retryable: false,
      reason: `the red proof of step gauge failed: new test "${quoted}" fails on the round's own code`,
    });
    assert.deepStrictEqual(routeOfLatest('gauge'), { from: 'red', why: 'failed' });
    assert.deepStrictEqual(scheduled(), ['gauge#3']);
  });

  it('stops in a survivor round when taste-tests is blocked on something other than findings: regression test', () => {
    ordered();
    survivorRound();
    run('taste-tests', { kind: 'blocked', blockerKind: 'environment', summary: 'no disk left' });
    const lane = batch()?.lane;
    assert.equal(lane?.kind, 'stuck', JSON.stringify(lane));
    assert.deepStrictEqual(lane?.kind === 'stuck' ? lane.reason : undefined, {
      kind: 'blocked',
      stepId: 'taste-tests',
      blockerKind: 'environment',
      summary: 'no disk left',
    });
  });

  it("sends taste-tests' findings back to the Gauger in a round that follows the survivor round: regression test", () => {
    ordered();
    survivorRound();
    run('taste-tests', weakTest);
    wentOn();
    // The survivor round is built, the mutants are gone, and the final Taster, which reads again
    // after those findings, sends a test back.
    until('mutants');
    run('mutants', done());
    until('taste');
    run('taste', blockedOn('test/clamp.test.ts', 4, 'The test cannot fail', [0]));
    assert.deepStrictEqual(routeOfLatest('gauge'), { from: 'taste', why: 'findings' });
    run('gauge', done());
    run('red', done());
    run('taste-tests', weakTest);
    assert.deepStrictEqual(routeOfLatest('gauge'), { from: 'taste-tests', why: 'findings' });
    assert.ok(
      scheduled().some((each) => each.startsWith('gauge#')),
      scheduled().join(', '),
    );
  });

  /** A blocking Brett step's end on `survivors`, as the mutant run words it. */
  const blockedBy = (...survivors: MutantRecord[]): Ending => ({
    kind: 'blocked',
    blockerKind: 'findings',
    summary: `the tests let a mutant survive: ${survivors.map((each) => survivorText(each)).join('; ')}`,
    findings: survivors.map(survivorFinding),
  });
  /** The order is a sub-order of a plan that turns test-first off. */
  const orderedTestFirstOff = (): void => {
    store.withTransaction((tx) => {
      for (const event of testFirstOffPlan()) tx.append(event);
    });
    accept({
      kind: 'order',
      batchId,
      order: { issue: 12 },
      parentBatchId: testFirstOffEntry.batchId,
      plan: testFirstOffEntry,
    });
    accept({ kind: 'route', batchId, recipe: 'deep-brew', reason: 'label', source: 'label' });
  };
  const attemptOf = (stepId: string, attempt: number) => {
    const found = batch()?.steps.get(stepId)?.attempts.get(attempt);
    return found?.phase === 'finished' ? found : undefined;
  };
  const brewingOn = (...next: string[]): void => {
    assert.equal(batch()?.lane.kind, 'brewing', JSON.stringify(batch()?.lane));
    assert.deepStrictEqual(scheduled(), next);
  };

  describe('in a batch with test-first off', () => {
    /** The mutants step blocks on `survivors`, in a batch that skipped the Gauger. */
    const sentBack = (...survivors: MutantRecord[]): void => {
      orderedTestFirstOff();
      until('mutants');
      run('mutants', blockedBy(...survivors), survivors);
      run('taste', done());
    };

    it('sends a survivor to implement, the first step after the skipped gauge that ran, by the route from mutants', () => {
      sentBack(survivor);
      brewingOn('implement#2');
      assert.deepStrictEqual(routeOfLatest('implement'), { from: 'mutants', why: 'findings' });
    });

    it('notes a survivor left after that one round and goes on', () => {
      sentBack(survivor);
      until('mutants');
      run('mutants', blockedBy(survivor), [survivor]);
      run('taste', done());
      brewingOn('open-pull-request#1');
      assert.equal(attemptOf('mutants', 2)?.survivorsNoted, true);
    });

    // What each earlier step's out doc reads as: the Cellarman takes the Maltster's map as one.
    const earlierDoc: OutDocRead = {
      kind: 'text',
      text: '---\n{"status":"done","summary":"Mapped"}\n---\nsrc/add.mjs:1: the sum\n',
    };

    it("gives the Cellarman of that round the survivor's place, edit and bug", async () => {
      sentBack(survivor);
      const prompt = await promptOf('implement', earlierDoc);
      const at = prompt.indexOf('name="route">');
      assert.ok(at >= 0, 'the Cellarman is given no route input');
      const route = prompt.slice(at, prompt.indexOf('\n</untrusted-input', at));
      assert.ok(
        route.includes(
          'src/clamp.ts:7: - if (n > 10) return 10; / + if (n >= 10) return 10;: clamp at ten',
        ),
        route,
      );
    });

    it('tells the Cellarman to add or strengthen a test that catches each survivor and to keep its code', async () => {
      sentBack(survivor);
      const prompt = await promptOf('implement', earlierDoc);
      const told = prompt
        .split('\n\n')
        .find((paragraph) =>
          paragraph
            .split(/(?<=\.)\s+/)
            .some((sentence) =>
              [/surviv/i, /\badd/i, /strengthen/i, /catch/i].every((word) => word.test(sentence)),
            ),
        );
      assert.ok(told !== undefined, 'the Cellarman is told nothing of a test for each survivor');
      assert.match(told, /\bkeep\w*[^.]*\bcode\b/i);
    });

    it('tells the Cellarman to put the test in a test file the batch added or a new one, never to end blocked for an older file', async () => {
      sentBack(survivor);
      const prompt = await promptOf('implement', earlierDoc);
      const at = prompt.indexOf('name="route">');
      assert.ok(at >= 0, 'the Cellarman is given no route input');
      const route = prompt.slice(at, prompt.indexOf('\n</untrusted-input', at));
      assert.match(route, /test file the batch added/i);
      assert.match(route, /\bor (in )?a new (one|test file|file)\b/i);
      assert.match(route, /belongs in an older/i);
      assert.match(route, /\b(do not|never|don't) end blocked\b/i);
    });

    // Brett's next attempt, its session faked: the engine's own runs, on a fake git, fake scratch
    // trees and a fake test run.
    const OWN = 'test/unit/add.test.ts';
    const CLAIMED = 'test/unit/claimed.test.ts';
    const addedClamp: MutantRecord = {
      ...survivedAdd,
      line: 2,
      description: 'clamp at ten',
      original: 'export const clamp = (n) => (n > 10 ? 10 : n);',
      replacement: 'export const clamp = (n) => (n >= 10 ? 10 : n);',
    };

    /** Where Brett tested before the round, when the round moved the code: it held `code`. */
    const TESTED = 'a'.repeat(40);
    /** The commit the round ended at, where Brett's next attempt then runs. */
    const BUILT = 'b'.repeat(40);

    interface NextRun {
      /** What Brett proposes this time. */
      proposed?: readonly Mutant[];
      /** The test file whose run fails on `a - b`; none when nothing catches it. */
      catches?: string;
      /** The text of the mutated file at the attempt's commit. */
      source?: string;
      /** The test files the batch's change adds. */
      tests?: readonly string[];
      /** The commit the attempt runs at. */
      commit?: string;
    }

    const added = (file: string, text: string): string[] => {
      const lines = text.split('\n').filter((line) => line !== '');
      return [
        `diff --git a/${file} b/${file}`,
        'new file mode 100644',
        '--- /dev/null',
        `+++ b/${file}`,
        `@@ -0,0 +1,${lines.length} @@`,
        ...lines.map((line) => `+${line}`),
      ];
    };

    /** Starts Brett's scheduled attempt and runs the engine's mutant run around its session. */
    const mutantsRun = async ({
      proposed = [],
      catches,
      source = code,
      tests = [OWN],
      commit,
    }: NextRun = {}) => {
      const ref = start('mutants', commit);
      const textAt = (at: string): string => (at === TESTED ? code : source);
      const changeTo = (to: string): string =>
        [
          ...added('src/add.mjs', textAt(to)),
          ...tests.flatMap((file) => added(file, 'it();')),
          '',
        ].join('\n');
      // Since the commit Brett tested, the round added one line above the code.
      const roundChange = [
        'diff --git a/src/add.mjs b/src/add.mjs',
        '--- a/src/add.mjs',
        '+++ b/src/add.mjs',
        '@@ -0,0 +1 @@',
        `+${source.split('\n')[0]}`,
        '',
      ].join('\n');
      const edits = new Map<string, string | undefined>();
      const tree: CommitTree = async (at, use, options = {}) => {
        const path = join('/scratch', String(edits.size + 1));
        edits.set(path, options.edit?.rewrite(textAt(at)));
        return use(path);
      };
      const wrapped = mutated({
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
        git: async (_cwd, args) => {
          if (args.includes('diff')) {
            const [from, to = ''] = args
              .flatMap((arg) => arg.split(/\.{2,3}/))
              .filter((arg) => /^[0-9a-f]{40}$/.test(arg));
            return gitOk(from === TESTED ? roundChange : changeTo(to));
          }
          if (args.includes('cat-file')) {
            const [at = ''] = (args.at(-1) ?? '').split(':');
            return gitOk(args.includes('-t') ? 'blob\n' : textAt(at));
          }
          return { code: 128, stdout: '', stderr: `fatal: unexpected git ${args.join(' ')}` };
        },
        clone: () => CLONE,
        testMap: async () => brettMap,
        tree: () => tree,
        testRun: async (where, _modules, _deadline, _signal, scope) => {
          const killed =
            edits.get(where.path)?.includes('a - b') === true &&
            catches !== undefined &&
            scope?.files?.includes(catches) === true;
          const outcome = ran(
            killed ? { ...baseline, 'adds two numbers': 'failed' as const } : baseline,
          );
          return outcome.kind === 'ran' && scope?.files !== undefined
            ? { ...outcome, files: scope.files }
            : outcome;
        },
        platform: 'linux',
        clock: () => now,
      });
      const end = await wrapped.start({
        ref,
        limits: { outDoc: { file: 'mutants.md', schema: MutantsOutDoc }, blocking: true },
      }).ended;
      const records = [...(end.mutants ?? [])].sort((one, other) => one.line - other.line);
      return { ref, end, records };
    };

    /** `sentBack`, then the round and the steps after it, up to Brett's next attempt. */
    const roundBuilt = (answer: Ending, ...survivors: MutantRecord[]): void => {
      sentBack(...survivors);
      run('implement', answer);
      until('mutants');
    };

    const survivedAt = (records: readonly MutantRecord[]): number[] =>
      records.filter(({ verdict }) => verdict.kind === 'survived').map(({ line }) => line);

    it('runs each sent-back survivor again when Brett does not propose it, and notes those still alive', async () => {
      roundBuilt(done(), survivedAdd, addedClamp);
      const { ref, end, records } = await mutantsRun();
      assert.deepStrictEqual(
        records.map(({ line, replacement, verdict }) => [line, replacement, verdict.kind]),
        [
          [1, 'export const add = (a, b) => a - b;', 'survived'],
          [2, 'export const clamp = (n) => (n >= 10 ? 10 : n);', 'survived'],
        ],
      );
      accept({ kind: 'finish', ...ref, ...end });
      brewingOn('taste#2');
      assert.equal(attemptOf('mutants', 2)?.survivorsNoted, true);
    });

    it("records a sent-back survivor the round's test now catches as killed, and goes on", async () => {
      roundBuilt(done(), survivedAdd);
      const { ref, end, records } = await mutantsRun({ catches: OWN });
      assert.deepStrictEqual(
        records.map(({ line, verdict }) => [line, verdict.kind]),
        [[1, 'killed']],
      );
      accept({ kind: 'finish', ...ref, ...end });
      brewingOn('taste#2');
    });

    it('records a sent-back survivor Brett proposes again once', async () => {
      roundBuilt(done(), survivedAdd);
      const { records } = await mutantsRun({ proposed: [mutantEdit({ tests: [OWN] })] });
      assert.deepStrictEqual(
        records.map(({ line, verdict }) => [line, verdict.kind]),
        [[1, 'survived']],
      );
    });

    it('runs a sent-back survivor beside another edit Brett proposes on its line', async () => {
      roundBuilt(done(), survivedAdd);
      const multiplies = mutantEdit({
        replacement: 'export const add = (a, b) => a * b;',
        description: 'add multiplies',
        tests: [OWN],
      });
      const { records } = await mutantsRun({ proposed: [multiplies] });
      assert.deepStrictEqual(
        records.map(({ line, replacement, verdict }) => [replacement, line, verdict.kind]).sort(),
        [
          ['export const add = (a, b) => a * b;', 1, 'survived'],
          ['export const add = (a, b) => a - b;', 1, 'survived'],
        ],
      );
    });

    it('runs a sent-back survivor on the line the round moved it to', async () => {
      orderedTestFirstOff();
      until('mutants');
      run('mutants', blockedBy(survivedAdd), [survivedAdd], TESTED);
      run('taste', done(), undefined, TESTED);
      run('implement', done(), undefined, TESTED);
      until('mutants');
      const { records } = await mutantsRun({ commit: BUILT, source: `// The sum.\n${code}` });
      assert.deepStrictEqual(
        records.map(({ line, replacement, verdict }) => [line, replacement, verdict.kind]),
        [[2, 'export const add = (a, b) => a - b;', 'survived']],
      );
    });

    it('does not run again as a survivor one the round dismissed as equivalent', async () => {
      const dismissal = done([
        { file: 'src/add.mjs', line: 1, disposition: 'dismissed', why: 'the sum is the same' },
      ]);
      roundBuilt(dismissal, survivedAdd, addedClamp);
      const { records } = await mutantsRun();
      assert.deepStrictEqual(survivedAt(records), [2]);
    });

    it('does not run again as a survivor a dismissed one the round moved to another line', async () => {
      orderedTestFirstOff();
      until('mutants');
      run('mutants', blockedBy(survivedAdd), [survivedAdd], TESTED);
      run('taste', done(), undefined, TESTED);
      const dismissal = done([
        { file: 'src/add.mjs', line: 1, disposition: 'dismissed', why: 'the sum is the same' },
      ]);
      run('implement', dismissal, undefined, TESTED);
      until('mutants');
      const { records } = await mutantsRun({ commit: BUILT, source: `// The sum.\n${code}` });
      assert.deepStrictEqual(
        records.map(({ line, verdict }) => [line, verdict.kind]),
        [[2, 'invalid']],
      );
    });

    it('counts a survivor Brett proposes again as alive when there is no test file to run', async () => {
      roundBuilt(done(), survivedAdd);
      const { records } = await mutantsRun({ proposed: [mutantEdit({ tests: [] })], tests: [] });
      assert.deepStrictEqual(
        records.map(({ line, verdict }) => [line, verdict.kind]),
        [[1, 'survived']],
      );
    });

    it('runs each of two sent-back survivors that make the same edit on two lines', async () => {
      roundBuilt(done(), survivedAdd, { ...survivedAdd, line: 3 });
      const { records } = await mutantsRun({ source: `${code}${survivedAdd.original}\n` });
      assert.deepStrictEqual(survivedAt(records), [1, 3]);
    });

    it('does not run a noted survivor again in a later Brett attempt', async () => {
      orderedTestFirstOff();
      until('mutants');
      run('mutants', blockedBy(survivedAdd), [survivedAdd], TESTED);
      run('taste', done(), undefined, TESTED);
      until('mutants');
      run('mutants', blockedBy(survivedAdd), [survivedAdd], TESTED);
      run('taste', blockedOn('src/add.mjs', 1, 'The sum needs a comment'));
      until('mutants');
      const { records } = await mutantsRun({ commit: BUILT, source: `// The sum.\n${code}` });
      // Its verdict is kept from the attempt before, and it is not run a second time beside that.
      assert.deepStrictEqual(
        records.map(({ line, verdict }) => [line, verdict.kind]),
        [[2, 'survived']],
      );
    });

    it('runs a sent-back survivor with the test file the round was found to kill it with', async () => {
      sentBack(survivedAdd);
      const ref = start('implement');
      accept({
        kind: 'finish',
        ...ref,
        ending: done(),
        survivorAnswers: [
          {
            file: 'src/add.mjs',
            line: 1,
            test: CLAIMED,
            verdict: { kind: 'killed', by: 'adds two numbers' },
          },
        ],
      });
      until('mutants');
      const { records } = await mutantsRun({ catches: CLAIMED });
      assert.deepStrictEqual(
        records.map(({ line, verdict }) => [line, verdict.kind]),
        [[1, 'killed']],
      );
    });

    it('counts a sent-back survivor as alive when the change has no test file to run', async () => {
      roundBuilt(done(), survivedAdd);
      const { end, records } = await mutantsRun({ tests: [] });
      assert.deepStrictEqual(survivedAt(records), [1]);
      assert.equal(end.ending.kind, 'blocked');
    });

    it('does not count a sent-back survivor whose line the round rewrote as alive', async () => {
      roundBuilt(done(), survivedAdd);
      const { ref, end, records } = await mutantsRun({
        source: code.replace('a + b', 'b + a'),
      });
      assert.deepStrictEqual(survivedAt(records), []);
      accept({ kind: 'finish', ...ref, ...end });
      brewingOn('taste#2');
    });

    it("runs the sent-back survivors again in a retry of Brett's attempt after the round", async () => {
      roundBuilt(done(), survivedAdd);
      run('mutants', { kind: 'failed', retryable: true, reason: 'the session ended early' });
      brewingOn('mutants#3', 'taste#2');
      const { records } = await mutantsRun();
      assert.deepStrictEqual(survivedAt(records), [1]);
    });

    it("leaves a sent-back survivor to the red proof in a test-first batch's next Brett attempt: regression test", async () => {
      ordered();
      until('mutants');
      run('mutants', blockedBy(survivedAdd), [survivedAdd]);
      run('taste', done());
      brewingOn('gauge#2');
      until('mutants');
      const { end } = await mutantsRun();
      assert.equal(end.ending.kind, 'succeeded');
      assert.equal(end.mutants, undefined);
    });
  });

  describe('in a recipe whose Gauger the batch skipped', () => {
    const skips = { gauge: 'recipe.testFirst' };
    const brett = {
      routes: { mutants: { findings: 'gauge' } },
      blockingBrett: ['mutants'],
      maxRounds: 1,
    };
    const recipesOf = fakeRecipes({
      sentOnly: fakeRecipe({
        ...brett,
        steps: ['gauge', 'blend', 'implement', 'mutants'],
        skips: { ...skips, blend: ONLY_WHEN_SENT },
      }),
      nothingBetween: fakeRecipe({ ...brett, steps: ['map', 'gauge', 'mutants'], skips }),
      tasted: fakeRecipe({
        steps: ['gauge', 'implement', 'taste'],
        routes: { taste: { findings: 'gauge' } },
        skips,
      }),
    });

    beforeEach(() => {
      log = createCommandLog({ store, recipes: recipesOf });
    });

    const routedTo = (recipe: string): void => {
      accept({ kind: 'order', batchId, order: { issue: 12 } });
      accept({ kind: 'route', batchId, recipe, reason: 'label', source: 'label' });
    };
    const stuckOnSkipped = (stepId: string): void => {
      const lane = batch()?.lane;
      assert.deepStrictEqual(lane?.kind === 'stuck' ? lane.reason : lane, {
        kind: 'blocked',
        stepId,
        blockerKind: 'divergence',
        summary: `step ${stepId} routes back to step gauge, which was skipped`,
      });
    };

    it('sends the survivor past a step only a route sends to, which the batch never ran', () => {
      routedTo('sentOnly');
      until('mutants');
      run('mutants', blockedBy(survivor), [survivor]);
      brewingOn('implement#2');
    });

    it('stays Stuck when no step between the skipped gauge and the mutants step ran: regression test', () => {
      routedTo('nothingBetween');
      until('mutants');
      run('mutants', blockedBy(survivor), [survivor]);
      stuckOnSkipped('mutants');
    });

    it('stays Stuck when a step other than a mutant step routes back to the skipped gauge: regression test', () => {
      routedTo('tasted');
      until('taste');
      run('taste', weakTest);
      stuckOnSkipped('taste');
    });
  });
});
