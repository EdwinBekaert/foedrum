// The lasting lines `foedrum serve` prints for what a person must know: what a batch did
// between two ticks, its cleanup and a failed read of GitHub, in a person's words. Pure: states
// folded from events, no store, no process.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cleanedLine, lastingLines, readFailureLine, stopsIn } from '../../src/cli/serve-lines.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold, type State } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { baselineRecord, withBaselines } from '../helpers/baselines.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { mutantRecord } from '../helpers/readings.ts';

const at = '2026-10-17T12:00:00.000Z';
const startedAt = '2026-10-15T12:00:00.000Z';
const web = (number: number) => `https://github.com/acme/web/pull/${number}`;

/** A batch of Brewery issue `issue`, ordered and under the recipe stout. */
const ordered = (batchId: string, issue: number): Event[] => [
  eventBuilders['batch.ordered']({ batchId, order: { issue }, routeBy: at }),
  recipeChosenBy.label({ batchId, recipe: 'stout', reason: 'label' }),
];
/** A step's attempt that is scheduled and started: it runs. */
const running = (batchId: string, stepId: string, attempt = 1): Event[] => [
  eventBuilders['step.scheduled']({ batchId, stepId, attempt, deadlineAt: at }),
  eventBuilders['step.started']({ at: startedAt, batchId, stepId, attempt }),
];
/** The fields of a step's attempt that succeeded with an out doc that says `Brewed`. */
const succeeded = (
  batchId: string,
  stepId: string,
  attempt = 1,
): Omit<Extract<Event, { type: 'step.finished' }>, 'type'> => ({
  at: startedAt,
  batchId,
  stepId,
  attempt,
  outcome: { kind: 'succeeded', output: { status: 'done', summary: 'Brewed' } },
});
/** The fields of a batch Stuck at brew because claude is not installed. */
const stuck = (
  batchId: string,
  remindAt = at,
  options: Extract<Event, { type: 'batch.stuck' }>['options'] = ['retry', 'cancel'],
): Omit<Extract<Event, { type: 'batch.stuck' }>, 'type'> => ({
  at: startedAt,
  batchId,
  reason: {
    kind: 'blocked',
    stepId: 'brew',
    blockerKind: 'environment',
    summary: 'claude is not installed',
  },
  options,
  remindAt,
});

const usage = {
  inputTokens: 1200,
  outputTokens: 340,
  cacheReadTokens: 56_000,
  cacheWriteTokens: 780,
};
const receipt = {
  complete: true,
  durationMs: 125_000,
  apiDurationMs: 90_000,
  turns: 12,
  edits: 3,
  toolErrors: [],
  denied: [],
};

/** The lines from the state `events` fold to, to the state `then` takes it to. */
const between = (events: Event[], then: Event[]): string[] => {
  const before: State = fold(events);
  return lastingLines(before, fold(then, before));
};

/** A Brewery issue's batch that brews its `brew` step. */
const brewing: Event[] = [...ordered('12-1', 12), ...running('12-1', 'brew')];

describe('lastingLines', () => {
  describe('a step that ended (ADR 0434)', () => {
    it("says the step and its attempt, how long it took and the tokens it used, from the attempt's receipt and usage", () => {
      const lines = between(brewing, [
        eventBuilders['step.finished']({ ...succeeded('12-1', 'brew'), usage, receipt }),
      ]);
      assert.equal(lines.length, 1, lines.join('\n'));
      const [line = ''] = lines;
      assert.match(line, /^#12 {2}stout {2}/);
      assert.match(line, /\bbrew #1\b/);
      assert.match(line, /\bsucceeded\b/);
      assert.match(line, /\b2m 5s\b/);
      assert.match(line, /\b1,200 input\b/);
      assert.match(line, /\b340 output\b/);
    });

    it('says a failed attempt failed', () => {
      const failed = eventBuilders['step.finished']({
        at: startedAt,
        batchId: '12-1',
        stepId: 'brew',
        attempt: 1,
        outcome: { kind: 'failed', retryable: false, reason: 'claude was not found on PATH' },
      });
      const [line = ''] = between(brewing, [failed]).filter((each) => each.includes('brew #1'));
      assert.match(line, /^#12 {2}stout {2}brew #1 /);
      assert.match(line, /\bfailed\b/);
    });

    it('names a step that reports no time and no tokens, and invents neither', () => {
      const checking = [...ordered('12-1', 12), ...running('12-1', 'green')];
      const lines = between(checking, [eventBuilders['step.finished'](succeeded('12-1', 'green'))]);
      assert.equal(lines.length, 1, lines.join('\n'));
      const [line = ''] = lines;
      assert.match(line, /^#12 {2}stout {2}green #1 /);
      assert.doesNotMatch(line, /undefined|NaN|\binput\b|\boutput\b/);
    });

    it('says each of the attempts that ended between two ticks, in the order they ran', () => {
      const lines = between(
        [...ordered('12-1', 12), ...running('12-1', 'brew'), ...running('12-1', 'green')],
        [
          eventBuilders['step.finished'](succeeded('12-1', 'brew')),
          eventBuilders['step.finished'](succeeded('12-1', 'green')),
        ],
      );
      assert.equal(lines.length, 2, lines.join('\n'));
      assert.match(lines[0] ?? '', /\bbrew #1\b/);
      assert.match(lines[1] ?? '', /\bgreen #1\b/);
    });
  });

  // The engine's runs in a Brett attempt are its time too: the mutants' runs and the baseline run of
  // each set of test files, said as one total with their count, beside the brewer's own time (#1816).
  describe("a Brett attempt that ran the engine's tests (#1816)", () => {
    const brewerUsage = { ...usage, inputTokens: 6, outputTokens: 1658 };
    const brewerReceipt = { ...receipt, durationMs: 12_000 };
    const mutantsOf = (...times: number[]) =>
      times.map((durationMs, index) => mutantRecord({ line: index + 1, durationMs }));
    const ended = (
      mutants: ReturnType<typeof mutantsOf>,
      baselines?: readonly { durationMs: number }[],
      more: { usage?: typeof brewerUsage } = { usage: brewerUsage },
    ): string[] => {
      const fields = {
        ...succeeded('12-1', 'brett'),
        ...more,
        receipt: brewerReceipt,
        mutants,
      };
      const brett = [...ordered('12-1', 12), ...running('12-1', 'brett')];
      return between(brett, [
        eventBuilders['step.finished'](
          baselines === undefined ? fields : withBaselines(fields, baselines),
        ),
      ]);
    };

    it("names the brewer's time, and the engine's with its count of test runs, baseline included", () => {
      const lines = ended(mutantsOf(294_000, 91_000, 46_000), [baselineRecord(10_000)]);
      assert.deepStrictEqual(lines, [
        '#12  stout  brett #1 succeeded (12s brewer, 7m 21s in 4 test runs, 6 input, 1,658 output tokens)',
      ]);
    });

    it('adds up the baseline of each set of test files', () => {
      const lines = ended(mutantsOf(20_000, 30_000), [
        baselineRecord(60_000),
        baselineRecord(5_000),
      ]);
      assert.deepStrictEqual(lines, [
        '#12  stout  brett #1 succeeded (12s brewer, 1m 55s in 4 test runs, 6 input, 1,658 output tokens)',
      ]);
    });

    it('says one test run in the singular, when the baseline run is the only one that ran', () => {
      const lines = ended(mutantsOf(0), [baselineRecord(10_000)]);
      assert.deepStrictEqual(lines, [
        '#12  stout  brett #1 succeeded (12s brewer, 10s in 1 test run, 6 input, 1,658 output tokens)',
      ]);
    });

    it('says the engine time with no tokens when the attempt reported none', () => {
      const lines = ended(mutantsOf(20_000), [baselineRecord(10_000)], {});
      assert.deepStrictEqual(lines, [
        '#12  stout  brett #1 succeeded (12s brewer, 30s in 2 test runs)',
      ]);
    });

    it("counts the runs of an old log, whose attempt recorded the mutants' runs and no baseline", () => {
      const lines = ended(mutantsOf(100_000, 40_000));
      assert.deepStrictEqual(lines, [
        '#12  stout  brett #1 succeeded (12s brewer, 2m 20s in 2 test runs, 6 input, 1,658 output tokens)',
      ]);
    });

    // A verdict a later round kept was decided by the round before, whose line says its time.
    it('counts no run for a verdict a later round kept', () => {
      const kept = mutantRecord({ line: 9, durationMs: 0, keptFrom: 1 });
      const lines = ended([kept, ...mutantsOf(20_000)], [baselineRecord(10_000)]);
      assert.deepStrictEqual(lines, [
        '#12  stout  brett #1 succeeded (12s brewer, 30s in 2 test runs, 6 input, 1,658 output tokens)',
      ]);
    });

    it('names no engine time for an attempt that ran no test, as before (regression test)', () => {
      const lines = ended([
        mutantRecord({ line: 1, durationMs: 0, verdict: { kind: 'notCovered' } }),
        mutantRecord({ line: 2, durationMs: 0, verdict: { kind: 'invalid', reason: 'no change' } }),
      ]);
      assert.deepStrictEqual(lines, [
        '#12  stout  brett #1 succeeded (12s, 6 input, 1,658 output tokens)',
      ]);
    });
  });

  describe('a batch that got Stuck (ADR 0434)', () => {
    it('says in one line what it is Stuck for, and that foedrum stuck has the rest (ADR 0467)', () => {
      const lines = between(brewing, [eventBuilders['batch.stuck'](stuck('12-1'))]);
      assert.equal(lines.length, 1, lines.join('\n'));
      const [line = ''] = lines;
      assert.match(line, /^#12 {2}stout {2}is stuck\b/);
      assert.match(line, /blocked at brew/);
      assert.match(line, /claude is not installed/);
      assert.ok(line.endsWith(' (foedrum stuck)'), line);
    });

    it('gives no command to type, however many options the stop offers: foedrum stuck lists them (ADR 0467)', () => {
      const offered = eventBuilders['batch.stuck'](
        stuck('12-1', at, ['retry', 'recipe', 'rewind', 'cancel']),
      );
      const [line = ''] = between(brewing, [offered]);
      assert.ok(line.endsWith(' (foedrum stuck)'), line);
      for (const typed of ['foedrum retry', 'foedrum recipe', 'foedrum rewind', 'foedrum cancel']) {
        assert.ok(!line.includes(typed), line);
      }
      assert.ok(!line.includes('to move it on'), line);
    });

    it('numbers the open findings of a findings stop that offers answer, and gives the line to type (ADR 0469)', () => {
      const stop = eventBuilders['batch.stuck']({
        at: startedAt,
        batchId: '12-1',
        options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
        remindAt: at,
        reason: {
          kind: 'blocked',
          stepId: 'taste',
          blockerKind: 'findings',
          summary: 'the Taster asks for changes',
          roundsOut: {
            rounds: 2,
            open: [
              {
                file: 'src/a.ts',
                line: 3,
                severity: 'major',
                why: 'no deadline',
                introduced: true,
              },
              { severity: 'minor', why: 'a long name', introduced: false },
            ],
            more: 0,
          },
        },
      });
      const [line = ''] = between(brewing, [stop]);
      assert.match(line, /\b1\. major in src\/a\.ts:3: no deadline/);
      assert.match(line, /\b2\. minor, there before the change: a long name/);
      assert.ok(line.includes('foedrum answer 12 fix'), line);
    });

    it('says it once: a reminder that makes it Stuck again for the same reason adds no line', () => {
      const before = [...brewing, eventBuilders['batch.stuck'](stuck('12-1'))];
      const lines = between(before, [
        eventBuilders['batch.stuck'](stuck('12-1', '2026-10-18T12:00:00.000Z')),
      ]);
      assert.deepStrictEqual(lines, []);
    });

    it('says it again when it was moved on and got Stuck again', () => {
      const resumed = eventBuilders['batch.resumed']({
        batchId: '12-1',
        by: 'ann',
        via: 'terminal',
        action: 'retry',
      });
      const lines = between(
        [...brewing, eventBuilders['batch.stuck'](stuck('12-1'))],
        [resumed, ...running('12-1', 'brew', 2), eventBuilders['batch.stuck'](stuck('12-1'))],
      );
      assert.equal(lines.filter((line) => line.includes('is stuck')).length, 1, lines.join('\n'));
    });

    it('tells each stop of a batch that got Stuck twice between two ticks, in order, beside the stop of another batch (#1983)', () => {
      const resumed = eventBuilders['batch.resumed']({
        batchId: '12-1',
        by: 'ann',
        via: 'terminal',
        action: 'retry',
      });
      const stopFor = (batchId: string, summary: string): Event => {
        const base = stuck(batchId);
        return eventBuilders['batch.stuck']({
          ...base,
          reason: { kind: 'blocked', stepId: 'brew', blockerKind: 'environment', summary },
        });
      };
      const before = fold([...brewing, ...ordered('13-1', 13), ...running('13-1', 'brew')]);
      // The stops of the two batches are interleaved, and batch 12 is resumed between its own two.
      const events = [
        stopFor('12-1', 'first stop of twelve'),
        stopFor('13-1', 'only stop of thirteen'),
        resumed,
        ...running('12-1', 'brew', 2),
        stopFor('12-1', 'second stop of twelve'),
      ];
      const { state, stops } = stopsIn(before, events);
      const lines = lastingLines(before, state, new Set(), stops).filter((line) =>
        line.includes('is stuck'),
      );
      const twelve = lines.filter((line) => line.startsWith('#12 '));
      const thirteen = lines.filter((line) => line.startsWith('#13 '));
      assert.equal(twelve.length, 2, lines.join('\n'));
      assert.match(twelve[0] ?? '', /first stop of twelve/);
      assert.match(twelve[1] ?? '', /second stop of twelve/);
      assert.equal(thirteen.length, 1, lines.join('\n'));
      assert.match(thirteen[0] ?? '', /only stop of thirteen/);
    });
  });

  describe('a stop of a kind never seen (ADR 1308e)', () => {
    const resumed = eventBuilders['batch.resumed']({
      batchId: '12-1',
      by: 'ann',
      via: 'terminal',
      action: 'retry',
    });
    /** A second stop of batch 12 at brew, for another reason than the blocker `stuck` gives. */
    const missedDeadline = eventBuilders['batch.stuck']({
      ...stuck('12-1'),
      reason: { kind: 'deadline_passed', stepId: 'brew', deadlineAt: at },
    });
    const first = [...brewing, eventBuilders['batch.stuck'](stuck('12-1'))];
    const again = [resumed, ...running('12-1', 'brew', 2)];
    const other = [...ordered('13-1', 13), eventBuilders['batch.stuck'](stuck('13-1'))];

    it('marks the line with new kind: when no earlier stop had its fingerprint', () => {
      const lines = between(brewing, [eventBuilders['batch.stuck'](stuck('12-1'))]);
      assert.equal(lines.length, 1, lines.join('\n'));
      const [line = ''] = lines;
      assert.match(line, /^#12 {2}stout {2}is stuck: new kind: blocked at brew/);
      assert.match(line, /claude is not installed/);
      assert.ok(line.endsWith(' (foedrum stuck)'), line);
    });

    it('marks a stop of another kind than the batch had before', () => {
      const [line = ''] = between(first, [...again, missedDeadline]).filter((each) =>
        each.includes('is stuck'),
      );
      assert.match(line, /^#12 {2}stout {2}is stuck: new kind: deadline passed at brew/);
    });

    it('marks a cut sentence too, and still ends the line with (foedrum stuck)', () => {
      const long = eventBuilders['batch.stuck']({
        ...stuck('12-1'),
        reason: {
          kind: 'blocked',
          stepId: 'brew',
          blockerKind: 'environment',
          summary: 'x'.repeat(300),
        },
      });
      const [line = ''] = between(brewing, [long]);
      assert.match(line, /^#12 {2}stout {2}is stuck: new kind: blocked at brew/);
      assert.ok(line.includes('…'), line);
      assert.ok(line.endsWith(' (foedrum stuck)'), line);
    });

    it('adds no mark when an earlier stop of another batch had its fingerprint: regression test', () => {
      const lines = between([...brewing, ...other], [eventBuilders['batch.stuck'](stuck('12-1'))]);
      assert.equal(lines.length, 1, lines.join('\n'));
      const [line = ''] = lines;
      assert.match(line, /^#12 {2}stout {2}is stuck: blocked at brew/);
      assert.ok(!line.includes('new kind'), line);
      assert.ok(line.endsWith(' (foedrum stuck)'), line);
    });

    it('adds no mark when an earlier stop of the same batch had its fingerprint: regression test', () => {
      const [line = ''] = between(first, [...again, eventBuilders['batch.stuck'](stuck('12-1'))]);
      assert.match(line, /^#12 {2}stout {2}is stuck: blocked at brew/);
      assert.ok(!line.includes('new kind'), line);
      assert.ok(line.endsWith(' (foedrum stuck)'), line);
    });

    it('marks a stop that an earlier stop of another batch at the same step does not share a kind with', () => {
      const [line = ''] = between(
        [...brewing, ...ordered('13-1', 13), eventBuilders['batch.stuck'](stuck('13-1'))],
        [missedDeadline],
      );
      assert.match(line, /^#12 {2}stout {2}is stuck: new kind: deadline passed at brew/);
    });
  });

  describe('a pull request (ADR 0434)', () => {
    const tapped = [...brewing, eventBuilders['step.finished'](succeeded('12-1', 'brew'))];

    it('says it opened, with its link', () => {
      const lines = between(tapped, [
        eventBuilders['batch.on_tap']({ batchId: '12-1', pullRequests: [web(7)] }),
      ]);
      assert.equal(lines.length, 1, lines.join('\n'));
      assert.equal(lines[0], `#12  stout  opened pull request ${web(7)}`);
    });

    it('says each of the pull requests a batch opened', () => {
      const lines = between(tapped, [
        eventBuilders['batch.on_tap']({ batchId: '12-1', pullRequests: [web(7), web(8)] }),
      ]);
      const text = lines.join('\n');
      assert.ok(text.includes(web(7)), text);
      assert.ok(text.includes(web(8)), text);
    });

    it("names a claimed order by its Brewery issue and its target issue's alias", () => {
      const claimed = [
        eventBuilders['batch.ordered']({
          batchId: 'web-7',
          order: { issue: 7, repo: 'acme/web' },
          routeBy: at,
        }),
        eventBuilders['effect.applied']({
          key: effectKey.encode({ batchId: 'web-7', effect: 'order.issue' }),
          result: 27,
        }),
        recipeChosenBy.label({ batchId: 'web-7', recipe: 'stout', reason: 'label' }),
        ...running('web-7', 'brew'),
        eventBuilders['step.finished'](succeeded('web-7', 'brew')),
      ];
      const lines = between(claimed, [
        eventBuilders['batch.on_tap']({ batchId: 'web-7', pullRequests: [web(31)] }),
      ]);
      assert.deepStrictEqual(lines, [`#27 (web#7)  stout  opened pull request ${web(31)}`]);
    });

    it('says a batch that is on tap with no pull request opened none', () => {
      const lines = between(tapped, [
        eventBuilders['batch.on_tap']({ batchId: '12-1', pullRequests: [] }),
      ]);
      assert.deepStrictEqual(lines, []);
    });

    it('says it merged', () => {
      const lines = between(
        [...tapped, eventBuilders['batch.on_tap']({ batchId: '12-1', pullRequests: [web(7)] })],
        [
          eventBuilders['pull_request.ended']({
            batchId: '12-1',
            pullRequest: web(7),
            state: 'merged',
          }),
        ],
      );
      assert.equal(lines.length, 1, lines.join('\n'));
      assert.match(lines[0] ?? '', /^#12 {2}stout {2}/);
      assert.ok((lines[0] ?? '').includes(web(7)), lines[0]);
      assert.match(lines[0] ?? '', /\bmerged\b/);
    });

    it('says it was closed without merging', () => {
      const lines = between(
        [...tapped, eventBuilders['batch.on_tap']({ batchId: '12-1', pullRequests: [web(7)] })],
        [
          eventBuilders['pull_request.ended']({
            batchId: '12-1',
            pullRequest: web(7),
            state: 'closed',
          }),
        ],
      );
      assert.equal(lines.length, 1, lines.join('\n'));
      assert.ok((lines[0] ?? '').includes(web(7)), lines[0]);
      assert.match(lines[0] ?? '', /\bclosed\b/);
      assert.doesNotMatch(lines[0] ?? '', /\bmerged\b/);
    });

    it('says the end of the one of two pull requests that ended, and only that one', () => {
      const lines = between(
        [
          ...tapped,
          eventBuilders['batch.on_tap']({ batchId: '12-1', pullRequests: [web(7), web(8)] }),
        ],
        [
          eventBuilders['pull_request.ended']({
            batchId: '12-1',
            pullRequest: web(8),
            state: 'merged',
          }),
        ],
      );
      assert.equal(lines.length, 1, lines.join('\n'));
      assert.ok((lines[0] ?? '').includes(web(8)), lines[0]);
      assert.ok(!(lines[0] ?? '').includes(web(7)), lines[0]);
    });
  });

  describe('what stays as it was (ADR 0434)', () => {
    it('says nothing for a batch whose state did not change', () => {
      const state = fold([...brewing, eventBuilders['batch.stuck'](stuck('12-1'))]);
      assert.deepStrictEqual(lastingLines(state, state), []);
    });

    it('says nothing a second time for a change it said once', () => {
      const before = fold(brewing);
      const after = fold(
        [eventBuilders['step.finished']({ ...succeeded('12-1', 'brew'), usage, receipt })],
        before,
      );
      assert.equal(lastingLines(before, after).length, 1);
      assert.deepStrictEqual(lastingLines(after, after), []);
    });

    it("says each batch's change under its own name", () => {
      const both = [...brewing, ...ordered('13-1', 13), ...running('13-1', 'brew')];
      const lines = between(both, [
        eventBuilders['batch.stuck'](stuck('12-1')),
        eventBuilders['batch.on_tap']({ batchId: '13-1', pullRequests: [web(9)] }),
      ]);
      assert.equal(lines.length, 2, lines.join('\n'));
      assert.ok(
        lines.some((line) => /^#12 {2}stout {2}is stuck/.test(line)),
        lines.join('\n'),
      );
      assert.ok(
        lines.some((line) => /^#13 +stout +opened pull request/.test(line)),
        lines.join('\n'),
      );
    });
  });
});

describe('cleanedLine', () => {
  const worktrees = (batchId: string, count: number): string[] =>
    Array.from({ length: count }, (_, i) => `removed worktree ${batchId}/brew/${i + 1}`);
  const branches = (batchId: string, count: number): string[] =>
    Array.from({ length: count }, (_, i) => `deleted branch foedrum/${batchId}/brew/${i + 1}`);
  const report = (batchId: string, done: string[], kept: string[] = [], failed: string[] = []) =>
    ({ kind: 'cleaned', batchId, report: { done, kept, failed } }) as const;

  it("says a claimed batch's cleanup as its order, its pull request and what it keeps, in the words of a person", () => {
    const state = fold([
      eventBuilders['batch.ordered']({
        batchId: 'foedrum-1156',
        order: { issue: 1156, repo: 'acme/foedrum' },
        routeBy: at,
      }),
      eventBuilders['effect.applied']({
        key: effectKey.encode({ batchId: 'foedrum-1156', effect: 'order.issue' }),
        result: 27,
      }),
      recipeChosenBy.label({ batchId: 'foedrum-1156', recipe: 'stout', reason: 'label' }),
      ...running('foedrum-1156', 'brew'),
      eventBuilders['step.finished'](succeeded('foedrum-1156', 'brew')),
      eventBuilders['batch.on_tap']({
        batchId: 'foedrum-1156',
        pullRequests: ['https://github.com/acme/foedrum/pull/1167'],
      }),
    ]);
    const line = cleanedLine(
      report(
        'foedrum-1156',
        [
          ...worktrees('foedrum-1156', 20),
          ...branches('foedrum-1156', 19),
          'removed batch folder foedrum-1156',
          'removed attempt settings foedrum-1156',
        ],
        [
          'kept branch foedrum/foedrum-1156/brew/20: it holds the task tree of batch foedrum-1156, whose pull request is open',
        ],
      ),
      state,
    );
    assert.equal(
      line,
      '#27 (foedrum#1156)  stout  opened pull request #1167; cleaned its 20 working copies, keeping its last branch in case a check on the pull request fails',
    );
  });

  describe('for a batch of a Brewery issue', () => {
    const tapped = fold([
      ...ordered('12-1', 12),
      ...running('12-1', 'brew'),
      eventBuilders['step.finished'](succeeded('12-1', 'brew')),
      eventBuilders['batch.on_tap']({ batchId: '12-1', pullRequests: [web(7)] }),
    ]);

    it('counts one working copy in the singular, and keeps nothing to say of a branch it did not keep', () => {
      const line = cleanedLine(
        report('12-1', [...worktrees('12-1', 1), ...branches('12-1', 1)]),
        tapped,
      );
      assert.equal(line, '#12  stout  opened pull request #7; cleaned its 1 working copy');
    });

    it('says a cleanup of a batch with no pull request without one', () => {
      const none = fold([
        ...ordered('12-1', 12),
        ...running('12-1', 'brew'),
        eventBuilders['step.finished'](succeeded('12-1', 'brew')),
        eventBuilders['batch.on_tap']({ batchId: '12-1', pullRequests: [] }),
      ]);
      const line = cleanedLine(report('12-1', worktrees('12-1', 2)), none);
      assert.equal(line, '#12  stout  cleaned its 2 working copies');
    });

    it('goes on to say what it could not clean', () => {
      const line = cleanedLine(
        report('12-1', worktrees('12-1', 2), [], ['could not clean 12-1/x: busy']),
        tapped,
      );
      assert.match(line, /^#12 {2}stout {2}opened pull request #7; cleaned its 2 working copies/);
      assert.ok(line.includes('could not clean 12-1/x: busy'), line);
    });

    it("leaves out the engine's own words: the batch id and its counts of branches and folders", () => {
      const line = cleanedLine(
        report('12-1', [
          ...worktrees('12-1', 3),
          ...branches('12-1', 2),
          'removed batch folder 12-1',
          'removed attempt settings 12-1',
        ]),
        tapped,
      );
      assert.match(line, /cleaned its 3 working copies/);
      assert.ok(!line.includes('12-1'), line);
      assert.ok(!line.includes('cleaned batch'), line);
    });
  });
});

// Every line about a batch's step names the batch's recipe in a column of its own after the batch,
// both padded to the widest of the batches the lines name, with two spaces after each (#1970).
describe('the recipe column of the lines about a batch (#1970)', () => {
  /** Batch `issue`'s brew step, ordered, routed to `recipe` by its label and running. */
  const brewingUnder = (issue: number, recipe: string): Event[] => {
    const batchId = `${issue}-1`;
    return [
      eventBuilders['batch.ordered']({ batchId, order: { issue }, routeBy: at }),
      recipeChosenBy.label({ batchId, recipe, reason: 'label' }),
      ...running(batchId, 'brew'),
    ];
  };
  const finishedBrew = (batchId: string) =>
    eventBuilders['step.finished'](succeeded(batchId, 'brew'));
  /** The notice of a cleanup that removed the one working copy of `batchId`. */
  const worktree = (batchId: string): Parameters<typeof cleanedLine>[0] => ({
    kind: 'cleaned',
    batchId,
    report: { done: [`removed worktree ${batchId}/brew/1`], kept: [], failed: [] },
  });
  const tapped = [...brewing, finishedBrew('12-1')];

  describe('an attempt that ended', () => {
    it('shows the recipe after the batch for a step that succeeded', () => {
      assert.deepStrictEqual(between(brewing, [finishedBrew('12-1')]), [
        '#12  stout  brew #1 succeeded',
      ]);
    });

    it('shows the recipe after the batch for a step that failed', () => {
      const failed = eventBuilders['step.finished']({
        at: startedAt,
        batchId: '12-1',
        stepId: 'brew',
        attempt: 1,
        outcome: { kind: 'failed', retryable: false, reason: 'claude was not found on PATH' },
      });
      assert.deepStrictEqual(between(brewing, [failed]), ['#12  stout  brew #1 failed']);
    });

    it('shows the recipe after the batch for a step that needs input', () => {
      const asking = eventBuilders['step.finished']({
        at: startedAt,
        batchId: '12-1',
        stepId: 'brew',
        attempt: 1,
        outcome: {
          kind: 'needs_input',
          questions: [
            { q: 'Which one?', options: ['a', 'b'], recommended: 'a', whyBlocking: 'Both fit' },
          ],
        },
      });
      assert.deepStrictEqual(between(brewing, [asking]), ['#12  stout  brew #1 needs input']);
    });

    it('shows the recipe after the batch for a step that was cancelled', () => {
      const cancelled = eventBuilders['step.finished']({
        at: startedAt,
        batchId: '12-1',
        stepId: 'brew',
        attempt: 1,
        outcome: { kind: 'cancelled' },
      });
      assert.deepStrictEqual(between(brewing, [cancelled]), ['#12  stout  brew #1 cancelled']);
    });

    it('shows the recipe with the time and tokens after it, as before', () => {
      const [line = ''] = between(brewing, [
        eventBuilders['step.finished']({ ...succeeded('12-1', 'brew'), usage, receipt }),
      ]);
      assert.match(
        line,
        /^#12 {2}stout {2}brew #1 succeeded \(2m 5s, 1,200 input, 340 output tokens\)$/,
      );
    });
  });

  it('shows the recipe on the stuck line', () => {
    const [line = ''] = between(brewing, [eventBuilders['batch.stuck'](stuck('12-1'))]);
    assert.match(line, /^#12 {2}stout {2}is stuck: /);
  });

  describe('a pull request', () => {
    it('shows the recipe on the line of its opening', () => {
      const lines = between(tapped, [
        eventBuilders['batch.on_tap']({ batchId: '12-1', pullRequests: [web(7)] }),
      ]);
      assert.deepStrictEqual(lines, [`#12  stout  opened pull request ${web(7)}`]);
    });

    it('shows the recipe on the line of its merge', () => {
      const open = [
        ...tapped,
        eventBuilders['batch.on_tap']({ batchId: '12-1', pullRequests: [web(7)] }),
      ];
      const lines = between(open, [
        eventBuilders['pull_request.ended']({
          batchId: '12-1',
          pullRequest: web(7),
          state: 'merged',
        }),
      ]);
      assert.deepStrictEqual(lines, [`#12  stout  pull request ${web(7)} was merged`]);
    });

    it('shows the recipe on the line of its closing without a merge', () => {
      const open = [
        ...tapped,
        eventBuilders['batch.on_tap']({ batchId: '12-1', pullRequests: [web(7)] }),
      ];
      const lines = between(open, [
        eventBuilders['pull_request.ended']({
          batchId: '12-1',
          pullRequest: web(7),
          state: 'closed',
        }),
      ]);
      assert.deepStrictEqual(lines, [
        `#12  stout  pull request ${web(7)} was closed without merging`,
      ]);
    });
  });

  it('shows the recipe on the cleanup line, whichever the recipe is', () => {
    const state = fold([...brewingUnder(12, 'pint'), finishedBrew('12-1')]);
    assert.equal(cleanedLine(worktree('12-1'), state), '#12  pint  cleaned its 1 working copy');
  });

  it('shows a dash for a batch that has no recipe yet', () => {
    const unrouted = [
      eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: at }),
    ];
    const stop = eventBuilders['batch.stuck']({
      at: startedAt,
      batchId: '12-1',
      reason: { kind: 'routing', deadlineAt: at },
      options: ['recipe', 'cancel'],
      remindAt: at,
    });
    const [line = ''] = between(unrouted, [stop]);
    assert.match(line, /^#12 {2}- {2}is stuck: /);
  });

  describe('a recipe that changed', () => {
    const brewed = fold([...brewing, finishedBrew('12-1')]);

    it("shows the new recipe on the next line after a person's foedrum recipe, and keeps the line before as it was", () => {
      const before = fold(brewing);
      assert.deepStrictEqual(lastingLines(before, brewed), ['#12  stout  brew #1 succeeded']);
      const changed = fold(
        [
          recipeChosenBy.human({ batchId: '12-1', recipe: 'porter', reason: 'a person chose it' }),
          ...running('12-1', 'brew', 2),
          eventBuilders['step.finished'](succeeded('12-1', 'brew', 2)),
        ],
        brewed,
      );
      assert.deepStrictEqual(lastingLines(brewed, changed), ['#12  porter  brew #2 succeeded']);
    });

    it('shows the new recipe on the next line after a rewind that changed the recipe', () => {
      const stopped = fold([eventBuilders['batch.stuck'](stuck('12-1'))], brewed);
      const rewound = fold(
        [
          eventBuilders['batch.rewound']({
            batchId: '12-1',
            toStepId: 'brew',
            by: 'ann',
            via: 'terminal',
            shas: {},
          }),
          recipeChosenBy.router({
            batchId: '12-1',
            recipe: 'porter',
            reason: 'the router chose it',
          }),
          ...running('12-1', 'brew', 2),
          eventBuilders['step.finished'](succeeded('12-1', 'brew', 2)),
        ],
        stopped,
      );
      assert.deepStrictEqual(lastingLines(stopped, rewound), ['#12  porter  brew #2 succeeded']);
    });

    it("shows the batch's recipe now, not the one an attempt was scheduled under", () => {
      const changed = fold(
        [
          recipeChosenBy.human({ batchId: '12-1', recipe: 'porter', reason: 'a person chose it' }),
          finishedBrew('12-1'),
        ],
        fold(brewing),
      );
      assert.deepStrictEqual(lastingLines(fold(brewing), changed), [
        '#12  porter  brew #1 succeeded',
      ]);
    });
  });

  describe('lines of batches whose names and recipes differ in length', () => {
    const both = [...brewingUnder(12, 'stout'), ...brewingUnder(1234, 'deep-brew')];

    it('pads the batch and the recipe to the widest, so the step text starts at the same place', () => {
      const lines = between(both, [finishedBrew('12-1'), finishedBrew('1234-1')]);
      assert.deepStrictEqual(lines, [
        '#12    stout      brew #1 succeeded',
        '#1234  deep-brew  brew #1 succeeded',
      ]);
    });

    it('starts the text of a stuck line and of a pull request line at the same place', () => {
      const lines = between(
        [...both, finishedBrew('1234-1')],
        [
          eventBuilders['batch.stuck'](stuck('12-1')),
          eventBuilders['batch.on_tap']({ batchId: '1234-1', pullRequests: [web(9)] }),
        ],
      );
      const stopped = lines.find((line) => line.includes('is stuck')) ?? '';
      const opened = lines.find((line) => line.includes('opened pull request')) ?? '';
      assert.match(stopped, /^#12 +stout +is stuck/);
      assert.match(opened, /^#1234 {2}deep-brew {2}opened pull request /);
      assert.equal(stopped.indexOf('is stuck'), opened.indexOf('opened pull request'));
    });

    it('starts the cleanup line where the lines of the same batches start their text', () => {
      const state = fold([...both, finishedBrew('12-1'), finishedBrew('1234-1')]);
      const cleaned = cleanedLine(worktree('12-1'), state);
      assert.equal(cleaned, '#12    stout      cleaned its 1 working copy');
      const [, other = ''] = lastingLines(fold(both), state);
      assert.equal(cleaned.indexOf('cleaned'), other.indexOf('brew #1'));
    });
  });
});

describe('readFailureLine', () => {
  const failure = {
    kind: 'failed',
    what: 'listing Acme/Brewery',
    error: new Error('GitHub answered 500 to listing Acme/Brewery: a flaky wire'),
  } as const;

  it('says in one line what failed and that the next pass tries again, with no raw error, where a live line is drawn', () => {
    const line = readFailureLine(failure, true);
    assert.ok(!/[\r\n]/.test(line), JSON.stringify(line));
    assert.ok(line.includes('listing Acme/Brewery'), line);
    assert.match(line, /the next pass tries again/);
    assert.ok(!line.includes('a flaky wire'), line);
    assert.ok(!line.includes('GitHub answered'), line);
  });

  it('adds the raw error to that where no live line is drawn', () => {
    const line = readFailureLine(failure, false);
    assert.ok(line.includes('listing Acme/Brewery'), line);
    assert.ok(line.includes('GitHub answered 500 to listing Acme/Brewery: a flaky wire'), line);
    assert.match(line, /the next pass tries again/);
  });

  it('keeps the words of a failure the intake names `the intake failed` where no live line is drawn', () => {
    assert.match(readFailureLine(failure, false), /^the intake failed listing Acme\/Brewery: /);
  });

  it('keeps a localised or multi-line socket error off the live line, whatever it says', () => {
    const socket = {
      kind: 'failed',
      what: 'reading https://github.com/acme/web/pull/1167',
      error: new Error(
        'gh could not ask GitHub for GET /repos/acme/web/pulls/1167: read tcp: wsarecv: Een verbindingspoging is mislukt\nsecond line',
      ),
    } as const;
    const line = readFailureLine(socket, true);
    assert.ok(line.includes('reading https://github.com/acme/web/pull/1167'), line);
    assert.ok(!/[\r\n]/.test(line), JSON.stringify(line));
    assert.ok(!line.includes('wsarecv'), line);
    assert.match(line, /the next pass tries again/);
  });
});
