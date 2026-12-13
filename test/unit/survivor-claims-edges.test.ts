// What a survivor claim does beyond the Gauger's cases (#1810): a claim the engine finds false fails
// the attempt so the finding stays open, claims that name no place or another step claim nothing,
// and a map or a throw that stops a run leaves the finding open with why. A fake git, fake scratch
// trees and a fake test run, as the tests of Brett's own runs have.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { TestRunEnd } from '../../src/checks/check-runner.ts';
import type { AttemptEnd, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { fold } from '../../src/engine/fold.ts';
import { survivorRoundOf } from '../../src/engine/mutant-rounds.ts';
import { BRETT, brettMap } from '../helpers/brett-mutated.ts';
import {
  baseline,
  claim,
  claimEvents,
  claimsOver,
  type Edited,
  GAUGE,
  gaugerAnswering,
  killsSubtraction,
  ran,
  survivedAdd,
  TEST,
} from '../helpers/survivor-claims.ts';

const deadlineAt = '2026-11-03T12:20:00.000Z';

/** The one answer a test expects, or fails. */
const only = (ended: AttemptEnd) => {
  const [answer, ...rest] = ended.survivorAnswers ?? [];
  assert.ok(answer !== undefined && rest.length === 0, JSON.stringify(ended.survivorAnswers));
  return answer;
};

const whyOf = (ended: AttemptEnd): string => {
  const { verdict } = only(ended);
  assert.equal(verdict.kind, 'open');
  return verdict.kind === 'open' ? verdict.why : '';
};

describe('claimed, a claim the engine finds false keeps the finding open', () => {
  it('fails the attempt, retryable, naming the first claim left open and why, and keeps every answer', async () => {
    const runner = gaugerAnswering([claim(TEST, 1), claim(TEST, 2)]);
    const ended = await claimsOver({ runner, runs: killsSubtraction }).end();
    assert.deepStrictEqual(
      ended.survivorAnswers?.map(({ line, verdict }) => [line, verdict.kind]),
      [
        [1, 'killed'],
        [2, 'open'],
      ],
    );
    assert.equal(ended.ending.kind, 'failed');
    assert.ok(ended.ending.kind === 'failed' && ended.ending.retryable);
    assert.match(
      ended.ending.kind === 'failed' ? ended.ending.reason : '',
      /^1 of 2 claimed test files leave their survivor open, the first at src\/add\.mjs:2: no survivor/,
    );
  });

  it('keeps the attempt’s ending when every claim kills its mutant', async () => {
    const runner = gaugerAnswering([claim(TEST)]);
    const ended = await claimsOver({ runner, runs: killsSubtraction }).end();
    assert.equal(ended.ending.kind, 'succeeded');
  });

  it('fails the attempt for a claim whose file does not kill the mutant', async () => {
    const ended = await claimsOver({ runner: gaugerAnswering([claim(TEST)]) }).end();
    assert.match(whyOf(ended), /survived/);
    assert.equal(ended.ending.kind, 'failed');
  });

  it('leaves a claim open when its run timed out, and says so', async () => {
    const timedOut: TestRunEnd = {
      kind: 'ran',
      reading: {
        result: 'killed',
        check: 'test',
        command: 'npm test',
        durationMs: 0,
        killed: 'timed-out',
        tail: '',
      },
      reports: [],
    };
    const runs = (edit: unknown): TestRunEnd => (edit === undefined ? ran(baseline) : timedOut);
    const ended = await claimsOver({ runner: gaugerAnswering([claim(TEST)]), runs }).end();
    assert.match(whyOf(ended), /did not kill the mutant: its run timed out/);
  });

  it('leaves a claim open for a survivor in no module of the map, never killed', async () => {
    const elsewhere = { ...survivedAdd, file: 'lib/add.mjs' };
    const { end } = claimsOver({
      runner: gaugerAnswering([claim(TEST, 1, 'lib/add.mjs')]),
      events: claimEvents([elsewhere]),
      runs: killsSubtraction,
    });
    assert.match(whyOf(await end()), /no test of module "" passed at the baseline/);
  });

  it('leaves a claim open when the survivor’s edit was not recorded, with no run', async () => {
    const { original: _original, ...unrecorded } = survivedAdd;
    const { end, calls } = claimsOver({
      runner: gaugerAnswering([claim(TEST)]),
      events: claimEvents([unrecorded]),
      runs: killsSubtraction,
    });
    assert.match(whyOf(await end()), /edit was not recorded/);
    assert.deepStrictEqual(calls, []);
  });

  it('judges a survivor whose replacement deletes the line, which an empty text records', async () => {
    const deleted = { ...survivedAdd, replacement: '' };
    const { end, calls } = claimsOver({
      runner: gaugerAnswering([claim(TEST)]),
      events: claimEvents([deleted]),
    });
    assert.equal(only(await end()).verdict.kind, 'open');
    assert.equal(calls.length, 2);
  });
});

describe('claimed, two survivors on one line', () => {
  const times: typeof survivedAdd = {
    ...survivedAdd,
    description: 'add multiplies',
    replacement: 'export const add = (a, b) => a * b;',
  };
  const killsBoth = (edit: Edited | undefined): TestRunEnd =>
    edit?.content.includes('a - b') === true || edit?.content.includes('a * b') === true
      ? ran({ ...baseline, 'adds two numbers': 'failed' })
      : ran(baseline);

  it('leaves the claim open when the file kills the first survivor and not the second', async () => {
    const { end, opened } = claimsOver({
      runner: gaugerAnswering([claim(TEST)]),
      events: claimEvents([survivedAdd, times]),
      runs: killsSubtraction,
    });
    assert.match(whyOf(await end()), /did not kill the mutant: it survived/);
    assert.deepStrictEqual(
      opened.map(({ edit }) => edit?.content.includes('a * b')),
      [undefined, false, true],
    );
  });

  it('answers the claim killed when the file kills both survivors', async () => {
    const { end } = claimsOver({
      runner: gaugerAnswering([claim(TEST)]),
      events: claimEvents([survivedAdd, times]),
      runs: killsBoth,
    });
    assert.equal(only(await end()).verdict.kind, 'killed');
  });
});

describe('claimed, a test map that cannot place the file', () => {
  it('leaves the finding open when the repository has no test map, with no run', async () => {
    const { end, calls } = claimsOver({
      runner: gaugerAnswering([claim(TEST)]),
      map: { kind: 'none' },
    });
    assert.match(whyOf(await end()), /acme\/api has no test map/);
    assert.deepStrictEqual(calls, []);
  });

  it('leaves the finding open when the map cannot be read, naming why', async () => {
    const { end, calls } = claimsOver({
      runner: gaugerAnswering([claim(TEST)]),
      map: { kind: 'unreadable', reason: 'it is larger than 99 bytes' },
    });
    assert.match(
      whyOf(await end()),
      /the test map of acme\/api cannot be read: it is larger than 99 bytes/,
    );
    assert.deepStrictEqual(calls, []);
  });

  it('accepts the same file when the map is there, so the refusals are the map’s', async () => {
    const { end } = claimsOver({
      runner: gaugerAnswering([claim(TEST)]),
      map: brettMap,
      runs: killsSubtraction,
    });
    assert.equal(only(await end()).verdict.kind, 'killed');
  });
});

describe('claimed, a throw while judging', () => {
  it('leaves every claim open, naming the throw, and fails the attempt', async () => {
    const { end } = claimsOver({
      runner: gaugerAnswering([claim(TEST, 1), claim(TEST, 2)]),
      testMap: async () => {
        throw new Error('git cannot start');
      },
    });
    const ended = await end();
    const answers = ended.survivorAnswers ?? [];
    assert.deepStrictEqual(
      answers.map(({ line }) => line),
      [1, 2],
    );
    for (const { verdict } of answers) {
      assert.ok(
        verdict.kind === 'open' &&
          /the claim could not be judged: git cannot start/.test(verdict.why),
      );
    }
    assert.equal(ended.ending.kind, 'failed');
  });
});

describe('claimed, which dispositions claim', () => {
  it('a fixed disposition with no place claims nothing', async () => {
    const { end, calls } = claimsOver({
      runner: gaugerAnswering([{ disposition: 'fixed', test: TEST }]),
      runs: killsSubtraction,
    });
    assert.equal((await end()).survivorAnswers, undefined);
    assert.deepStrictEqual(calls, []);
  });

  it('a fixed disposition with a file and no line claims nothing', async () => {
    const { end, calls } = claimsOver({
      runner: gaugerAnswering([{ disposition: 'fixed', file: 'src/add.mjs', test: TEST }]),
      runs: killsSubtraction,
    });
    assert.equal((await end()).survivorAnswers, undefined);
    assert.deepStrictEqual(calls, []);
  });

  it('a claim for another step’s finding claims nothing, and one for the step of the round claims', async () => {
    const other = claimsOver({
      runner: gaugerAnswering([{ ...claim(TEST), step: 'taste' }]),
      runs: killsSubtraction,
    });
    assert.equal((await other.end()).survivorAnswers, undefined);
    assert.deepStrictEqual(other.calls, []);
    const own = claimsOver({
      runner: gaugerAnswering([{ ...claim(TEST), step: BRETT.stepId }]),
      runs: killsSubtraction,
    });
    assert.equal(only(await own.end()).verdict.kind, 'killed');
  });

  it('a round that came back along no survivors claims nothing', async () => {
    const { end, calls } = claimsOver({
      runner: gaugerAnswering([claim(TEST)]),
      events: claimEvents([]),
      runs: killsSubtraction,
    });
    assert.equal((await end()).survivorAnswers, undefined);
    assert.deepStrictEqual(calls, []);
  });
});

describe('claimed, the progress of the attempts it judges', () => {
  const runner = (progress: BrewerRunner['progress']): BrewerRunner => ({
    ...gaugerAnswering([claim(TEST)]),
    progress,
  });

  it('reports an attempt as making progress while its claims are judged, and no more after', async () => {
    const seen: unknown[] = [];
    const judged = claimsOver({
      runner: runner(() => undefined),
      runs: (edit) => {
        seen.push(judged.progress(GAUGE));
        return killsSubtraction(edit);
      },
    });
    assert.equal(judged.progress(GAUGE), undefined);
    await judged.end();
    assert.equal(seen.length, 2);
    assert.deepStrictEqual(
      seen.map((progress) => progress !== undefined),
      [true, true],
    );
    assert.equal(judged.progress(GAUGE), undefined);
  });

  it('gives the runner’s own progress when it has some', () => {
    const own = { lastProgressAt: new Date('2026-11-03T12:05:00.000Z'), turnsWithoutProgress: 3 };
    const { progress } = claimsOver({ runner: runner(() => own) });
    assert.deepStrictEqual(progress(GAUGE), own);
  });
});

describe('survivorRoundOf, the survivors a findings round answers', () => {
  const batchOf = (events: ReturnType<typeof claimEvents>) => fold(events).batches.get('12-1');

  it('names the step that found them, where it tested, and the deadline of the round', () => {
    const round = survivorRoundOf(batchOf(claimEvents([survivedAdd])), GAUGE);
    assert.deepStrictEqual(round, {
      from: 'brett',
      repo: 'acme/api',
      commit: 'c'.repeat(40),
      survivors: [survivedAdd],
      deadlineAt,
    });
  });

  it('is none for a batch that is not known', () => {
    assert.equal(survivorRoundOf(undefined, GAUGE), undefined);
  });

  it('is none for a step or an attempt the batch does not hold', () => {
    const batch = batchOf(claimEvents([survivedAdd]));
    assert.equal(survivorRoundOf(batch, { ...GAUGE, stepId: 'nowhere' }), undefined);
    assert.equal(survivorRoundOf(batch, { ...GAUGE, attempt: 2 }), undefined);
  });

  it('is none for a round no findings route brought back, or one from a step the batch lacks', () => {
    for (const route of [
      { from: 'brett', why: 'failed' },
      { from: 'ghost', why: 'findings' },
    ] as const) {
      const batch = batchOf(claimEvents([survivedAdd], { route }));
      assert.equal(survivorRoundOf(batch, GAUGE), undefined, JSON.stringify(route));
    }
  });

  it('is none while the step it came back from has not finished', () => {
    const batch = batchOf(claimEvents([survivedAdd], { brett: 'running' }));
    assert.equal(survivorRoundOf(batch, GAUGE), undefined);
  });

  it('is none when the step found no survivor', () => {
    const killed = { ...survivedAdd, verdict: { kind: 'killed', by: 'adds two numbers' } } as const;
    assert.equal(survivorRoundOf(batchOf(claimEvents([killed])), GAUGE), undefined);
  });

  it('is none when the step ran in no worktree, so no commit was tested', () => {
    const batch = batchOf(claimEvents([survivedAdd], { brett: 'without a worktree' }));
    assert.equal(survivorRoundOf(batch, GAUGE), undefined);
  });
});
