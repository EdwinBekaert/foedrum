// What an attempt a route schedules gets: the failed reading of the check that
// sent it back, or the findings of the out doc that blocked, as one tagged input. Pure: the events
// are folded, the out doc's read is given.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  keptMergeInput,
  type PlannedRoute,
  routeInput,
  routeOf,
} from '../../src/brewers/attempt-routes.ts';
import { MAX_ROUTE_INPUT_BYTES } from '../../src/brewers/input-text.ts';
import { fold } from '../../src/engine/fold.ts';
import {
  type Event,
  type GravityReading,
  MAX_TAIL_LENGTH,
  type ScheduleRoute,
} from '../../src/schemas/events.ts';
import type { KeptFile, MergeResult } from '../../src/schemas/store.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

const deadlineAt = '2026-10-22T13:00:00.000Z';
const worktreeOf = (name: string) => ({
  repo: 'acme/api',
  path: join('/work', name),
  branch: `foedrum/12-1/${name}`,
  commit: 'c'.repeat(40),
});
const outDocs: Record<string, string> = { implement: 'implement.md', gauge: 'gauge.md' };
const outDocOf = (stepId: string): string | undefined => outDocs[stepId];

/** What a kept merge's route input says of a test file: what the tests guard excuses in a merge. */
const testException =
  "Every conflicting file is resolved in the merge commit, a test file included: the tests guard excuses what the resolution changed only in a file the merge left unmerged, and refuses a line dropped in any other file; only a test the batch's own change breaks goes to the Gauger.";

const ordered: Event[] = [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'nip', reason: 'label' }),
];

/** One attempt of `stepId` from schedule to finish, in a worktree of its own. */
const attempt = (
  stepId: string,
  number: number,
  finished: Partial<Extract<Event, { type: 'step.finished' }>> = {},
  route?: { from: string; why: 'failed' | 'findings' },
): Event[] => {
  const ref = { batchId: '12-1', stepId, attempt: number };
  return [
    eventBuilders['step.scheduled']({
      ...ref,
      deadlineAt,
      ...(route === undefined ? {} : { route }),
    }),
    eventBuilders['step.started']({
      at: '2026-10-15T12:00:00.000Z',
      ...ref,
      worktree: worktreeOf(`${stepId}-${number}`),
    }),
    eventBuilders['step.finished']({
      at: '2026-10-15T12:00:00.000Z',
      ...ref,
      outcome: { kind: 'succeeded', output: null },
      ...finished,
    }),
  ];
};

/** The attempt of `stepId` a route scheduled, started and not finished. */
const routed = (stepId: string, number: number, from: string, why: 'failed' | 'findings') =>
  attempt(stepId, number, {}, { from, why }).slice(0, 2);

const failedTest = (tail: string): Extract<GravityReading, { result: 'exited' }> => ({
  result: 'exited',
  durationMs: 0,
  check: 'test',
  command: 'npm test',
  exitCode: 1,
  tail,
});
const greenFailed = (tail: string): Partial<Extract<Event, { type: 'step.finished' }>> => ({
  outcome: {
    kind: 'failed',
    retryable: false,
    reason: 'the check "test" (npm test) failed with exit code 1',
  },
  readings: [
    {
      result: 'exited',
      durationMs: 0,
      check: 'build',
      command: 'npm run build',
      exitCode: 0,
      tail: 'built',
    },
    failedTest(tail),
  ],
});

const batchOf = (events: readonly Event[]) => {
  const found = fold([...ordered, ...events]).batches.get('12-1');
  assert.ok(found !== undefined);
  return found;
};

const planned = (events: readonly Event[], stepId: string, number: number) =>
  routeOf(batchOf(events), { batchId: '12-1', stepId, attempt: number }, outDocOf);

describe('routeOf', () => {
  it("gives an attempt an onFail route scheduled the failed check's name, exit code and tail", () => {
    const route = planned(
      [
        ...attempt('implement', 1),
        ...attempt('green', 1, greenFailed('not ok 1 - adds the --json flag')),
        ...routed('implement', 2, 'green', 'failed'),
      ],
      'implement',
      2,
    );
    assert.ok(route !== undefined, 'the routed attempt gets no route input');
    assert.deepEqual(route.source, {
      kind: 'route',
      step: 'implement',
      from: 'green',
      why: 'failed',
    });
    assert.equal(route.outDoc, undefined);
    assert.match(route.text, /the check "test" \(npm test\) failed with exit code 1/);
    assert.match(route.text, /not ok 1 - adds the --json flag/);
    // A check that passed is not why the step runs again.
    assert.doesNotMatch(route.text, /npm run build|built/);
  });

  it('carries only the reading of the round that routed it, not an earlier one', () => {
    const route = planned(
      [
        ...attempt('implement', 1),
        ...attempt('green', 1, greenFailed('not ok 1 - the first round')),
        ...attempt('implement', 2, {}, { from: 'green', why: 'failed' }),
        ...attempt('green', 2, greenFailed('not ok 2 - the second round')),
        ...routed('implement', 3, 'green', 'failed'),
      ],
      'implement',
      3,
    );
    assert.match(route?.text ?? '', /the second round/);
    assert.doesNotMatch(route?.text ?? '', /the first round/);
  });

  it('gives nothing new to an attempt no route scheduled, after a round that was routed', () => {
    const events = [
      ...attempt('implement', 1),
      ...attempt('green', 1, greenFailed('not ok 1 - adds the --json flag')),
      ...attempt(
        'implement',
        2,
        { outcome: { kind: 'failed', retryable: true, reason: 'crashed' } },
        { from: 'green', why: 'failed' },
      ),
      ...attempt('implement', 3).slice(0, 2),
    ];
    assert.equal(planned(events, 'implement', 3), undefined);
    assert.equal(planned(attempt('implement', 1).slice(0, 2), 'implement', 1), undefined);
  });

  it('leaves out a reason line that looks like a secret (#188)', () => {
    const token = `ghp_${'a1B2c3D4e5'.repeat(4)}`.slice(0, 40);
    const route = planned(
      [
        ...attempt('implement', 1),
        ...attempt('green', 1, {
          ...greenFailed('not ok 1'),
          outcome: { kind: 'failed', retryable: false, reason: `the run printed ${token}` },
        }),
        ...routed('implement', 2, 'green', 'failed'),
      ],
      'implement',
      2,
    );
    assert.ok(route !== undefined);
    assert.equal(route.text.includes(token), false, route.text);
    assert.match(route.text, /^Step green ended: \[left out: a reason that looks like a secret\]/);
    assert.match(route.text, /not ok 1/);
  });

  it('says how each check that did not pass ended, with its tail, and leaves out a skipped one', () => {
    const readings: GravityReading[] = [
      { result: 'skipped', check: 'lint' },
      {
        result: 'signaled',
        durationMs: 0,
        check: 'build',
        command: 'make',
        signal: 'SIGSEGV',
        tail: 'core',
      },
      {
        result: 'killed',
        durationMs: 0,
        check: 'test',
        command: 'npm test',
        killed: 'timed-out',
        tail: 'slow',
      },
      { result: 'unstarted', durationMs: 0, command: 'gradle check', tail: 'gradle: not found' },
    ];
    const route = planned(
      [
        ...attempt('implement', 1),
        ...attempt('green', 1, { ...greenFailed('unused'), readings }),
        ...routed('implement', 2, 'green', 'failed'),
      ],
      'implement',
      2,
    );
    const text = route?.text ?? '';
    for (const line of [
      'the check "build" (make) was ended by SIGSEGV. The end of its output:\ncore',
      'the check "test" (npm test) was killed by the process runner (timed-out). The end of its output:\nslow',
      'the check "gradle check" could not start. The end of its output:\ngradle: not found',
    ]) {
      assert.ok(text.includes(line), `${line} is not in ${text}`);
    }
    assert.doesNotMatch(text, /lint/);
  });

  /** The route input of implement #2, sent back by green #1 whose test check read `test`. */
  const sentBackBy = (test: GravityReading): string =>
    planned(
      [
        ...attempt('implement', 1),
        ...attempt('green', 1, { ...greenFailed('unused'), readings: [test] }),
        ...routed('implement', 2, 'green', 'failed'),
      ],
      'implement',
      2,
    )?.text ?? '';

  it('a green failure with an empty tail tells the Cellarman the failing tests', () => {
    const failing = { tests: ['adds the --json flag', 'prints usage'], more: 1 };
    const text = sentBackBy({ ...failedTest(''), failing });
    assert.ok(
      text.endsWith(
        'the check "test" (npm test) exited with code 1. Failing tests: adds the --json flag, prints usage (and 1 more). It printed nothing; its report names the failing tests above.',
      ),
      text,
    );
  });

  it('a failed check with a tail and failing tests names them before its output: regression test', () => {
    const failing = { tests: ['adds'], more: 0 };
    const text = sentBackBy({ ...failedTest('not ok 1 - adds'), failing });
    assert.ok(
      text.endsWith(
        'the check "test" (npm test) exited with code 1. Failing tests: adds. The end of its output:\nnot ok 1 - adds',
      ),
      text,
    );
  });

  it('a failed check with an empty tail and no report says it printed nothing', () => {
    const text = sentBackBy(failedTest(''));
    assert.ok(
      text.endsWith('the check "test" (npm test) exited with code 1. It printed nothing.'),
      text,
    );
  });

  it('a failed check with a tail and no report reads as before: regression test', () => {
    const text = sentBackBy(failedTest('not ok 1 - adds'));
    assert.ok(
      text.endsWith(
        'the check "test" (npm test) exited with code 1. The end of its output:\nnot ok 1 - adds',
      ),
      text,
    );
    assert.doesNotMatch(text, /Failing tests|printed nothing/);
  });

  it('says only that the step sent it back when that step has no finished attempt', () => {
    const route = planned(
      [
        ...attempt('implement', 1),
        ...attempt('green', 1).slice(0, 2),
        ...routed('implement', 2, 'green', 'failed'),
      ],
      'implement',
      2,
    );
    assert.equal(route?.text, 'Step green sent this step back.');
  });

  it('points an onBlocked route at no out doc when the attempt that blocked had no worktree', () => {
    const ref = { batchId: '12-1', stepId: 'implement', attempt: 1 };
    const route = planned(
      [
        ...attempt('gauge', 1),
        eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
        eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
        eventBuilders['step.finished']({
          at: '2026-10-15T12:00:00.000Z',
          ...ref,
          outcome: { kind: 'failed', retryable: false, reason: 'blocked (findings): Wrong' },
        }),
        ...routed('gauge', 2, 'implement', 'findings'),
      ],
      'gauge',
      2,
    );
    assert.equal(route?.outDoc, undefined);
    assert.match(route?.text ?? '', /Wrong/);
  });

  it('points an onBlocked route at no out doc when the step that blocked has none', () => {
    const route = routeOf(
      batchOf([
        ...attempt('gauge', 1),
        ...attempt('implement', 1, {
          outcome: { kind: 'failed', retryable: false, reason: 'blocked (findings): Wrong' },
        }),
        ...routed('gauge', 2, 'implement', 'findings'),
      ]),
      { batchId: '12-1', stepId: 'gauge', attempt: 2 },
      () => undefined,
    );
    assert.equal(route?.outDoc, undefined);
    assert.match(route?.text ?? '', /Wrong/);
  });

  const failedOnce = {
    outcome: { kind: 'failed', retryable: true, reason: 'claude crashed' },
  } as const;
  const blockedGauge: Event[] = [
    ...attempt('gauge', 1),
    ...attempt('implement', 1, {
      outcome: { kind: 'failed', retryable: false, reason: 'blocked (findings): Wrong slug' },
    }),
    ...attempt('gauge', 2, failedOnce, { from: 'implement', why: 'findings' }),
  ];
  const third = { batchId: '12-1', stepId: 'gauge', attempt: 3 };

  it('gives a fresh retry of an attempt a findings route scheduled what sent it back', () => {
    const route = planned(
      [...blockedGauge, eventBuilders['step.scheduled']({ ...third, deadlineAt, retry: true })],
      'gauge',
      3,
    );
    assert.deepEqual(route?.source, {
      kind: 'route',
      step: 'gauge',
      from: 'implement',
      why: 'findings',
    });
    assert.match(route?.text ?? '', /Wrong slug/);
  });

  it('gives an attempt that answers after a route what sent the round back', () => {
    const route = planned(
      [...blockedGauge, eventBuilders['step.scheduled']({ ...third, deadlineAt, answered: true })],
      'gauge',
      3,
    );
    assert.match(route?.text ?? '', /Wrong slug/);
  });

  it('gives a second fresh retry in the round what sent it back too: regression test', () => {
    const route = planned(
      [
        ...blockedGauge,
        eventBuilders['step.scheduled']({ ...third, deadlineAt, retry: true }),
        eventBuilders['step.started']({
          at: '2026-10-15T12:00:00.000Z',
          ...third,
          worktree: worktreeOf('gauge-3'),
        }),
        eventBuilders['step.finished']({
          at: '2026-10-15T12:00:00.000Z',
          ...third,
          ...failedOnce,
        }),
        eventBuilders['step.scheduled']({ ...third, attempt: 4, deadlineAt, retry: true }),
      ],
      'gauge',
      4,
    );
    assert.match(route?.text ?? '', /Wrong slug/);
  });

  it('gives an attempt nothing that neither a route nor a retry of one scheduled: regression test', () => {
    const route = planned(
      [...blockedGauge, eventBuilders['step.scheduled']({ ...third, deadlineAt })],
      'gauge',
      3,
    );
    assert.equal(route, undefined);
  });

  it('points an onBlocked route at the out doc of the attempt that blocked, with its reason', () => {
    const route = planned(
      [
        ...attempt('gauge', 1),
        ...attempt('implement', 1, {
          outcome: {
            kind: 'failed',
            retryable: false,
            reason: 'blocked (findings): The test expects the wrong slug',
          },
        }),
        ...routed('gauge', 2, 'implement', 'findings'),
      ],
      'gauge',
      2,
    );
    assert.ok(route !== undefined);
    assert.deepEqual(route.source, {
      kind: 'route',
      step: 'gauge',
      from: 'implement',
      why: 'findings',
    });
    assert.deepEqual(route.outDoc, {
      path: join('/work', 'implement-1', 'implement.md'),
      root: join('/work', 'implement-1'),
    });
    assert.match(route.text, /The test expects the wrong slug/);
  });

  it('reads the out doc of a resumed attempt that blocked where it ran: its session worktree (ADR 0117)', () => {
    const id = '0f8fad5b-d9cb-469f-a165-708677289500';
    const first = { batchId: '12-1', stepId: 'implement', attempt: 1 };
    const second = { ...first, attempt: 2 };
    const ran = join('/work', 'implement-1');
    const route = planned(
      [
        ...attempt('gauge', 1),
        eventBuilders['step.scheduled']({ ...first, deadlineAt }),
        eventBuilders['step.started']({
          at: '2026-10-15T12:00:00.000Z',
          ...first,
          session: { id, agent: 'claude_sub', worktree: ran },
          worktree: worktreeOf('implement-1'),
        }),
        eventBuilders['step.finished']({
          at: '2026-10-15T12:00:00.000Z',
          ...first,
          outcome: { kind: 'failed', retryable: true, reason: 'crashed' },
        }),
        eventBuilders['step.scheduled']({ ...second, deadlineAt, retry: true }),
        eventBuilders['step.started']({
          at: '2026-10-15T12:00:00.000Z',
          ...second,
          session: { id, agent: 'claude_sub', resumes: id, worktree: ran },
        }),
        eventBuilders['step.finished']({
          at: '2026-10-15T12:00:00.000Z',
          ...second,
          outcome: { kind: 'failed', retryable: false, reason: 'blocked (findings): Wrong slug' },
        }),
        ...routed('gauge', 2, 'implement', 'findings'),
      ],
      'gauge',
      2,
    );
    assert.deepEqual(route?.outDoc, { path: join(ran, 'implement.md'), root: ran });
  });
});

describe('routeOf: a check that failed before on the same tree (#1469, ADR 1415)', () => {
  const TREE = 'c'.repeat(40);
  const OTHER = 'd'.repeat(40);

  /** An attempt of green that started on the commit `commit`, finished as `finished` says. */
  const greenAt = (
    number: number,
    commit: string,
    finished: Partial<Extract<Event, { type: 'step.finished' }>>,
  ): Event[] => {
    const ref = { batchId: '12-1', stepId: 'green', attempt: number };
    return [
      eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
      eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        ...ref,
        worktree: { ...worktreeOf(`green-${number}`), commit },
      }),
      eventBuilders['step.finished']({
        at: '2026-10-15T12:00:00.000Z',
        ...ref,
        outcome: { kind: 'succeeded', output: null },
        ...finished,
      }),
    ];
  };

  const killed: Partial<Extract<Event, { type: 'step.finished' }>> = {
    ...greenFailed('ran out of time'),
    outcome: { kind: 'failed', retryable: true, reason: 'ran out of time' },
  };

  const sentBack = (...green: Event[][]): string =>
    planned(
      [...attempt('implement', 1), ...green.flat(), ...routed('implement', 2, 'green', 'failed')],
      'implement',
      2,
    )?.text ?? '';

  it('names that the same check failed before on the same tree', () => {
    const text = sentBack(
      greenAt(1, TREE, greenFailed('not ok 1 - the first run')),
      greenAt(2, TREE, greenFailed('not ok 1 - the second run')),
    );
    assert.match(text, /Step green failed before on the same tree/);
    assert.match(text, /^Step green ended: the check "test" \(npm test\) failed with exit code 1/);
    assert.match(text, /the second run/);
  });

  it('regression test: names nothing of an earlier failure for the first failure of the check on its tree', () => {
    const text = sentBack(greenAt(1, TREE, greenFailed('not ok 1 - the only run')));
    assert.match(text, /^Step green ended: the check "test" \(npm test\) failed with exit code 1/);
    assert.match(text, /the only run/);
    assert.doesNotMatch(text, /failed before/);
  });

  it('regression test: names nothing of an earlier failure when it was on another tree', () => {
    const text = sentBack(
      greenAt(1, TREE, greenFailed('not ok 1 - the first run')),
      greenAt(2, OTHER, greenFailed('not ok 1 - the second run')),
    );
    assert.match(text, /^Step green ended: the check "test" \(npm test\) failed with exit code 1/);
    assert.match(text, /the second run/);
    assert.doesNotMatch(text, /failed before/);
  });

  it('regression test: names nothing of an earlier failure when the engine retries it, as for a check killed at its deadline', () => {
    const text = sentBack(
      greenAt(1, TREE, killed),
      greenAt(2, TREE, greenFailed('not ok 1 - the second run')),
    );
    assert.match(text, /^Step green ended: the check "test" \(npm test\) failed with exit code 1/);
    assert.match(text, /the second run/);
    assert.doesNotMatch(text, /failed before/);
  });

  it('regression test: names nothing of an earlier failure for a round the tests guard refused twice on the same tree', () => {
    const refused = {
      outcome: {
        kind: 'failed',
        retryable: true,
        reason: 'the guard testsUnchanged: the attempt changed a line of the tests of step gauge',
      },
    } as const;
    const route = planned(
      [
        ...attempt('gauge', 1),
        ...attempt('implement', 1, refused),
        ...attempt('implement', 2, refused),
        ...routed('gauge', 2, 'implement', 'failed'),
      ],
      'gauge',
      2,
    );
    assert.match(route?.text ?? '', /^Step implement ended: the guard testsUnchanged/);
    assert.doesNotMatch(route?.text ?? '', /failed before/);
  });
});

describe('routeInput', () => {
  const findings: PlannedRoute = {
    source: { kind: 'route', step: 'gauge', from: 'implement', why: 'findings' },
    text: 'Step implement was blocked: blocked (findings): The test expects the wrong slug',
    outDoc: {
      path: join('/work', 'implement-1', 'implement.md'),
      root: join('/work', 'implement-1'),
    },
  };

  it('is the route input, with the reason and then the out doc that blocked', () => {
    const doc =
      '---\n{ "status": "blocked" }\n---\nThe slug test wants `a-b`, the order says `a_b`.';
    const input = routeInput(findings, { kind: 'text', text: doc });
    assert.equal(input.name, 'route');
    assert.deepEqual(input.source, findings.source);
    assert.ok(input.text.startsWith(findings.text), input.text);
    assert.ok(input.text.includes(doc), input.text);
  });

  it('says in one line that the out doc could not be read, keeping the reason', () => {
    for (const read of [
      { kind: 'missing' },
      { kind: 'unread', reason: 'it is not a regular file' },
    ] as const) {
      const input = routeInput(findings, read);
      assert.ok(input.text.startsWith(findings.text), input.text);
      assert.match(input.text, /out doc .*could not be read/);
    }
  });

  it(`holds the text to ${MAX_ROUTE_INPUT_BYTES} bytes, keeping its start and naming the limit`, () => {
    const replacement = String.fromCodePoint(0xfffd);
    // A 4-byte character after 0 to 3 more bytes puts the cut at every offset inside one.
    for (const shift of ['', 'x', 'xx', 'xxx']) {
      const doc = `---\n{}\n---\n${shift}${'🍺'.repeat(MAX_ROUTE_INPUT_BYTES / 4)}`;
      const { text } = routeInput(findings, { kind: 'text', text: doc });
      assert.ok(Buffer.byteLength(text, 'utf8') <= MAX_ROUTE_INPUT_BYTES, `${text.length}`);
      assert.ok(text.startsWith(findings.text));
      assert.match(text, new RegExp(`\\n\\[cut: [^\\n]*${MAX_ROUTE_INPUT_BYTES} bytes\\]$`));
      assert.equal(text.includes(replacement), false, `a character was cut after "${shift}"`);
    }
  });

  it(`keeps a text of exactly ${MAX_ROUTE_INPUT_BYTES} bytes whole`, () => {
    const failed: PlannedRoute = {
      source: { kind: 'route', step: 'implement', from: 'green', why: 'failed' },
      text: 'x'.repeat(MAX_ROUTE_INPUT_BYTES),
    };
    assert.equal(routeInput(failed).text, failed.text);
  });

  it('is the text of a failed check as it is', () => {
    const failed: PlannedRoute = {
      source: { kind: 'route', step: 'implement', from: 'green', why: 'failed' },
      text: 'Step green failed.',
    };
    assert.deepEqual(routeInput(failed), {
      name: 'route',
      source: failed.source,
      text: 'Step green failed.',
    });
  });
});

describe('routeOf: a pull request that failed its checks (ADR 0219)', () => {
  const pullRequest = 'https://github.com/acme/api/pull/12';
  const head = 'c'.repeat(40);
  const open = 'open-pull-request';
  const failed = {
    name: 'ci / test',
    kind: 'check_run',
    conclusion: 'failure',
    url: 'https://github.com/acme/api/actions/runs/1/job/2',
  } as const;
  const status = { name: 'deploy', kind: 'status', conclusion: 'error' } as const;
  const passed = { name: 'ci / lint', kind: 'check_run', conclusion: 'success' } as const;
  const record = (checks: readonly unknown[], more?: number, of = head): Event =>
    eventBuilders['pull_request.checks_finished']({
      batchId: '12-1',
      pullRequest,
      head: of,
      checks: checks as Extract<Event, { type: 'pull_request.checks_finished' }>['checks'],
      ...(more === undefined ? {} : { more }),
    });
  const sentBack = eventBuilders['step.scheduled']({
    batchId: '12-1',
    stepId: 'implement',
    attempt: 2,
    deadlineAt,
    route: { from: open, why: 'pull_request', pullRequest, head },
  });
  const opened = [...attempt('implement', 1), ...attempt(open, 1)];
  const told =
    "You cannot open these links. The recipe's own checks run on your change after this step.";
  // The text the order keeps, then a closing part for a round whose failed checks include a commit
  // status, which has no Actions run to run again: it offers fixed or a question, not
  // not-this-changes, and says no rerun comes.
  const assertEndsNoRerun = (text: string | undefined, kept: string): void => {
    assert.ok(text !== undefined, 'the pull request round has no route input');
    assert.ok(text.startsWith(`${kept}\n`), `the text does not go on after its kept part: ${text}`);
    const judging = text.slice(kept.length + 1);
    assert.match(judging, /^- `fixed`/m);
    assert.match(judging, /needs_input/);
    assert.doesNotMatch(judging, /^- `not-this-changes`/m);
    assert.match(judging, /Actions run/);
    assert.match(
      judging,
      /no rerun|not (be )?rerun|cannot (be )?rerun|cannot run again|does not run (it|the (failed )?check) again/i,
    );
  };

  it('names each failed check of the record the route names, and none that passed', () => {
    const route = planned([...opened, record([failed, status, passed]), sentBack], 'implement', 2);
    assert.deepEqual(route?.source, {
      kind: 'route',
      step: 'implement',
      from: open,
      why: 'pull_request',
      pullRequest,
    });
    assertEndsNoRerun(
      route?.text,
      [
        `Pull request ${pullRequest} failed its checks on ${head}:`,
        `- ci / test (check run): failure, ${failed.url}`,
        '- deploy (commit status): error',
        told,
      ].join('\n'),
    );
  });

  it("shows the end of each failed Actions job's log under its check, or why it could not be read", () => {
    const route = planned(
      [
        ...opened,
        record([
          {
            ...failed,
            log: { excerpt: '##[group]Run npm test\nnot ok 1 - adds\n##[error]exit 1' },
          },
          { ...failed, name: 'ci / old', log: { unread: 'it has expired (410)' } },
          status,
          passed,
        ]),
        sentBack,
      ],
      'implement',
      2,
    );
    assertEndsNoRerun(
      route?.text,
      [
        `Pull request ${pullRequest} failed its checks on ${head}:`,
        `- ci / test (check run): failure, ${failed.url}`,
        "  The end of its job's log, around its first error:",
        '  ##[group]Run npm test',
        '  not ok 1 - adds',
        '  ##[error]exit 1',
        `- ci / old (check run): failure, ${failed.url}`,
        "  Its job's log could not be read: it has expired (410).",
        '- deploy (commit status): error',
        told,
      ].join('\n'),
    );
  });

  it('holds five long excerpts to the limit of the input', () => {
    const excerpt = 'x'.repeat(MAX_TAIL_LENGTH);
    const checks = Array.from({ length: 5 }, (_, i) => ({
      ...failed,
      name: `t${i}`,
      log: { excerpt },
    }));
    const route = planned([...opened, record(checks), sentBack], 'implement', 2);
    assert.ok(route !== undefined);
    const text = routeInput(route).text;
    assert.ok(Buffer.byteLength(text, 'utf8') <= MAX_ROUTE_INPUT_BYTES);
    assert.equal(text.split(excerpt).length, 6);
  });

  it('says how many checks the record left out', () => {
    const route = planned([...opened, record([failed], 3), sentBack], 'implement', 2);
    assert.match(route?.text ?? '', /\n- and 3 more checks the record left out\n/);
  });

  it('says so when the record of that head is no longer the latest', () => {
    const route = planned(
      [...opened, record([failed]), record([failed], undefined, 'd'.repeat(40)), sentBack],
      'implement',
      2,
    );
    assert.equal(
      route?.text,
      `Pull request ${pullRequest} failed its checks on ${head}; the record of them is no longer the latest.`,
    );
  });

  it('holds the input to its limit', () => {
    const long = Array.from({ length: 100 }, (_, i) => ({
      ...failed,
      name: `${'x'.repeat(190)} ${i}`,
      url: `https://github.com/acme/api/actions/runs/1/job/${'9'.repeat(1900)}${i}`,
    }));
    const route = planned([...opened, record(long), sentBack], 'implement', 2);
    assert.ok(route !== undefined);
    assert.ok(Buffer.byteLength(routeInput(route).text, 'utf8') <= MAX_ROUTE_INPUT_BYTES);
  });
});

describe('routeOf: a pull request that fails its checks on the merged tree (ADR 0226)', () => {
  const pullRequest = 'https://github.com/acme/api/pull/12';
  const head = 'c'.repeat(40);
  const tip = 'e'.repeat(40);
  const open = 'open-pull-request';
  const reading: Extract<GravityReading, { result: 'exited' }> = {
    result: 'exited',
    durationMs: 0,
    check: 'test',
    command: 'npm test',
    exitCode: 1,
    tail: 'not ok 1 - adds\n# fail 1',
  };
  /** The fields of the check of the pull request's head `of` merged with main at `at`, which failed. */
  const checked = (of = head, at = tip) => ({
    batchId: '12-1',
    pullRequest,
    branch: 'main',
    tip: at,
    head: of,
    failed: reading,
  });
  const sentBack = eventBuilders['step.scheduled']({
    batchId: '12-1',
    stepId: 'implement',
    attempt: 2,
    deadlineAt,
    route: { from: open, why: 'pull_request', pullRequest, head, cause: 'merged_check', tip },
  });
  const opened = [...attempt('implement', 1), ...attempt(open, 1)];
  const source = {
    kind: 'route',
    step: 'implement',
    from: open,
    why: 'pull_request',
    pullRequest,
    cause: 'merged_check',
  } as const;

  it('names the check that failed on the merged tree, its tail, and that the base is merged in', () => {
    const route = planned(
      [...opened, eventBuilders['pull_request.base_checked'](checked()), sentBack],
      'implement',
      2,
    );
    assert.deepEqual(route, {
      source,
      text: [
        `Pull request ${pullRequest} merges cleanly with main at ${tip} but fails its checks there:`,
        'the check "test" (npm test) exited with code 1. The end of its output:\nnot ok 1 - adds\n# fail 1',
        "The base is merged into this worktree. The recipe's own checks run on your change after this step.",
      ].join('\n\n'),
    });
  });

  it('the route input after a failing merged-tree check names the failing tests: regression test', () => {
    const named = eventBuilders['pull_request.base_checked']({
      ...checked(),
      failed: { ...reading, tail: '', failing: { tests: ['adds', 'prints usage'], more: 2 } },
    });
    const route = planned([...opened, named, sentBack], 'implement', 2);
    assert.equal(
      route?.text.split('\n\n')[1],
      'the check "test" (npm test) exited with code 1. Failing tests: adds, prints usage (and 2 more). It printed nothing; its report names the failing tests above.',
    );
  });

  it("names the route's tip's check when the same head failed again at another tip", () => {
    const later = eventBuilders['pull_request.base_checked']({
      ...checked(head, 'f'.repeat(40)),
      failed: { ...reading, tail: 'not ok 2 - later' },
    });
    const route = planned(
      [...opened, eventBuilders['pull_request.base_checked'](checked()), later, sentBack],
      'implement',
      2,
    );
    assert.match(route?.text ?? '', /not ok 1 - adds/);
    assert.doesNotMatch(route?.text ?? '', /not ok 2 - later/);
  });

  it('names the latest failure when the same head and tip failed their merged-tree check twice', () => {
    const later = eventBuilders['pull_request.base_checked']({
      ...checked(),
      failed: { ...reading, tail: 'not ok 2 - later' },
    });
    const route = failedTwice(later);
    assert.match(route?.text ?? '', /not ok 2 - later/);
    assert.doesNotMatch(route?.text ?? '', /not ok 1 - adds/);
  });

  /**
   * The route of the round after the merged-tree check of the same head and tip failed once, sent
   * the step back, and then recorded `second`.
   */
  const failedTwice = (second: ReturnType<(typeof eventBuilders)['pull_request.base_checked']>) =>
    planned(
      [
        ...opened,
        eventBuilders['pull_request.base_checked'](checked()),
        sentBack,
        ...attempt('implement', 2).slice(1),
        second,
        { ...sentBack, attempt: 3 },
      ],
      'implement',
      3,
    );

  /** A text that says a check failed before. */
  const FAILED_BEFORE = /\bfailed\b[^.\n]*\bbefore\b/i;

  it('tells the Cellarman that the merged-tree check failed before when it fails again on the same head and tip', () => {
    const route = failedTwice(eventBuilders['pull_request.base_checked'](checked()));
    assert.match(route?.text ?? '', FAILED_BEFORE);
    assert.match(route?.text ?? '', /not ok 1 - adds/);
  });

  it('says nothing of an earlier failure when the merged-tree check failed only at another tip or head', () => {
    const route = planned(
      [
        ...opened,
        eventBuilders['pull_request.base_checked'](checked(head, 'f'.repeat(40))),
        eventBuilders['pull_request.base_checked'](checked('d'.repeat(40))),
        eventBuilders['pull_request.base_checked'](checked()),
        sentBack,
      ],
      'implement',
      2,
    );
    assert.match(route?.text ?? '', /not ok 1 - adds/);
    assert.doesNotMatch(route?.text ?? '', FAILED_BEFORE);
  });

  it('does not count a merged-tree check record with no failure as a failed one for the same head and tip', () => {
    const { failed: _, ...clean } = checked();
    const route = planned(
      [...opened, eventBuilders['pull_request.base_checked'](clean), sentBack],
      'implement',
      2,
    );
    assert.equal(
      route?.text,
      `Pull request ${pullRequest} failed its checks on the merged tree with main at ${tip}; the record of it is no longer there.`,
    );
  });

  it('says so in one line when no check of that head and tip failed', () => {
    const route = planned(
      [...opened, eventBuilders['pull_request.base_checked'](checked('d'.repeat(40))), sentBack],
      'implement',
      2,
    );
    assert.deepEqual(route, {
      source,
      text: `Pull request ${pullRequest} failed its checks on the merged tree with main at ${tip}; the record of it is no longer there.`,
    });
  });
});

describe('routeOf: a pull request that conflicts with the moved base (ADR 0244)', () => {
  const pullRequest = 'https://github.com/acme/api/pull/12';
  const head = 'c'.repeat(40);
  const tip = 'e'.repeat(40);
  const newer = 'f'.repeat(40);
  const open = 'open-pull-request';
  const checked = eventBuilders['pull_request.base_checked']({
    batchId: '12-1',
    pullRequest,
    branch: 'main',
    tip,
    head,
    conflicts: ['src/a.ts', 'logo.png'],
  });
  const route: Extract<ScheduleRoute, { why: 'pull_request' }> = {
    from: open,
    why: 'pull_request',
    pullRequest,
    head,
    cause: 'conflict',
    tip,
  };
  const sentBack = eventBuilders['step.scheduled']({
    batchId: '12-1',
    stepId: 'implement',
    attempt: 2,
    deadlineAt,
    route,
  });
  const opened = [...attempt('implement', 1), ...attempt(open, 1), checked];
  const source = {
    kind: 'route',
    step: 'implement',
    from: open,
    why: 'pull_request',
    pullRequest,
    cause: 'conflict',
    branch: 'main',
  } as const;
  const files: KeptFile[] = [
    { path: 'src/a.ts', status: 'both modified' },
    { path: 'logo.png', status: 'both modified', unmarked: true },
    { path: 'old.ts', status: 'deleted by them', unmarked: true },
    { path: 'new.ts', status: 'added by us' },
  ];
  const head1 = `Pull request ${pullRequest} no longer merges cleanly with main at ${newer}.`;
  const resolve = `Resolve each file, git add it, and git commit to conclude the merge; never abort it. ${testException} The recipe's own checks run on your change after this step.`;
  const plannedWith = (merge: MergeResult | undefined, events: Event[] = [sentBack]) =>
    routeOf(
      batchOf([...opened, ...events]),
      { batchId: '12-1', stepId: 'implement', attempt: 2 },
      outDocOf,
      () => merge,
    );

  for (const { name, merge, text } of [
    {
      name: 'names each file the kept merge left unmerged with its status, and the rest by count',
      merge: { base: newer, kept: { files, more: 3 } },
      text: [
        head1,
        [
          'The merge is in progress in this worktree, with conflict markers in the files git could mark. It left these files unmerged:',
          '- src/a.ts (both modified)',
          '- logo.png (both modified, without conflict markers: binary or unmarked)',
          '- old.ts (deleted by them, without conflict markers)',
          '- new.ts (added by us)',
          '- and 3 more',
        ].join('\n'),
        resolve,
      ],
    },
    {
      name: 'says so when the base merged cleanly at its start',
      merge: { base: newer, merged: 'a'.repeat(40) },
      text: [
        `Pull request ${pullRequest} conflicted with main at ${tip}; the base at ${newer} merged into this worktree without a conflict.`,
        "The recipe's own checks run on your change after this step.",
      ],
    },
    {
      name: 'says so when nothing was merged',
      merge: undefined,
      text: [
        `Pull request ${pullRequest} conflicted with main at ${tip}; the base is not merged into this worktree.`,
        "The recipe's own checks run on your change after this step.",
      ],
    },
  ] as const) {
    it(name, () => {
      assert.deepEqual(plannedWith(merge), { source, text: text.join('\n\n') });
    });
  }

  it('is described in the design of open pull requests as the tests guard behaves', () => {
    const doc = readFileSync(
      join(import.meta.dirname, '..', '..', 'docs', 'design', 'intake', 'open-pull-requests.md'),
      'utf8',
    );
    const line = doc
      .split('\n')
      .find((each) => each.includes("The attempt's `route` input names each file"));
    assert.ok(line !== undefined, 'no line describes the route input of a kept merge');
    assert.doesNotMatch(line, /does not read what a merge resolves/);
    assert.match(line, /left unmerged/);
  });

  it('says a conflicting test file is resolved in the merge commit, and only a test the batch breaks goes to the Gauger (#1267)', () => {
    const merge: MergeResult = {
      base: newer,
      kept: { files: [{ path: 'test/a.test.ts', status: 'both modified' }], more: 0 },
    };
    const text = plannedWith(merge)?.text ?? '';
    assert.ok(text.includes(testException), text);
    assert.ok(text.indexOf(testException) > text.indexOf('test/a.test.ts (both modified)'), text);
  });

  it('says the same to a merged-tree route whose start merge kept a conflict (#1267)', () => {
    const failed = eventBuilders['pull_request.base_checked']({
      batchId: '12-1',
      pullRequest,
      branch: 'main',
      tip,
      head,
      failed: {
        result: 'exited',
        durationMs: 0,
        check: 'test',
        command: 'npm test',
        exitCode: 1,
        tail: 'not ok',
      },
    });
    const merged = eventBuilders['step.scheduled']({
      batchId: '12-1',
      stepId: 'implement',
      attempt: 2,
      deadlineAt,
      route: { ...route, cause: 'merged_check' },
    });
    const got = routeOf(
      batchOf([...attempt('implement', 1), ...attempt(open, 1), failed, merged]),
      { batchId: '12-1', stepId: 'implement', attempt: 2 },
      outDocOf,
      () => ({ base: newer, kept: { files: files.slice(0, 1), more: 0 } }),
    );
    assert.ok((got?.text ?? '').includes(testException), got?.text);
  });

  it('gives a fresh retry of the routed attempt the same input', () => {
    const merge = { base: newer, kept: { files: files.slice(0, 1), more: 0 } };
    const retried: Event[] = [
      sentBack,
      eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: '12-1',
        stepId: 'implement',
        attempt: 2,
      }),
      eventBuilders['step.finished']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: '12-1',
        stepId: 'implement',
        attempt: 2,
        outcome: { kind: 'failed', retryable: true, reason: 'claude crashed' },
      }),
      eventBuilders['step.scheduled']({
        batchId: '12-1',
        stepId: 'implement',
        attempt: 3,
        deadlineAt,
        retry: true,
      }),
    ];
    const got = routeOf(
      batchOf([...opened, ...retried]),
      { batchId: '12-1', stepId: 'implement', attempt: 3 },
      outDocOf,
      () => merge,
    );
    assert.deepEqual(got?.source, source);
    assert.match(got?.text ?? '', /- src\/a\.ts \(both modified\)/);
  });

  it('adds the kept files to a merged-tree route whose start merge conflicted', () => {
    const failed = eventBuilders['pull_request.base_checked']({
      batchId: '12-1',
      pullRequest,
      branch: 'main',
      tip,
      head,
      failed: {
        result: 'exited',
        durationMs: 0,
        check: 'test',
        command: 'npm test',
        exitCode: 1,
        tail: 'not ok',
      },
    });
    const merged = eventBuilders['step.scheduled']({
      batchId: '12-1',
      stepId: 'implement',
      attempt: 2,
      deadlineAt,
      route: { ...route, cause: 'merged_check' },
    });
    const got = routeOf(
      batchOf([...attempt('implement', 1), ...attempt(open, 1), failed, merged]),
      { batchId: '12-1', stepId: 'implement', attempt: 2 },
      outDocOf,
      () => ({ base: newer, kept: { files: files.slice(0, 1), more: 0 } }),
    );
    assert.match(got?.text ?? '', /fails its checks there/);
    assert.match(got?.text ?? '', /It left these files unmerged:\n- src\/a\.ts \(both modified\)/);
    assert.doesNotMatch(got?.text ?? '', /The base is merged into this worktree\./);
  });

  it('tells a resumed session the files still unmerged, and nothing once none are', () => {
    const merge = { base: newer, kept: { files: files.slice(2, 3), more: 0 } };
    assert.deepEqual(keptMergeInput(merge, 'main', 'implement'), {
      name: 'route',
      source: { kind: 'merge', step: 'implement', branch: 'main' },
      text: [
        `The merge of main at ${newer} is still in progress in this worktree. These files are still unmerged:\n- old.ts (deleted by them, without conflict markers)`,
        resolve,
      ].join('\n\n'),
    });
    assert.equal(
      keptMergeInput({ base: newer, merged: 'a'.repeat(40) }, 'main', 'implement'),
      undefined,
    );
  });

  it('tells a resumed session whose kept merge has every file resolved to commit it', () => {
    const merge = { base: newer, kept: { files: [], more: 0 } };
    assert.equal(
      keptMergeInput(merge, 'main', 'implement')?.text,
      [
        `The merge of main at ${newer} is still in progress in this worktree. Every file is resolved.`,
        resolve,
      ].join('\n\n'),
    );
  });
});

describe("routeOf: a conflict at a check step's base merge (#1223)", () => {
  const tip = 'e'.repeat(40);
  const newer = 'f'.repeat(40);
  // The check step's route, whose cause is the conflict at the tip it merged.
  const route: ScheduleRoute = { from: 'green', why: 'failed', cause: { kind: 'conflict', tip } };
  const sentBack = eventBuilders['step.scheduled']({
    batchId: '12-1',
    stepId: 'implement',
    attempt: 2,
    deadlineAt,
    route,
  });
  const conflicted = attempt('green', 1, {
    outcome: {
      kind: 'failed',
      retryable: false,
      reason: 'conflicts with main in src/a.ts, logo.png',
    },
  });
  const files: KeptFile[] = [
    { path: 'src/a.ts', status: 'both modified' },
    { path: 'logo.png', status: 'both modified', unmarked: true },
    { path: 'old.ts', status: 'deleted by them', unmarked: true },
  ];
  const plannedWith = (merge: MergeResult | undefined) =>
    routeOf(
      batchOf([...attempt('implement', 1), ...conflicted, sentBack]),
      { batchId: '12-1', stepId: 'implement', attempt: 2 },
      outDocOf,
      () => merge,
    );
  const kept: MergeResult = { base: newer, kept: { files, more: 3 } };

  it("names each file the kept merge of green's conflict left unmerged, with its status, and the rest by count", () => {
    const text = plannedWith(kept)?.text ?? '';
    assert.ok(
      text.includes(
        [
          '- src/a.ts (both modified)',
          '- logo.png (both modified, without conflict markers: binary or unmarked)',
          '- old.ts (deleted by them, without conflict markers)',
          '- and 3 more',
        ].join('\n'),
      ),
      text,
    );
  });

  it('says to resolve each file, git add it and commit the merge, never abort it', () => {
    const text = plannedWith(kept)?.text ?? '';
    assert.match(text, /Resolve each file/);
    assert.match(text, /git add/);
    assert.match(text, /git commit/);
    assert.match(text, /never abort/);
  });

  it("says a conflicting test file is resolved in the merge commit at a check step's base merge too (#1267)", () => {
    const text = plannedWith(kept)?.text ?? '';
    assert.ok(text.includes(testException), text);
  });

  // Where the start merge kept no conflict, the input says what became of the base, as a pull
  // request's conflict route does.
  it('says the base merged into the worktree without a conflict, when the start merge made a commit', () => {
    const text = plannedWith({ base: newer, merged: 'a'.repeat(40) })?.text ?? '';
    assert.match(text, /Step green ended: conflicts with main in src\/a\.ts, logo\.png/);
    assert.ok(
      text.includes(`the base at ${newer} merged into this worktree without a conflict`),
      text,
    );
    assert.doesNotMatch(text, /Resolve each file|never abort/);
  });

  it('says nothing of a test file in the merge commit when the start merge kept no conflict: regression test', () => {
    const text = plannedWith({ base: newer, merged: 'a'.repeat(40) })?.text ?? '';
    assert.ok(text.includes('merged into this worktree without a conflict'), text);
    assert.ok(!text.includes(testException), text);
  });

  it('says the base is in the worktree already, when the start merge had nothing to merge', () => {
    const text = plannedWith({ base: newer })?.text ?? '';
    assert.ok(text.includes(`the base at ${newer} is in this worktree already`), text);
    assert.doesNotMatch(text, /Resolve each file|never abort/);
  });

  it('says the base is not merged into the worktree, when the start merge recorded nothing', () => {
    const text = plannedWith(undefined)?.text ?? '';
    assert.ok(text.includes('the base is not merged into this worktree'), text);
    assert.doesNotMatch(text, /Resolve each file|never abort/);
  });

  it('says the base is not merged into the worktree, when the start merge aborted on conflicts', () => {
    const text = plannedWith({ base: newer, conflicts: ['src/a.ts'] })?.text ?? '';
    assert.ok(text.includes('the base is not merged into this worktree'), text);
    assert.doesNotMatch(text, /Resolve each file|never abort/);
  });
});

describe("routeOf: a check step's failed run names the base the round's start merged (#1307)", () => {
  const newer = 'f'.repeat(40);
  const failed: ScheduleRoute = { from: 'green', why: 'failed' };
  const sentBack = eventBuilders['step.scheduled']({
    batchId: '12-1',
    stepId: 'implement',
    attempt: 2,
    deadlineAt,
    route: failed,
  });
  const plannedWith = (merge: MergeResult | undefined) =>
    routeOf(
      batchOf([
        ...attempt('implement', 1),
        ...attempt('green', 1, {
          outcome: { kind: 'failed', retryable: false, reason: 'npm test exited 1' },
        }),
        sentBack,
      ]),
      { batchId: '12-1', stepId: 'implement', attempt: 2 },
      outDocOf,
      () => merge,
    );

  it('keeps the check failure, and says the base at the tip merged into the worktree', () => {
    const text = plannedWith({ base: newer, merged: 'a'.repeat(40) })?.text ?? '';
    assert.match(text, /Step green ended: npm test exited 1/);
    assert.ok(
      text.includes(`the base at ${newer} merged into this worktree without a conflict`),
      text,
    );
  });

  it("says a failed check's round has the base in its worktree already, when its start merge had nothing to merge", () => {
    const text = plannedWith({ base: newer })?.text ?? '';
    assert.ok(text.includes(`the base at ${newer} is in this worktree already`), text);
  });

  it('tells the brewer to resolve no merge when the start merge kept none: regression test', () => {
    const text = plannedWith({ base: newer, merged: 'a'.repeat(40) })?.text ?? '';
    assert.match(text, /Step green ended: npm test exited 1/);
    assert.doesNotMatch(text, /Resolve each file|git add|never abort/);
  });
});

describe("routeOf: every finding of a parallel group's round (#938, ADR 0349)", () => {
  // Nip's tasting group, every child's findings sent back.
  const tasters: Readonly<Record<string, { lenses: readonly string[] }>> = {
    correctness: { lenses: ['diff/correctness'] },
    acceptance: { lenses: ['diff/acceptance'] },
    security: { lenses: ['diff/security'] },
    design: { lenses: ['diff/design-conformance', 'diff/test-design'] },
  };
  const groupOf = (stepId: string) => {
    const taster = tasters[stepId];
    return taster === undefined ? undefined : { group: 'taste', ...taster };
  };
  const inGroup = (events: readonly Event[], stepId: string, number: number) =>
    routeOf(
      batchOf(events),
      { batchId: '12-1', stepId, attempt: number },
      outDocOf,
      undefined,
      groupOf,
    );
  const finding = (file: string, line: number, why: string, lens?: string) => ({
    file,
    line,
    severity: 'major' as const,
    why,
    introduced: true,
    confidence: 0.9,
    ...(lens === undefined ? {} : { lens }),
  });
  /**
   * A Taster's attempt that ended done, as an older Foedrum's advisory step did whatever its
   * verdict: `changes` with findings unless `verdict` says otherwise.
   */
  const advised = (
    stepId: string,
    number: number,
    findings: readonly unknown[],
    verdict = findings.length === 0 ? 'approve' : 'changes',
  ) =>
    attempt(stepId, number, {
      outcome: {
        kind: 'succeeded',
        output: {
          status: 'done',
          summary: 'Tasted',
          assumptions: [],
          verdict,
          findings: findings as never,
        },
      },
    });
  /** A Taster's attempt blocked as it asked for changes, its findings recorded. */
  const blocked = (stepId: string, number: number, kept: readonly unknown[], more = 0) =>
    attempt(stepId, number, {
      outcome: {
        kind: 'failed',
        retryable: false,
        reason: `blocked (findings): the Taster asks for changes: ${stepId}`,
      },
      findings: { kept: kept as never, more },
    });
  const acceptanceFinding = finding(
    'src/status.ts',
    40,
    'The order asks for --json; this adds --JSON',
  );
  const doc = '---\n{ "status": "done", "verdict": "changes" }\n---\nThe loop has no deadline.';

  it("gives the step a group's route goes back to every other child's findings of the round, each under its step, lenses and verdict (ADR 0354)", () => {
    const route = inGroup(
      [
        ...attempt('implement', 1),
        ...blocked('correctness', 1, [finding('src/wait.ts', 12, 'No deadline')]),
        ...advised('acceptance', 1, [acceptanceFinding]),
        ...advised('design', 1, [
          finding('docs/status.md', 3, 'The page still says text only', 'diff/design-conformance'),
        ]),
        ...routed('implement', 2, 'correctness', 'findings'),
      ],
      'implement',
      2,
    );
    assert.ok(route !== undefined);
    const { text } = routeInput(route, { kind: 'text', text: doc });
    assert.equal(
      text,
      [
        'Step correctness ended: blocked (findings): the Taster asks for changes: correctness',
        '',
        `Its out doc:\n${doc}`,
        '',
        'The other steps of its parallel group taste, in the same round:',
        '',
        'Step acceptance, through diff/acceptance, asks for changes:',
        '- major in src/status.ts:40: The order asks for --json; this adds --JSON',
        '',
        'Step design, through diff/design-conformance and diff/test-design, asks for changes:',
        '- diff/design-conformance, major in docs/status.md:3: The page still says text only',
      ].join('\n'),
    );
  });

  it("says after the routing step's reason which of its findings cite a place that does not exist in the reviewed code (ADR 0421)", () => {
    const route = inGroup(
      [
        ...attempt('implement', 1),
        ...blocked('correctness', 1, [
          finding('src/wait.ts', 12, 'No deadline'),
          { ...finding('src/login.ts', 34, 'The retry has no limit'), missing: 'line' },
        ]),
        ...routed('implement', 2, 'correctness', 'findings'),
      ],
      'implement',
      2,
    );
    assert.ok(route !== undefined);
    const { text } = routeInput(route, { kind: 'text', text: doc });
    assert.equal(
      text,
      [
        'Step correctness ended: blocked (findings): the Taster asks for changes: correctness',
        '',
        'Of its findings, these cite a place that does not exist in the reviewed code:',
        '- major in src/login.ts:34 (that line does not exist in the reviewed code): The retry has no limit',
        '',
        `Its out doc:\n${doc}`,
      ].join('\n'),
    );
  });

  it("says beside another child's finding that its file does not exist in the reviewed code (ADR 0421)", () => {
    const route = inGroup(
      [
        ...attempt('implement', 1),
        ...blocked('correctness', 1, [finding('src/wait.ts', 12, 'No deadline')]),
        ...advised('acceptance', 1, [
          { ...finding('src/gone.ts', 4, 'The flag is not parsed'), missing: 'file' },
        ]),
        ...routed('implement', 2, 'correctness', 'findings'),
      ],
      'implement',
      2,
    );
    assert.ok(route !== undefined);
    assert.match(
      routeInput(route).text,
      /\nStep acceptance, [^\n]*\n- major in src\/gone\.ts:4 \(that file does not exist in the reviewed code\): The flag is not parsed$/,
    );
  });

  it("gives a second child's recorded findings in the same round, those that asked for changes before those that approved (ADR 0354)", () => {
    const route = inGroup(
      [
        ...attempt('implement', 1),
        ...advised('acceptance', 1, [{ ...acceptanceFinding, severity: 'minor' }], 'approve'),
        ...blocked('correctness', 1, [finding('src/wait.ts', 12, 'No deadline')]),
        ...blocked('security', 1, [finding('src/path.ts', 7, 'The name may hold ../')], 2),
        ...routed('implement', 2, 'correctness', 'findings'),
      ],
      'implement',
      2,
    );
    assert.ok(route !== undefined);
    const { text } = routeInput(route, { kind: 'text', text: doc });
    const others = text.slice(text.indexOf('The other steps'));
    assert.match(
      others,
      /^The other steps[^\n]*\n\nStep security, through diff\/security, asks for changes:\n- major in src\/path\.ts:7: The name may hold \.\.\/\n- and 2 more its attempt did not record\n\nStep acceptance, through diff\/acceptance, approves with findings:\n/,
    );
  });

  it('heads a child blocked by an approval with findings by its verdict, after one that asked for changes: regression test', () => {
    const approving = attempt('acceptance', 1, {
      outcome: {
        kind: 'failed',
        retryable: false,
        reason: 'blocked (findings): the Taster approves with findings: acceptance',
      },
      findings: { kept: [{ ...acceptanceFinding, severity: 'minor' }] as never, more: 0 },
    });
    const route = inGroup(
      [
        ...attempt('implement', 1),
        ...blocked('correctness', 1, [finding('src/wait.ts', 12, 'No deadline')]),
        ...approving,
        ...blocked('security', 1, [finding('src/path.ts', 7, 'The name may hold ../')]),
        ...routed('implement', 2, 'correctness', 'findings'),
      ],
      'implement',
      2,
    );
    assert.ok(route !== undefined);
    const { text } = routeInput(route, { kind: 'text', text: doc });
    const others = text.slice(text.indexOf('The other steps'));
    assert.match(
      others,
      /^The other steps[^\n]*\n\nStep security, through diff\/security, asks for changes:\n- major in src\/path\.ts:7: [^\n]*\n\nStep acceptance, through diff\/acceptance, approves with findings:\n- minor in src\/status\.ts:40: /,
    );
  });

  it("brings no child's findings from a round before the one that sent the batch back", () => {
    const route = inGroup(
      [
        ...attempt('implement', 1),
        ...blocked('correctness', 1, [finding('src/wait.ts', 12, 'No deadline')]),
        ...advised('acceptance', 1, [acceptanceFinding]),
        ...advised('design', 1, [finding('docs/status.md', 3, 'The page says text only')]),
        ...routed('implement', 2, 'correctness', 'findings'),
        eventBuilders['step.finished']({
          at: '2026-10-15T12:00:00.000Z',
          batchId: '12-1',
          stepId: 'implement',
          attempt: 2,
          outcome: { kind: 'succeeded', output: null },
        }),
        // The second round: design tasted again, acceptance not, when correctness sends it back.
        ...blocked('correctness', 2, [finding('src/wait.ts', 14, 'Still no deadline')]),
        ...advised('design', 2, [finding('docs/status.md', 5, 'The page names no flag')]),
        ...routed('implement', 3, 'correctness', 'findings'),
      ],
      'implement',
      3,
    );
    assert.ok(route !== undefined);
    const { text } = routeInput(route, { kind: 'text', text: doc });
    assert.match(text, /\nStep design, [^\n]*asks for changes:\n- major in docs\/status\.md:5: /);
    assert.equal(text.includes('acceptance'), false, text);
    assert.equal(text.includes('docs/status.md:3'), false, text);
  });

  it("cuts the other children's findings first, keeping the routing step's out doc whole and naming what it left out", () => {
    const many = Array.from({ length: 100 }, (_, n) =>
      finding('src/status.ts', n + 1, `${'w'.repeat(900)} ${n}`),
    );
    const route = inGroup(
      [
        ...attempt('implement', 1),
        ...blocked('correctness', 1, [finding('src/wait.ts', 12, 'No deadline')]),
        ...advised('acceptance', 1, many),
        ...advised('design', 1, many.slice(0, 3)),
        ...routed('implement', 2, 'correctness', 'findings'),
      ],
      'implement',
      2,
    );
    assert.ok(route !== undefined);
    const long = `${doc}\n${'d'.repeat(20_000)}`;
    const { text } = routeInput(route, { kind: 'text', text: long });
    assert.ok(Buffer.byteLength(text, 'utf8') <= MAX_ROUTE_INPUT_BYTES, `${text.length}`);
    assert.ok(text.includes(`Its out doc:\n${long}\n`), 'the out doc was cut');
    const kept = text.split('\n').filter((line) => line.startsWith('- major in src/status.ts'));
    assert.ok(kept.length > 0 && kept.length < 100, `${kept.length}`);
    assert.match(
      text,
      new RegExp(
        `\\n\\[cut: past the route input's limit of ${MAX_ROUTE_INPUT_BYTES} bytes, left out: ${100 - kept.length} findings of acceptance, 3 of design\\]$`,
      ),
    );
  });

  it("holds a routing out doc past the limit to it, less the room the group's cut line takes: regression test", () => {
    const route = inGroup(
      [
        ...attempt('implement', 1),
        ...blocked('correctness', 1, [finding('src/wait.ts', 12, 'No deadline')]),
        ...advised('acceptance', 1, [acceptanceFinding]),
        ...routed('implement', 2, 'correctness', 'findings'),
      ],
      'implement',
      2,
    );
    assert.ok(route !== undefined);
    const long = `${doc}\n${'d'.repeat(MAX_ROUTE_INPUT_BYTES + 6_000)}`;
    const { text } = routeInput(route, { kind: 'text', text: long });
    assert.ok(Buffer.byteLength(text, 'utf8') <= MAX_ROUTE_INPUT_BYTES, `${text.length}`);
    assert.match(text, /\n\[cut: the rest is past the route input's limit of \d+ bytes\]\n/);
    assert.match(
      text,
      new RegExp(
        `\\n\\[cut: past the route input's limit of ${MAX_ROUTE_INPUT_BYTES} bytes, left out: 1 finding of acceptance\\]$`,
      ),
    );
  });

  it("takes a child's latest attempt that reviewed, past a later one that failed, and says when one found nothing: regression test", () => {
    const route = inGroup(
      [
        ...attempt('implement', 1),
        ...blocked('correctness', 1, [finding('src/wait.ts', 12, 'No deadline')]),
        ...advised('acceptance', 1, [acceptanceFinding]),
        ...attempt('acceptance', 2, {
          outcome: { kind: 'failed', retryable: true, reason: 'claude crashed' },
        }),
        ...advised('design', 1, []),
        ...routed('implement', 2, 'correctness', 'findings'),
      ],
      'implement',
      2,
    );
    assert.ok(route !== undefined);
    const { text } = routeInput(route, { kind: 'text', text: doc });
    assert.match(
      text,
      /\nStep acceptance, [^\n]*asks for changes:\n- major in src\/status\.ts:40: /,
    );
    assert.match(
      text,
      /\nStep design, through diff\/design-conformance and diff\/test-design, approves: no findings\.$/,
    );
  });

  it('brings nothing from a step of another group next to the routing one: regression test', () => {
    const route = routeOf(
      batchOf([
        ...attempt('implement', 1),
        ...advised('lint', 1, [finding('src/a.ts', 1, 'Unused import')]),
        ...blocked('correctness', 1, [finding('src/wait.ts', 12, 'No deadline')]),
        ...advised('acceptance', 1, [acceptanceFinding]),
        ...routed('implement', 2, 'correctness', 'findings'),
      ]),
      { batchId: '12-1', stepId: 'implement', attempt: 2 },
      outDocOf,
      undefined,
      (stepId) =>
        stepId === 'lint' ? { group: 'early', lenses: ['diff/necessity'] } : groupOf(stepId),
    );
    assert.ok(route !== undefined);
    const { text } = routeInput(route, { kind: 'text', text: doc });
    assert.match(text, /\nStep acceptance, /);
    assert.equal(text.includes('lint'), false, text);
  });

  it('lists the children in the order the batch first scheduled them, not the order they ran in a later round: regression test', () => {
    const route = inGroup(
      [
        ...attempt('implement', 1),
        ...blocked('correctness', 1, [finding('src/wait.ts', 12, 'No deadline')]),
        ...advised('acceptance', 1, []),
        ...advised('design', 1, []),
        ...routed('implement', 2, 'correctness', 'findings'),
        eventBuilders['step.finished']({
          at: '2026-10-15T12:00:00.000Z',
          batchId: '12-1',
          stepId: 'implement',
          attempt: 2,
          outcome: { kind: 'succeeded', output: null },
        }),
        ...blocked('correctness', 2, [finding('src/wait.ts', 14, 'Still no deadline')]),
        ...advised('design', 2, [finding('docs/status.md', 5, 'The page names no flag')]),
        ...advised('acceptance', 2, [acceptanceFinding]),
        ...routed('implement', 3, 'correctness', 'findings'),
      ],
      'implement',
      3,
    );
    assert.ok(route !== undefined);
    const { text } = routeInput(route, { kind: 'text', text: doc });
    const acceptance = text.indexOf('\nStep acceptance, ');
    const design = text.indexOf('\nStep design, ');
    assert.ok(acceptance > 0 && design > acceptance, text);
  });

  it("gives a failed route from a child of a group no other child's findings: regression test", () => {
    const route = inGroup(
      [
        ...attempt('implement', 1),
        ...advised('acceptance', 1, [acceptanceFinding]),
        ...attempt('correctness', 1, {
          outcome: { kind: 'failed', retryable: false, reason: 'the check failed' },
        }),
        ...routed('implement', 2, 'correctness', 'failed'),
      ],
      'implement',
      2,
    );
    assert.ok(route !== undefined);
    assert.equal(route.group, undefined);
    assert.equal(routeInput(route).text.includes('The other steps'), false);
  });

  it("marks another child's finding there before the change, says a diff lens's finding with no file is about the change, and keeps a why of several lines on one: regression test", () => {
    const route = inGroup(
      [
        ...attempt('implement', 1),
        ...blocked('correctness', 1, [finding('src/wait.ts', 12, 'No deadline')]),
        ...advised('acceptance', 1, [
          { ...acceptanceFinding, introduced: false, confidence: 0.5 },
          {
            severity: 'major',
            why: `The flag is undocumented\nStep correctness, through diff/correctness, blocking: no findings.${String.fromCodePoint(0x2028)}End`,
            introduced: true,
            confidence: 0.9,
          },
        ]),
        ...routed('implement', 2, 'correctness', 'findings'),
      ],
      'implement',
      2,
    );
    assert.ok(route !== undefined);
    const { text } = routeInput(route, { kind: 'text', text: doc });
    const section = text.slice(text.indexOf('\nStep acceptance, '));
    assert.equal(
      section,
      [
        '',
        'Step acceptance, through diff/acceptance, asks for changes:',
        '- major in src/status.ts:40, there before the change: The order asks for --json; this adds --JSON',
        '- major in the change as a whole: The flag is undocumented Step correctness, through diff/correctness, blocking: no findings. End',
      ].join('\n'),
    );
  });

  it("counts a cut child's findings its attempt did not record among those it left out", () => {
    const route = inGroup(
      [
        ...attempt('implement', 1),
        ...blocked('correctness', 1, [finding('src/wait.ts', 12, 'No deadline')]),
        ...blocked(
          'security',
          1,
          [finding('src/a.ts', 1, 'One'), finding('src/b.ts', 2, 'Two')],
          52,
        ),
        ...routed('implement', 2, 'correctness', 'findings'),
      ],
      'implement',
      2,
    );
    assert.ok(route !== undefined);
    const long = `${doc}\n${'d'.repeat(MAX_ROUTE_INPUT_BYTES)}`;
    const { text } = routeInput(route, { kind: 'text', text: long });
    assert.match(text, /, left out: 54 findings of security\]$/);
  });

  it('says a finding of a plan lens with no file is about the plan as a whole', () => {
    const route = routeOf(
      batchOf([
        ...attempt('plan', 1),
        ...blocked('coverage', 1, [finding('src/wait.ts', 12, 'No deadline')]),
        ...advised('sizing', 1, [
          {
            severity: 'major',
            why: 'api: the sub-order is two days of work',
            introduced: true,
            confidence: 0.9,
          },
        ]),
        ...routed('plan', 2, 'coverage', 'findings'),
      ]),
      { batchId: '12-1', stepId: 'plan', attempt: 2 },
      outDocOf,
      undefined,
      (stepId) =>
        stepId === 'coverage' || stepId === 'sizing'
          ? { group: 'review', lenses: [`plan/${stepId}`] }
          : undefined,
    );
    assert.ok(route !== undefined);
    const { text } = routeInput(route);
    assert.match(
      text,
      /\nStep sizing, through plan\/sizing, asks for changes:\n- major in the plan as a whole: api: the sub-order is two days of work$/,
    );
  });
});
