// An attempt's receipt as a person reads it (ADR 0181): one line per attempt, a batch's
// total, in the status comment and in `foedrum status`. Plain folded batches, no process.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatStatus } from '../../src/cli/status.ts';
import { type Attempt, type Batch, emptyState, type Step } from '../../src/engine/fold.ts';
import { brewedOf, receiptParts, receiptsOf, totalParts } from '../../src/engine/receipt.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import { Receipt, type Usage } from '../../src/schemas/events.ts';
import { baselineRecord, withBaselines } from '../helpers/baselines.ts';
import { exitedReading, mutantRecord } from '../helpers/readings.ts';

const at = '2026-10-24T09:00:00.000Z';
/** The time `ms` after the order, as an event writes it. */
const later = (ms: number): string => new Date(Date.parse(at) + ms).toISOString();
const tokens = (total: number): Usage => ({
  inputTokens: 1000,
  outputTokens: 39_000,
  cacheReadTokens: total - 140_000,
  cacheWriteTokens: 100_000,
});
/** A receipt as the event store reads it, with the cost an older event may still hold. */
const receipt = (more: Partial<Receipt> = {}): Receipt =>
  Receipt.parse({
    complete: true,
    durationMs: 158_000,
    apiDurationMs: 120_000,
    turns: 31,
    costUsd: 0.8215,
    edits: 4,
    toolErrors: [],
    denied: [],
    ...more,
  });
const finished = (attempt: number, more: Partial<Extract<Attempt, { phase: 'finished' }>> = {}) =>
  ({
    phase: 'finished',
    attempt,
    deadlineAt: at,
    startedAt: at,
    finishedAt: at,
    outcome: { kind: 'failed', retryable: true, reason: 'crash' },
    ...more,
  }) satisfies Attempt;
const step = (id: string, ...attempts: Attempt[]): [string, Step] => [
  id,
  { id, attempts: new Map(attempts.map((each) => [each.attempt, each])), inputs: [] },
];
const batch = (fields: Partial<Batch> = {}): Batch => ({
  id: '7-1',
  issue: 7,
  recipe: { name: 'nip', reason: 'label', source: 'label' },
  lane: { kind: 'brewing' },
  steps: new Map(),
  rewinds: [],
  ...fields,
});

describe('receiptParts', () => {
  it('shows the duration, turns, tokens and the denials with what was refused, never a cost', () => {
    const denied = [{ tool: 'Bash', count: 2, refused: ['git push'] }];
    assert.deepEqual(receiptParts(receipt({ denied }), tokens(1_340_000)), [
      '2m 38s',
      '31 turns',
      '1.34M tokens',
      '2 denied (Bash: git push)',
    ]);
  });

  it('leaves out what an incomplete receipt does not have, and says it is incomplete', () => {
    const seen = receipt({ complete: false, durationMs: 45_400, turns: 1 });
    delete seen.apiDurationMs;
    assert.deepEqual(receiptParts(seen, undefined), ['45s', '1 turn', 'incomplete']);
  });

  it('writes small and large amounts readably', () => {
    const small = receiptParts(receipt({ durationMs: 3_725_000 }), {
      inputTokens: 2,
      outputTokens: 4,
      cacheReadTokens: 1670,
      cacheWriteTokens: 2452,
    });
    assert.deepEqual(small, ['1h 2m', '31 turns', '4.13k tokens']);
    const tiny = receiptParts(receipt({ durationMs: 0 }), {
      inputTokens: 1,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    });
    assert.deepEqual(tiny, ['0s', '31 turns', '1 token']);
  });

  // Rounded to three digits, 999,600 is a million.
  it('writes a count that rounds to a thousand thousands in millions', () => {
    const near = receiptParts(receipt(), tokens(999_600));
    assert.equal(near[2], '1M tokens');
    assert.equal(receiptParts(receipt(), tokens(999_400))[2], '999k tokens');
  });

  // The edge of a minute.
  it('writes a whole minute in minutes', () => {
    assert.equal(receiptParts(receipt({ durationMs: 59_400 }), undefined)[0], '59s');
    assert.equal(receiptParts(receipt({ durationMs: 60_000 }), undefined)[0], '1m 0s');
  });

  it('names each denied family, and shows the refused prefixes through told', () => {
    const denied = [
      { tool: 'Write', count: 1, refused: [] },
      { tool: 'Bash', count: 2, refused: ['git push', 'npm publish'] },
    ];
    const parts = receiptParts(receipt({ denied }), undefined, (text) => `<${text}>`);
    assert.equal(parts.at(-1), '3 denied (<Write>; <Bash>: <git push>, <npm publish>)');
  });
});

describe("a batch's receipts", () => {
  // Ordered at `at`; the last attempt that ended did so three minutes later, and the one that is
  // running started then.
  const ran = batch({
    orderedAt: at,
    steps: new Map([
      step(
        'plan',
        finished(1, {
          finishedAt: later(20_000),
          receipt: receipt({ durationMs: 20_000, turns: 5 }),
          usage: tokens(200_000),
        }),
      ),
      step(
        'implement',
        finished(1, {
          finishedAt: later(180_000),
          receipt: receipt({ denied: [{ tool: 'Bash', count: 2, refused: ['git push'] }] }),
          usage: tokens(1_340_000),
        }),
        // A finished attempt from before receipts, and a running one: neither has a receipt.
        finished(2, { finishedAt: later(180_000) }),
        { phase: 'started', attempt: 3, deadlineAt: at, startedAt: later(180_000) },
      ),
    ]),
    path: [
      { stepId: 'plan', attempt: 1 },
      { stepId: 'implement', attempt: 1 },
      { stepId: 'implement', attempt: 2 },
      { stepId: 'implement', attempt: 3 },
    ],
  });

  it('lists the attempts with a receipt in the order they ran', () => {
    assert.deepEqual(
      receiptsOf(ran).map(({ stepId, attempt }) => `${stepId} #${attempt}`),
      ['plan #1', 'implement #1'],
    );
  });

  // A route back runs a step again after another one.
  it('follows the path where it goes back to a step, not the order of the steps', () => {
    const back = batch({
      steps: new Map([
        step('implement', finished(1, { receipt: receipt() }), finished(2, { receipt: receipt() })),
        step('review', finished(1, { receipt: receipt() })),
      ]),
      path: [
        { stepId: 'implement', attempt: 1 },
        { stepId: 'review', attempt: 1 },
        { stepId: 'implement', attempt: 2 },
      ],
    });
    assert.deepEqual(
      receiptsOf(back).map(({ stepId, attempt }) => `${stepId} #${attempt}`),
      ['implement #1', 'review #1', 'implement #2'],
    );
  });

  // A resumed run reports its session's cost so far, which no line shows; its tokens are its own
  // run's usage.
  it("shows a resumed attempt's own tokens, and no cost for its session", () => {
    const sessionOf = { session: { id: 's1', agent: 'claude_sub', worktree: '/work/7-1' } };
    const ran = batch({
      orderedAt: at,
      steps: new Map([
        step(
          'implement',
          finished(1, {
            ...sessionOf,
            finishedAt: later(160_000),
            receipt: receipt(),
            usage: tokens(200_000),
          }),
          finished(2, {
            ...sessionOf,
            finishedAt: later(320_000),
            receipt: receipt({ resumed: true }),
            usage: tokens(1_340_000),
          }),
        ),
      ]),
      path: [
        { stepId: 'implement', attempt: 1 },
        { stepId: 'implement', attempt: 2 },
      ],
    });
    assert.match(
      renderStatus(ran, ['implement']),
      /^- `implement #2` · 2m 38s · 31 turns · 1\.34M tokens$/m,
    );
    assert.deepEqual(totalParts(ran), [
      '2 attempts',
      '5m 20s wall (brewers 5m 16s, engine 0s)',
      '62 turns',
      '1.54M tokens (output 78k, cache read 1.26M, cache write 200k, fresh input 2k)',
    ]);
  });

  // The receipt says why the attempt went on in the session before it.
  it('ends the receipt line of an attempt that resumed after the turn budget with it', () => {
    const id = 's1';
    const ran = batch({
      steps: new Map([
        step(
          'gauge',
          finished(1, {
            session: { id, agent: 'claude_sub', worktree: '/work/7-1' },
            receipt: receipt(),
            outcome: { kind: 'failed', retryable: true, reason: 'budget', overran: 'turns' },
          }),
          finished(2, {
            session: { id, agent: 'claude_sub', resumes: id, worktree: '/work/7-1' },
            receipt: receipt(),
          }),
        ),
      ]),
      path: [
        { stepId: 'gauge', attempt: 1 },
        { stepId: 'gauge', attempt: 2 },
      ],
    });
    const text = renderStatus(ran, ['gauge']);
    assert.match(text, /^- `gauge #1` · 2m 38s · 31 turns$/m);
    assert.match(text, /^- `gauge #2` · 2m 38s · 31 turns · resumed after the turn budget$/m);
  });

  // The wall time from the order to the last end, split into the brewers' sessions and
  // the engine's work, then the turns, and the tokens by kind.
  it('sums them, with the wall time from the order split into brewers and the engine', () => {
    assert.deepEqual(totalParts(ran), [
      '2 attempts',
      '3m 0s wall (brewers 2m 58s, engine 0s)',
      '36 turns',
      '1.54M tokens (output 78k, cache read 1.26M, cache write 200k, fresh input 2k)',
      '2 denied',
    ]);
  });

  it('counts the wall time to now while an attempt runs', () => {
    const parts = totalParts(ran, new Date(later(600_000)));
    assert.equal(parts[1], '10m 0s wall (brewers 2m 58s, engine 0s)');
  });

  it('counts the wall time to the end of a batch no attempt of which runs, whenever it is asked', () => {
    const ended = batch({
      orderedAt: at,
      steps: new Map([
        step(
          'plan',
          finished(1, { finishedAt: later(90_000), receipt: receipt({ durationMs: 60_000 }) }),
        ),
      ]),
      path: [{ stepId: 'plan', attempt: 1 }],
    });
    const parts = totalParts(ended, new Date(later(7_200_000)));
    assert.equal(parts[1], '1m 30s wall (brewers 1m 0s, engine 0s)');
  });

  // The status comment gets no `now`; its wall time runs to the latest event, the
  // start of an attempt that runs when that came after the last end.
  it('counts the wall time without a time given to the start of an attempt that runs', () => {
    const running = batch({
      orderedAt: at,
      steps: new Map([
        step(
          'plan',
          finished(1, { finishedAt: later(90_000), receipt: receipt({ durationMs: 60_000 }) }),
          { phase: 'started', attempt: 2, deadlineAt: at, startedAt: later(240_000) },
        ),
      ]),
      path: [
        { stepId: 'plan', attempt: 1 },
        { stepId: 'plan', attempt: 2 },
      ],
    });
    assert.equal(totalParts(running)[1], '4m 0s wall (brewers 1m 0s, engine 0s)');
  });

  // An attempt a Stuck or a stop abandoned does not run, though its batch brews.
  it('counts the wall time of a brewing batch whose started attempt was abandoned to its last time', () => {
    const abandoned = batch({
      orderedAt: at,
      steps: new Map([
        step(
          'plan',
          finished(1, { finishedAt: later(90_000), receipt: receipt({ durationMs: 60_000 }) }),
          {
            phase: 'started',
            attempt: 2,
            deadlineAt: at,
            startedAt: later(120_000),
            abandoned: true,
          },
        ),
      ]),
      path: [
        { stepId: 'plan', attempt: 1 },
        { stepId: 'plan', attempt: 2 },
      ],
    });
    const parts = totalParts(abandoned, new Date(later(7_200_000)));
    assert.equal(parts[1], '2m 0s wall (brewers 1m 0s, engine 0s)');
  });

  // A Stuck abandons the attempt that ran, which never finishes; the wall time ends
  // when the batch went Stuck, not at that attempt's start.
  it('counts the wall time of a batch Stuck while an attempt ran to when it went Stuck', () => {
    const stuck = batch({
      orderedAt: at,
      lane: {
        kind: 'stuck',
        reason: { kind: 'deadline_passed', stepId: 'plan', deadlineAt: at },
        options: ['retry', 'cancel'],
        remindAt: later(86_400_000),
      },
      stoppedAt: later(900_000),
      steps: new Map([
        step(
          'plan',
          finished(1, { finishedAt: later(90_000), receipt: receipt({ durationMs: 60_000 }) }),
          {
            phase: 'started',
            attempt: 2,
            deadlineAt: at,
            startedAt: later(120_000),
            abandoned: true,
          },
        ),
      ]),
      path: [
        { stepId: 'plan', attempt: 1 },
        { stepId: 'plan', attempt: 2 },
      ],
    });
    assert.equal(totalParts(stuck)[1], '15m 0s wall (brewers 1m 0s, engine 0s)');
    assert.equal(totalParts(stuck, new Date(later(7_200_000)))[1], totalParts(stuck)[1]);
  });

  // A Stuck that a retry ended is no end once a later attempt finished after it.
  it('counts the wall time to an attempt that finished after an earlier Stuck', () => {
    const resumed = batch({
      orderedAt: at,
      lane: { kind: 'on_tap', pullRequests: [] },
      stoppedAt: later(600_000),
      steps: new Map([
        step(
          'plan',
          finished(1, { finishedAt: later(90_000), receipt: receipt({ durationMs: 60_000 }) }),
          finished(2, { finishedAt: later(1_500_000), receipt: receipt({ durationMs: 60_000 }) }),
        ),
      ]),
      path: [
        { stepId: 'plan', attempt: 1 },
        { stepId: 'plan', attempt: 2 },
      ],
    });
    assert.equal(totalParts(resumed)[1], '25m 0s wall (brewers 2m 0s, engine 0s)');
  });

  // A cancel leaves an attempt that ran started (the fold abandons none), and the
  // batch has ended: its wall time stops at its last attempt's time, however late it is asked.
  it('counts the wall time of a cancelled batch to its last time, though an attempt stayed started', () => {
    const cancelled = batch({
      orderedAt: at,
      lane: { kind: 'cancelled', by: 'someone', via: 'terminal' },
      steps: new Map([
        step(
          'plan',
          finished(1, { finishedAt: later(90_000), receipt: receipt({ durationMs: 60_000 }) }),
          { phase: 'started', attempt: 2, deadlineAt: at, startedAt: later(120_000) },
        ),
      ]),
      path: [
        { stepId: 'plan', attempt: 1 },
        { stepId: 'plan', attempt: 2 },
      ],
    });
    const parts = totalParts(cancelled, new Date(later(7_200_000)));
    assert.equal(parts[1], '2m 0s wall (brewers 1m 0s, engine 0s)');
  });

  it('writes the tokens of each kind as small and large amounts, and a kind with none as 0', () => {
    const small = batch({
      steps: new Map([
        step(
          'plan',
          finished(1, {
            receipt: receipt(),
            usage: {
              inputTokens: 2,
              outputTokens: 4,
              cacheReadTokens: 1670,
              cacheWriteTokens: 2452,
            },
          }),
        ),
      ]),
      path: [{ stepId: 'plan', attempt: 1 }],
    });
    assert.equal(
      totalParts(small).at(-1),
      '4.13k tokens (output 4, cache read 1.67k, cache write 2.45k, fresh input 2)',
    );
    const one = batch({
      steps: new Map([
        step(
          'plan',
          finished(1, {
            receipt: receipt(),
            usage: { inputTokens: 1, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
          }),
        ),
      ]),
      path: [{ stepId: 'plan', attempt: 1 }],
    });
    assert.equal(
      totalParts(one).at(-1),
      '1 token (output 0, cache read 0, cache write 0, fresh input 1)',
    );
  });

  // A part with nothing to show is left out of the total too.
  it('leaves out of the total what no receipt measured', () => {
    const seen = receipt({ complete: false, turns: 2 });
    delete seen.durationMs;
    const unmeasured = batch({
      steps: new Map([step('plan', finished(1, { receipt: seen }))]),
      path: [{ stepId: 'plan', attempt: 1 }],
    });
    assert.deepEqual(totalParts(unmeasured), ['1 attempt', '2 turns']);
  });

  it('has no total without a receipt', () => {
    const unreceipted = batch({
      steps: new Map([step('plan', finished(1))]),
      path: [{ stepId: 'plan', attempt: 1 }],
    });
    assert.deepEqual(totalParts(unreceipted), []);
  });

  // The pull request's one line of how it was brewed counts what the total counts.
  it('counts the attempts with a receipt, the time of the brewers, and the tokens, for the pull request', () => {
    assert.deepEqual(brewedOf(ran), { attempts: 2, brewersMs: 178_000, tokens: 1_540_000 });
  });

  it('leaves the tokens out of what a pull request counts when no receipt recorded its usage', () => {
    const unmetered = batch({
      steps: new Map([step('plan', finished(1, { receipt: receipt({ durationMs: 60_000 }) }))]),
      path: [{ stepId: 'plan', attempt: 1 }],
    });
    assert.deepEqual(brewedOf(unmetered), { attempts: 1, brewersMs: 60_000 });
  });

  it('counts an attempt that only the engine worked in, and leaves the brewers time out', () => {
    const checked = batch({
      steps: new Map([
        step(
          'green',
          finished(1, { readings: [exitedReading({ check: 'test', durationMs: 5_000 })] }),
        ),
      ]),
      path: [{ stepId: 'green', attempt: 1 }],
    });
    assert.deepEqual(brewedOf(checked), { attempts: 1 });
  });

  it('has nothing to count for a batch without a receipt line', () => {
    const unreceipted = batch({
      steps: new Map([step('plan', finished(1))]),
      path: [{ stepId: 'plan', attempt: 1 }],
    });
    assert.equal(brewedOf(unreceipted), undefined);
  });

  it('shows one receipt line per attempt in the status comment, under Receipts', () => {
    const text = renderStatus(ran, ['plan', 'implement']);
    const lines = text.split('\n');
    const from = lines.indexOf('**Receipts**');
    assert.ok(from > 0, text);
    assert.deepEqual(lines.slice(from + 1, from + 3), [
      '- `plan #1` · 20s · 5 turns · 200k tokens',
      '- `implement #1` · 2m 38s · 31 turns · 1.34M tokens · 2 denied (Bash: git push)',
    ]);
  });

  // The list ends with the batch's total, which grows as receipts come in.
  it('ends the Receipts list with the total of the batch', () => {
    const lines = renderStatus(ran, ['plan', 'implement']).split('\n');
    const from = lines.indexOf('**Receipts**');
    assert.ok(from > 0);
    assert.equal(
      lines[from + 3],
      '- **Total** · 2 attempts · 3m 0s wall (brewers 2m 58s, engine 0s) · 36 turns · 1.54M tokens (output 78k, cache read 1.26M, cache write 200k, fresh input 2k) · 2 denied',
    );
    assert.ok([undefined, ''].includes(lines[from + 4]), lines[from + 4]);
  });

  it('shows no Receipts section without a receipt', () => {
    const unreceipted = batch({
      steps: new Map([step('plan', finished(1))]),
      path: [{ stepId: 'plan', attempt: 1 }],
    });
    const text = renderStatus(unreceipted, ['plan']);
    assert.doesNotMatch(text, /Receipts/);
    assert.match(text, /^- ❌ `plan`: attempt 1 failed: crash$/m);
  });

  it('shows at most 30 receipt lines in the status comment, and counts the rest', () => {
    const many = Array.from({ length: 32 }, (_, index) =>
      finished(index + 1, { receipt: receipt() }),
    );
    const text = renderStatus(
      batch({
        steps: new Map([step('brew', ...many)]),
        path: many.map(({ attempt }) => ({ stepId: 'brew', attempt })),
      }),
      ['brew'],
    );
    const shown = text.split('\n').filter((line) => /^- `brew #\d+` · /.test(line));
    assert.equal(shown.length, 30);
    assert.match(text, /^- and 2 more$/m);
    // The total is over every attempt, not the lines shown.
    assert.match(text, /^- \*\*Total\*\* · 32 attempts · /m);
  });

  // A refused prefix is model output: it is escaped as every text a brewer wrote.
  it('escapes a refused prefix in the status comment', () => {
    const denied = [{ tool: 'Bash', count: 1, refused: ['rm -_x_'] }];
    const text = renderStatus(
      batch({
        steps: new Map([step('brew', finished(1, { receipt: receipt({ denied }) }))]),
        path: [{ stepId: 'brew', attempt: 1 }],
      }),
      ['brew'],
    );
    assert.match(text, /1 denied \(Bash: rm -\\_x\\_\)/);
  });

  // A pipe on Windows decodes the terminal's output with its code page, so the
  // terminal's line is ASCII; the status comment keeps its middle dot.
  it("adds each batch's total to its row in foedrum status, labelled as the batch's, in ASCII", () => {
    const state = { ...emptyState, batches: new Map([[ran.id, ran]]) };
    const row = formatStatus(state)
      .split('\n')
      .find((line) => line.trimStart().startsWith('7-1'));
    assert.match(
      row ?? '',
      /running\s+implement #3 started; batch total: 2 attempts \/ 3m 0s wall \(brewers 2m 58s, engine 0s\) \/ 36 turns \/ 1\.54M tokens \(output 78k, cache read 1\.26M, cache write 200k, fresh input 2k\) \/ 2 denied$/,
    );
    assert.match(row ?? '', /^[\x20-\x7e]*$/);
  });

  it("counts the wall time of a batch's total in foedrum status to the time it is given", () => {
    const state = { ...emptyState, batches: new Map([[ran.id, ran]]) };
    const row = formatStatus(state, [], new Map(), [], new Date(later(600_000)))
      .split('\n')
      .find((line) => line.trimStart().startsWith('7-1'));
    assert.match(
      row ?? '',
      /; batch total: 2 attempts \/ 10m 0s wall \(brewers 2m 58s, engine 0s\) \/ 36 turns/,
    );
  });

  it('shows no dollar amount in the status comment or foedrum status (ADR 0181)', () => {
    const state = { ...emptyState, batches: new Map([[ran.id, ran]]) };
    assert.doesNotMatch(renderStatus(ran, ['plan', 'implement']), /\$|est\./);
    assert.doesNotMatch(formatStatus(state), /\$|est\./);
  });
});

// The engine's own work in a step gets a receipt with its time beside the model session's: a step's
// setup, a check step's checks and Brett's mutant runs.
describe("a step's engine work in the receipts (ADR 0436)", () => {
  const ran = (check: 'lint' | 'test', durationMs: number) =>
    exitedReading({ check, command: `npm run ${check}`, durationMs });
  const setupReading = (durationMs: number) =>
    exitedReading({ setup: true, command: 'npm ci', durationMs });
  const mutant = (line: number, durationMs: number, kind: 'survived' | 'invalid') =>
    mutantRecord({
      line,
      description: `mutant ${line}`,
      verdict: kind === 'survived' ? { kind } : { kind, reason: 'it changes nothing' },
      durationMs,
    });
  const timed = batch({
    orderedAt: at,
    steps: new Map([
      // A brewer: its setup runs before claude does.
      step(
        'implement',
        finished(1, {
          startedAt: later(30_000),
          finishedAt: later(300_000),
          readings: [setupReading(45_000)],
          receipt: receipt(),
          usage: tokens(1_340_000),
        }),
      ),
      // A check step has no model session: the setup, then its checks.
      step(
        'green',
        finished(1, {
          startedAt: later(300_000),
          finishedAt: later(600_000),
          readings: [setupReading(45_000), ran('lint', 3_000), ran('test', 240_000)],
        }),
      ),
      // Brett: a session, then the mutants' runs; one was never run.
      step(
        'brett',
        finished(1, {
          startedAt: later(600_000),
          finishedAt: later(1_200_000),
          receipt: receipt({ durationMs: 60_000, turns: 4 }),
          usage: tokens(200_000),
          mutants: [
            mutant(1, 30_000, 'survived'),
            mutant(2, 0, 'invalid'),
            mutant(3, 90_000, 'survived'),
          ],
        }),
      ),
    ]),
    path: [
      { stepId: 'implement', attempt: 1 },
      { stepId: 'green', attempt: 1 },
      { stepId: 'brett', attempt: 1 },
    ],
  });
  /** The lines of the Receipts section, up to its end. */
  const receiptLinesOf = (of: Batch): string[] => {
    const lines = renderStatus(of, ['implement', 'green', 'brett']).split('\n');
    const from = lines.indexOf('**Receipts**');
    assert.ok(from > 0, lines.join('\n'));
    const rest = lines.slice(from + 1);
    const end = rest.indexOf('');
    return end < 0 ? rest : rest.slice(0, end);
  };

  it("shows a line for a setup before its session's, and one for the checks of a check step", () => {
    assert.deepEqual(receiptLinesOf(timed).slice(0, 4), [
      '- `implement #1 setup` · 45s',
      '- `implement #1` · 2m 38s · 31 turns · 1.34M tokens',
      '- `green #1 setup` · 45s',
      '- `green #1 checks` · 4m 3s',
    ]);
  });

  it("shows a line for Brett's mutant runs after its session's, and counts the mutants", () => {
    assert.deepEqual(receiptLinesOf(timed).slice(4, 6), [
      '- `brett #1` · 1m 0s · 4 turns · 200k tokens',
      '- `brett #1 mutants` · 3 mutants · 2m 0s',
    ]);
  });

  it('says one mutant in the singular', () => {
    const one = batch({
      orderedAt: at,
      steps: new Map([
        step(
          'brett',
          finished(1, { receipt: receipt(), mutants: [mutant(1, 30_000, 'survived')] }),
        ),
      ]),
      path: [{ stepId: 'brett', attempt: 1 }],
    });
    assert.ok(receiptLinesOf(one).includes('- `brett #1 mutants` · 1 mutant · 30s'));
  });

  it('ends the list with the total over the model sessions and the engine work', () => {
    assert.equal(
      receiptLinesOf(timed).at(-1),
      '- **Total** · 3 attempts · 20m 0s wall (brewers 3m 38s, engine 7m 33s) · 35 turns · 1.54M tokens (output 78k, cache read 1.26M, cache write 200k, fresh input 2k)',
    );
  });

  // Seven lines of three attempts, and engine work (setup, checks, mutant runs) that is no
  // brewers' time.
  it("counts an attempt once over its setup, session and mutant lines, and the brewers' time as the sessions' only (#1200)", () => {
    assert.deepEqual(brewedOf(timed), { attempts: 3, brewersMs: 218_000, tokens: 1_540_000 });
  });

  it("splits the wall time of the total into the brewers' sessions and the engine's work", () => {
    assert.deepEqual(totalParts(timed), [
      '3 attempts',
      '20m 0s wall (brewers 3m 38s, engine 7m 33s)',
      '35 turns',
      '1.54M tokens (output 78k, cache read 1.26M, cache write 200k, fresh input 2k)',
    ]);
  });

  // A brewer's own other readings, a lockfile refreshed after it, are its
  // checks, after its session's line.
  it("shows a brewer's lockfile refresh as its checks, after its session's line", () => {
    const refreshed = batch({
      orderedAt: at,
      steps: new Map([
        step(
          'implement',
          finished(1, {
            readings: [
              setupReading(45_000),
              exitedReading({
                lockfile: 'package-lock.json',
                command: 'npm install',
                durationMs: 9_000,
              }),
            ],
            receipt: receipt(),
          }),
        ),
      ]),
      path: [{ stepId: 'implement', attempt: 1 }],
    });
    assert.deepEqual(receiptLinesOf(refreshed).slice(0, 3), [
      '- `implement #1 setup` · 45s',
      '- `implement #1` · 2m 38s · 31 turns',
      '- `implement #1 checks` · 9s',
    ]);
  });

  // The 30 lines count the engine's lines too, and the total follows.
  it('shows at most 30 lines of sessions and engine work, counts the rest, and ends with the total', () => {
    const many = Array.from({ length: 16 }, (_, i) =>
      finished(i + 1, { readings: [setupReading(1_000)], receipt: receipt() }),
    );
    const capped = batch({
      steps: new Map([step('brew', ...many)]),
      path: many.map(({ attempt }) => ({ stepId: 'brew', attempt })),
    });
    const lines = renderStatus(capped, ['brew']).split('\n');
    const from = lines.indexOf('**Receipts**');
    const shown = lines.slice(from + 1, from + 31);
    assert.equal(shown.filter((line) => /^- `brew #\d+ setup` · /.test(line)).length, 15);
    assert.equal(shown.filter((line) => /^- `brew #\d+` · /.test(line)).length, 15);
    assert.equal(lines[from + 31], '- and 2 more');
    assert.match(lines[from + 32] ?? '', /^- \*\*Total\*\* · 16 attempts · /);
  });

  // A check the repository has none of never ran: nothing took time, so nothing is shown.
  it('shows no receipt for a check step whose checks all skipped (regression test)', () => {
    const skipped = batch({
      steps: new Map([
        step(
          'green',
          finished(1, {
            readings: [
              { result: 'skipped', check: 'build' },
              { result: 'skipped', check: 'format' },
            ],
          }),
        ),
      ]),
      path: [{ stepId: 'green', attempt: 1 }],
    });
    const text = renderStatus(skipped, ['green']);
    assert.doesNotMatch(text, /Receipts/);
    assert.deepEqual(totalParts(skipped), []);
  });
});

// A Brett attempt's baseline runs are the engine's work in it as its mutants' runs are (#1816): the
// receipts, the total and `foedrum status` hold their time in the engine's.
describe("a Brett attempt's baseline runs in the engine's time (#1816)", () => {
  const survived = (line: number, durationMs: number) =>
    mutantRecord({ line, description: `mutant ${line}`, durationMs });
  /** The mutant runs of a step that took 294, 91 and 46 seconds: 7m 11s. */
  const mutants = [survived(1, 294_000), survived(2, 91_000), survived(3, 46_000)];
  /** A batch of one Brett attempt: 12 seconds of the brewer's, then the engine's runs. */
  const brettBatch = (
    ran: readonly ReturnType<typeof survived>[],
    baselines?: readonly { durationMs: number }[],
  ): Batch => {
    const attempt = finished(1, {
      startedAt: at,
      finishedAt: later(762_000),
      receipt: receipt({ durationMs: 12_000, turns: 4 }),
      usage: tokens(200_000),
      mutants: [...ran],
    });
    return batch({
      orderedAt: at,
      steps: new Map([
        step('brett', baselines === undefined ? attempt : withBaselines(attempt, baselines)),
      ]),
      path: [{ stepId: 'brett', attempt: 1 }],
    });
  };
  /** The lines of the status comment's Receipts section. */
  const receiptLines = (of: Batch): string[] => {
    const lines = renderStatus(of, ['brett']).split('\n');
    const from = lines.indexOf('**Receipts**');
    assert.ok(from > 0, lines.join('\n'));
    const rest = lines.slice(from + 1);
    const end = rest.indexOf('');
    return end < 0 ? rest : rest.slice(0, end);
  };
  const withBaseline = brettBatch(mutants, [baselineRecord(10_000)]);

  it("adds the baseline run's time to the engine's in the batch's total", () => {
    assert.equal(totalParts(withBaseline)[1], '12m 42s wall (brewers 12s, engine 7m 21s)');
  });

  it('adds the time of each baseline run an attempt recorded', () => {
    const two = brettBatch(mutants, [baselineRecord(10_000), baselineRecord(5_000)]);
    assert.equal(totalParts(two)[1], '12m 42s wall (brewers 12s, engine 7m 26s)');
  });

  it("names the same engine time in the attempt's line in the status comment, and in its total", () => {
    const lines = receiptLines(withBaseline);
    assert.equal(lines[1], '- `brett #1 mutants` · 3 mutants · 7m 21s');
    assert.match(
      lines.at(-1) ?? '',
      /^- \*\*Total\*\* · 1 attempt · 12m 42s wall \(brewers 12s, engine 7m 21s\) · /,
    );
  });

  it("names the same engine time in the batch's row of foedrum status", () => {
    const state = { ...emptyState, batches: new Map([[withBaseline.id, withBaseline]]) };
    const row = formatStatus(state)
      .split('\n')
      .find((line) => line.trimStart().startsWith('7-1'));
    assert.match(
      row ?? '',
      /; batch total: 1 attempt \/ 12m 42s wall \(brewers 12s, engine 7m 21s\) \/ /,
    );
  });

  it('counts the baseline of an attempt whose mutants all ran no test of their own', () => {
    const idle = [survived(1, 0), survived(2, 0)];
    const lines = receiptLines(brettBatch(idle, [baselineRecord(10_000)]));
    assert.equal(lines[1], '- `brett #1 mutants` · 2 mutants · 10s');
  });

  it('counts the mutants runs only for an attempt recorded before baselines were (regression test)', () => {
    const old = brettBatch(mutants);
    assert.equal(receiptLines(old)[1], '- `brett #1 mutants` · 3 mutants · 7m 11s');
    assert.equal(totalParts(old)[1], '12m 42s wall (brewers 12s, engine 7m 11s)');
  });

  it('adds nothing to the engine for an attempt that ran no test, which has no baseline (regression test)', () => {
    const none = brettBatch([survived(1, 0), survived(2, 0)]);
    assert.equal(receiptLines(none)[1], '- `brett #1 mutants` · 2 mutants · 0s');
    assert.equal(totalParts(none)[1], '12m 42s wall (brewers 12s, engine 0s)');
  });

  it("leaves a baseline run out of the brewers' time and of the attempts the pull request counts (regression test)", () => {
    assert.deepEqual(brewedOf(withBaseline), { attempts: 1, brewersMs: 12_000, tokens: 200_000 });
  });
});
