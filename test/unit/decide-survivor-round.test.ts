// Nothing inside the round Brett's survivors sent to the Gauger sends it back again:
// the findings of the Taster of its tests stay open for the final Taster and the batch goes on.
// The recipe is the default deep-brew, the command log the real one on a store in memory, and the
// final Taster's prompt is planned on an injected git; no process starts.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import type { OutDocRead } from '../../src/brewers/claude-runner.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { MutantRecord } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { done } from '../helpers/follow-on-endings.ts';
import { claudeModels } from '../helpers/models.ts';
import { mutantRecord } from '../helpers/readings.ts';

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
  const start = (stepId: string) => {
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
        worktree: { repo: 'acme/api', path, branch: `foedrum/12-1/${stepId}`, commit: COMMIT },
      }),
    });
    return ref;
  };
  const run = (stepId: string, ending: Ending, mutants?: readonly MutantRecord[]): void => {
    const ref = start(stepId);
    accept({ kind: 'finish', ...ref, ending, ...(mutants === undefined ? {} : { mutants }) });
  };
  /** Runs each scheduled step to a success until `stepId` is the one scheduled. */
  const until = (stepId: string): void => {
    for (let ran = 0; ran < 20; ran++) {
      const [next = ''] = scheduled();
      if (next.startsWith(`${stepId}#`)) return;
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

  /** The prompt of the scheduled attempt of the final Taster, once it started. */
  const finalPrompt = async (): Promise<string> => {
    const ref = start('taste');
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
        read: (): OutDocRead => ({ kind: 'missing' }),
        makeFolder: () => {},
      },
      random: () => Buffer.alloc(16, 7),
    });
    const { prompt } = await plans.plan({ ref, limits: plans.limits(ref) });
    return prompt;
  };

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
    run('taste-tests', done());
    // The survivor round is built, the mutants are gone, and the final Taster sends a test back.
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
});
