// A survivor a round was found to kill with a named test file is killed again by the next Brett
// attempt, which proposes its mutants afresh and runs that file with the same mutant (#1810), so the
// survivor does not come back and use up the route's rounds. A fake git, fake scratch trees and a
// fake test run, as the tests of Brett's own runs have.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { TestRun, TestRunEnd, TestScope } from '../../src/checks/check-runner.ts';
import { mutated } from '../../src/checks/mutant-run.ts';
import type { AttemptRef } from '../../src/engine/attempt-key.ts';
import type { AttemptEnd, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { fold } from '../../src/engine/fold.ts';
import {
  answeredSurvivorsBefore,
  dismissedSurvivorsBefore,
} from '../../src/engine/mutant-rounds.ts';
import type { Event, MutantRecord, SurvivorAnswer } from '../../src/schemas/events.ts';
import { MutantsOutDoc } from '../../src/schemas/out-doc.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import type { Git } from '../../src/workspace/git.ts';
import type { CommitTree } from '../../src/workspace/merge-tree-git.ts';
import {
  brettEvents,
  brettMap,
  CLONE,
  CODE,
  DIFF,
  gitOk,
  HEAD,
  T0,
} from '../helpers/brett-mutated.ts';
import { eventBuilders } from '../helpers/events.ts';
import { type Mutant, mutantEdit } from '../helpers/mutant-edit.ts';
import { baseline, deadlineAt, ran, survivedAdd } from '../helpers/survivor-claims.ts';

const OWN = 'test/unit/add.test.ts';
const CLAIMED = 'test/unit/claimed.test.ts';

const at = (stepId: string, attempt: number): AttemptRef => ({ batchId: '12-1', stepId, attempt });

const worktree = (stepId: string, attempt: number) => ({
  repo: 'acme/api',
  path: join('/work', 'acme.api', 'attempts', '12-1', stepId, String(attempt)),
  branch: `foedrum/12-1/${stepId}/${attempt}`,
  commit: HEAD,
});

/** The record of a survivor at `line` of `file`, as Brett kept it. */
const survivor = (fields: Partial<MutantRecord> = {}): MutantRecord => ({
  ...survivedAdd,
  ...fields,
});

const killed = (file: string, line: number, test = CLAIMED): SurvivorAnswer => ({
  file,
  line,
  test,
  verdict: { kind: 'killed', by: 'adds two numbers' },
});

interface Round {
  /** What the Brett attempt of the round recorded, which a blocking step answers with findings. */
  mutants: MutantRecord[];
  /** What the Gauger's round after it found. */
  answers?: SurvivorAnswer[];
  /** The out doc of the Gauger's round: what it did with each finding, in its dispositions. */
  output?: Extract<StepOutcome, { kind: 'succeeded' }>['output'];
  /** The step whose findings route scheduled the Gauger's round; Brett's unless told otherwise. */
  from?: string;
}

/** The out doc of a Gauger's round that answered with `dispositions`. */
const answering = (...dispositions: Record<string, string | number>[]) => ({
  status: 'done',
  summary: 'Answered',
  dispositions,
});

const REASON = 'the edit changes no behaviour: the swapped operands give the same sum';

/** A disposition of the Gauger at the survivor `file:line`; `fields` is written over it. */
const disposition = (
  kind: string,
  fields: Record<string, string | number> = {},
): Record<string, string | number> => ({
  disposition: kind,
  file: 'src/add.mjs',
  line: 1,
  why: REASON,
  ...fields,
});

/** The batch: each round's Brett attempt blocked on its survivors, the Gauger's answers, and Brett again. */
const batchOf = (rounds: readonly Round[]): Event[] => [
  ...brettEvents.slice(0, 5),
  ...rounds.flatMap(({ mutants, answers = [], output = null, from = 'brett' }, index): Event[] => {
    const attempt = index + 1;
    return [
      eventBuilders['step.scheduled']({ ...at('brett', attempt), deadlineAt }),
      eventBuilders['step.started']({
        ...at('brett', attempt),
        at: T0,
        worktree: worktree('brett', attempt),
      }),
      eventBuilders['step.finished']({
        ...at('brett', attempt),
        at: T0,
        outcome: {
          kind: 'failed',
          retryable: false,
          reason: 'blocked (findings): the tests let a mutant survive',
        },
        mutants,
      }),
      eventBuilders['step.scheduled']({
        ...at('gauge', attempt),
        deadlineAt,
        route: { from, why: 'findings' },
      }),
      eventBuilders['step.started']({
        ...at('gauge', attempt),
        at: T0,
        worktree: worktree('gauge', attempt),
      }),
      eventBuilders['step.finished']({
        ...at('gauge', attempt),
        at: T0,
        outcome: { kind: 'succeeded', output },
        ...(answers.length === 0 ? {} : { survivorAnswers: answers }),
      }),
    ];
  }),
  eventBuilders['step.scheduled']({ ...at('brett', rounds.length + 1), deadlineAt }),
  eventBuilders['step.started']({
    ...at('brett', rounds.length + 1),
    at: T0,
    worktree: worktree('brett', rounds.length + 1),
  }),
];

describe('answeredSurvivorsBefore', () => {
  it('names the test file of each survivor a later round was found to kill, by the attempt that found it', () => {
    const other = survivor({ line: 2, replacement: 'export const add = (a, b) => a * b;' });
    const state = fold(
      batchOf([
        { mutants: [survivor()], answers: [killed('src/add.mjs', 1, 'test/unit/one.test.ts')] },
        { mutants: [other], answers: [killed('src/add.mjs', 2, 'test/unit/two.test.ts')] },
      ]),
    );
    assert.deepStrictEqual(answeredSurvivorsBefore(state, at('brett', 3)), [
      {
        file: 'src/add.mjs',
        line: 1,
        original: survivedAdd.original,
        replacement: survivedAdd.replacement,
        test: 'test/unit/one.test.ts',
      },
      {
        file: 'src/add.mjs',
        line: 2,
        original: other.original,
        replacement: other.replacement,
        test: 'test/unit/two.test.ts',
      },
    ]);
  });

  it('takes an answer for the attempt it follows only, never for an earlier one at the same place', () => {
    // The second round answers line 1, which only the first attempt had as a survivor.
    const state = fold(
      batchOf([
        { mutants: [survivor()] },
        {
          mutants: [{ ...survivedAdd, line: 9, verdict: { kind: 'killed', by: 'adds' } }],
          answers: [killed('src/add.mjs', 1)],
        },
      ]),
    );
    assert.deepStrictEqual(answeredSurvivorsBefore(state, at('brett', 3)), []);
  });

  it('takes no open answer, and none for a survivor whose edit was not recorded', () => {
    const bare: MutantRecord = {
      file: 'src/add.mjs',
      line: 1,
      description: 'add subtracts',
      verdict: { kind: 'survived' },
      durationMs: 0,
    };
    const open: SurvivorAnswer = {
      file: 'src/add.mjs',
      line: 1,
      test: CLAIMED,
      verdict: { kind: 'open', why: 'it survived' },
    };
    assert.deepStrictEqual(
      answeredSurvivorsBefore(
        fold(batchOf([{ mutants: [survivor()], answers: [open] }])),
        at('brett', 2),
      ),
      [],
    );
    assert.deepStrictEqual(
      answeredSurvivorsBefore(
        fold(batchOf([{ mutants: [bare], answers: [killed('src/add.mjs', 1)] }])),
        at('brett', 2),
      ),
      [],
    );
  });

  it('is empty for an attempt that is not on the batch’s path', () => {
    const state = fold(batchOf([{ mutants: [survivor()], answers: [killed('src/add.mjs', 1)] }]));
    assert.deepStrictEqual(answeredSurvivorsBefore(state, at('brett', 7)), []);
  });
});

/** `events` without the end of `stepId`'s attempt: a run that has not finished. */
const unfinished = (events: readonly Event[], stepId: string, attempt: number): Event[] =>
  events.filter(
    (event) =>
      !(event.type === 'step.finished' && event.stepId === stepId && event.attempt === attempt),
  );

describe('answeredSurvivorsBefore, a path that holds a run not finished', () => {
  it('is empty for a batch the state does not hold', () => {
    const state = fold(batchOf([{ mutants: [survivor()], answers: [killed('src/add.mjs', 1)] }]));
    assert.deepStrictEqual(
      answeredSurvivorsBefore(state, { batchId: '99-9', stepId: 'brett', attempt: 2 }),
      [],
    );
  });

  it('skips a Brett attempt not finished and keeps the one after it', () => {
    const other = survivor({ line: 2, replacement: 'export const add = (a, b) => a * b;' });
    const state = fold(
      unfinished(
        batchOf([
          { mutants: [survivor()], answers: [killed('src/add.mjs', 1)] },
          { mutants: [other], answers: [killed('src/add.mjs', 2, 'test/unit/two.test.ts')] },
        ]),
        'brett',
        1,
      ),
    );
    assert.deepStrictEqual(answeredSurvivorsBefore(state, at('brett', 3)), [
      {
        file: 'src/add.mjs',
        line: 2,
        original: other.original,
        replacement: other.replacement,
        test: 'test/unit/two.test.ts',
      },
    ]);
  });

  it('takes no answer from a round not finished', () => {
    const state = fold(
      unfinished(
        batchOf([{ mutants: [survivor()], answers: [killed('src/add.mjs', 1)] }]),
        'gauge',
        1,
      ),
    );
    assert.deepStrictEqual(answeredSurvivorsBefore(state, at('brett', 2)), []);
  });
});

// A Gauger's round that dismisses a survivor as equivalent commits no test, so no later run can show
// it killed: the dismissal and its reason are what the next Brett attempt keeps of it (#1965).
describe('dismissedSurvivorsBefore', () => {
  const other = survivor({ line: 2, replacement: 'export const add = (a, b) => a * b;' });
  const dismissedOne = {
    file: 'src/add.mjs',
    line: 1,
    original: survivedAdd.original,
    replacement: survivedAdd.replacement,
    why: REASON,
  };
  const keptFrom = (rounds: readonly Round[], attempt = rounds.length + 1) =>
    dismissedSurvivorsBefore(fold(batchOf(rounds)), at('brett', attempt));

  it('names a survivor the round after it dismissed, with the round’s reason', () => {
    const output = answering(disposition('dismissed'));
    assert.deepStrictEqual(keptFrom([{ mutants: [survivor()], output }]), [dismissedOne]);
  });

  it('names each survivor with the reason its own attempt’s round gave', () => {
    const rounds = [
      { mutants: [survivor()], output: answering(disposition('dismissed')) },
      { mutants: [other], output: answering(disposition('dismissed', { line: 2, why: 'x' })) },
    ];
    assert.deepStrictEqual(keptFrom(rounds), [
      dismissedOne,
      {
        file: 'src/add.mjs',
        line: 2,
        original: other.original,
        replacement: other.replacement,
        why: 'x',
      },
    ]);
  });

  it('keeps a dismissal for every later attempt, not only the one after it', () => {
    const rounds = [
      { mutants: [survivor()], output: answering(disposition('dismissed')) },
      { mutants: [{ ...survivedAdd, line: 9, verdict: { kind: 'killed' as const, by: 'adds' } }] },
    ];
    assert.deepStrictEqual(keptFrom(rounds), [dismissedOne]);
  });

  it('names a survivor of a step the disposition names as the finder', () => {
    const output = answering(disposition('dismissed', { step: 'brett' }));
    assert.deepStrictEqual(keptFrom([{ mutants: [survivor()], output }]), [dismissedOne]);
  });

  it('names no survivor when the disposition names another step as the finder', () => {
    const output = answering(disposition('dismissed', { step: 'taste-tests' }));
    assert.deepStrictEqual(keptFrom([{ mutants: [survivor()], output }]), []);
  });

  it('names no survivor for a dismissal in a round another step’s findings route sent', () => {
    const output = answering(disposition('dismissed'));
    assert.deepStrictEqual(
      keptFrom([{ mutants: [survivor()], output, from: 'taste-tests' }], 2),
      [],
    );
  });

  for (const kind of ['pre-existing', 'not-this-changes', 'fixed']) {
    it(`names no survivor for a ${kind} disposition at its place`, () => {
      const output = answering(disposition(kind));
      assert.deepStrictEqual(keptFrom([{ mutants: [survivor()], output }]), []);
    });
  }

  it('names no survivor for a dismissal at another file or line than its place', () => {
    const elsewhere = answering(
      disposition('dismissed', { file: 'src/other.mjs' }),
      disposition('dismissed', { line: 2 }),
    );
    assert.deepStrictEqual(keptFrom([{ mutants: [survivor()], output: elsewhere }]), []);
  });

  it('names no survivor for a dismissal at the place of a mutant that was killed', () => {
    const killedAdd = { ...survivedAdd, verdict: { kind: 'killed' as const, by: 'adds' } };
    const output = answering(disposition('dismissed'));
    assert.deepStrictEqual(keptFrom([{ mutants: [killedAdd], output }]), []);
  });

  it('names no survivor whose edit was not recorded, which no later attempt can match', () => {
    const bare: MutantRecord = {
      file: 'src/add.mjs',
      line: 1,
      description: 'add subtracts',
      verdict: { kind: 'survived' },
      durationMs: 0,
    };
    const output = answering(disposition('dismissed'));
    assert.deepStrictEqual(keptFrom([{ mutants: [bare], output }]), []);
  });

  it('takes a dismissal for the attempt it follows only, never for an earlier one at the same place', () => {
    const rounds = [
      { mutants: [survivor()] },
      {
        mutants: [{ ...survivedAdd, line: 9, verdict: { kind: 'killed' as const, by: 'adds' } }],
        output: answering(disposition('dismissed')),
      },
    ];
    assert.deepStrictEqual(keptFrom(rounds), []);
  });

  it('is empty for a round that dismissed nothing, and for an out doc that lists no dispositions', () => {
    assert.deepStrictEqual(keptFrom([{ mutants: [survivor()] }]), []);
    assert.deepStrictEqual(
      keptFrom([{ mutants: [survivor()], output: { status: 'done', summary: 'Answered' } }]),
      [],
    );
  });

  it('takes no dismissal from a round not finished', () => {
    const events = unfinished(
      batchOf([{ mutants: [survivor()], output: answering(disposition('dismissed')) }]),
      'gauge',
      1,
    );
    assert.deepStrictEqual(dismissedSurvivorsBefore(fold(events), at('brett', 2)), []);
  });

  it('is empty for an attempt that is not on the batch’s path, and for a batch the state does not hold', () => {
    const rounds = [{ mutants: [survivor()], output: answering(disposition('dismissed')) }];
    assert.deepStrictEqual(keptFrom(rounds, 7), []);
    assert.deepStrictEqual(
      dismissedSurvivorsBefore(fold(batchOf(rounds)), {
        batchId: '99-9',
        stepId: 'brett',
        attempt: 2,
      }),
      [],
    );
  });
});

const git: Git = async (_cwd, args) => {
  if (args.includes('diff')) return gitOk(DIFF);
  if (args.includes('cat-file') && args.includes('-t')) {
    const path = args.find((arg) => arg.includes(':'))?.split(/:(.*)/s)[1] ?? '';
    return path.startsWith('test/unit/')
      ? gitOk('blob\n')
      : { code: 128, stdout: '', stderr: `fatal: path '${path}' does not exist` };
  }
  if (args.includes('cat-file')) return gitOk(CODE);
  return { code: 128, stdout: '', stderr: `fatal: unexpected git ${args.join(' ')}` };
};

const brettProposing = (mutants: readonly Mutant[]): BrewerRunner => ({
  start: () => ({
    ended: Promise.resolve({
      ending: {
        kind: 'succeeded',
        output: {
          status: 'done',
          summary: 'Mutants',
          mutants: mutants.map((each) => ({ ...each, tests: [...each.tests] })),
        },
      },
    }),
    stop: () => {},
  }),
  progress: () => undefined,
});

/** Brett's second attempt after `rounds`, proposing `proposed`; a mutant dies only when `CLAIMED` runs. */
const secondAttempt = async (
  rounds: readonly Round[],
  proposed: readonly Mutant[],
  blocking = false,
) => {
  const edits = new Map<string, string | undefined>();
  const asked: (readonly string[] | undefined)[] = [];
  const tree: CommitTree = async (_commit, use, options = {}) => {
    const path = join('/scratch', String(edits.size + 1));
    edits.set(path, options.edit?.rewrite(CODE));
    return use(path);
  };
  const testRun: TestRun = async (where, _modules, _deadline, _signal, scope?: TestScope) => {
    const edit = edits.get(where.path);
    asked.push(scope?.files);
    const outcome: TestRunEnd =
      edit?.includes('a - b') === true && scope?.files?.includes(CLAIMED) === true
        ? ran({ ...baseline, 'adds two numbers': 'failed' })
        : ran(baseline);
    return outcome.kind === 'ran' && scope?.files !== undefined
      ? { ...outcome, files: scope.files }
      : outcome;
  };
  const state = fold(batchOf(rounds));
  const wrapped = mutated({
    runner: brettProposing(proposed),
    state: () => state,
    mutates: () => true,
    git,
    clone: () => CLONE,
    testMap: async () => brettMap,
    tree: () => tree,
    testRun,
    platform: 'linux',
    clock: () => new Date(T0),
  });
  const limits = { outDoc: { file: 'mutants.md', schema: MutantsOutDoc }, blocking };
  const ended: AttemptEnd = await wrapped.start({ ref: at('brett', rounds.length + 1), limits })
    .ended;
  return {
    verdicts: ended.mutants?.map(({ verdict }) => verdict.kind),
    records: ended.mutants ?? [],
    reasons: (ended.mutants ?? []).flatMap(({ verdict }) =>
      verdict.kind === 'invalid' ? [verdict.reason] : [],
    ),
    asked,
    ending: ended.ending.kind,
  };
};

const proposes = mutantEdit({ tests: [OWN] });

describe('mutated, a survivor an earlier round was found to kill', () => {
  it('runs the file the round named with the same mutant, and kills it', async () => {
    const { verdicts, asked } = await secondAttempt(
      [{ mutants: [survivor()], answers: [killed('src/add.mjs', 1)] }],
      [proposes],
    );
    assert.deepStrictEqual(verdicts, ['killed']);
    // Sorted with Brett's own file, and the unmutated run of the pair first.
    assert.deepStrictEqual(asked, [
      [OWN, CLAIMED],
      [OWN, CLAIMED],
    ]);
  });

  it('survives, running its own file alone, when nothing was found to kill it', async () => {
    const { verdicts, asked } = await secondAttempt([{ mutants: [survivor()] }], [proposes]);
    assert.deepStrictEqual(verdicts, ['survived']);
    assert.deepStrictEqual(asked, [[OWN], [OWN]]);
  });

  // Each of the five parts of its place that must agree, one of them off at a time.
  const cases: [string, Round][] = [
    [
      'an answer that left the finding open',
      {
        mutants: [survivor()],
        answers: [
          { file: 'src/add.mjs', line: 1, test: CLAIMED, verdict: { kind: 'open', why: 'x' } },
        ],
      },
    ],
    [
      'a survivor in another file',
      { mutants: [survivor({ file: 'src/other.mjs' })], answers: [killed('src/other.mjs', 1)] },
    ],
    [
      'a survivor on another line',
      { mutants: [survivor({ line: 2 })], answers: [killed('src/add.mjs', 2)] },
    ],
    [
      'a survivor of another original line',
      {
        mutants: [survivor({ original: 'export const sub = (a, b) => a - b;' })],
        answers: [killed('src/add.mjs', 1)],
      },
    ],
    [
      'a survivor of another replacement',
      {
        mutants: [survivor({ replacement: 'export const add = (a, b) => a * b;' })],
        answers: [killed('src/add.mjs', 1)],
      },
    ],
  ];
  for (const [what, round] of cases) {
    it(`adds no file for ${what}`, async () => {
      const { verdicts, asked } = await secondAttempt([round], [proposes]);
      assert.deepStrictEqual(verdicts, ['survived']);
      assert.deepStrictEqual(asked, [[OWN], [OWN]]);
    });
  }
});

// The same survivor, proposed again by an attempt that tests the whole change afresh, must not come
// back and block the batch once a round dismissed it (#1965): a blocking attempt that would end
// blocked on it succeeds instead.
describe('mutated, a survivor an earlier round dismissed as equivalent', () => {
  const dismissed: Round = {
    mutants: [survivor()],
    output: answering(disposition('dismissed')),
  };

  it('does not block on the same mutant proposed again, and records it invalid with the dismissal’s reason', async () => {
    const { verdicts, reasons, ending } = await secondAttempt([dismissed], [proposes], true);
    assert.equal(ending, 'succeeded');
    assert.deepStrictEqual(verdicts, ['invalid']);
    assert.equal(reasons.length, 1);
    assert.ok(reasons[0]?.includes(REASON), reasons[0]);
  });

  it('does not block on it in a later attempt either, after an attempt that left no survivor between', async () => {
    const between: Round = {
      mutants: [{ ...survivedAdd, line: 9, verdict: { kind: 'killed', by: 'adds' } }],
    };
    const { verdicts, reasons, ending } = await secondAttempt(
      [dismissed, between],
      [proposes],
      true,
    );
    assert.equal(ending, 'succeeded');
    assert.deepStrictEqual(verdicts, ['invalid']);
    assert.equal(reasons.length, 1);
    assert.ok(reasons[0]?.includes(REASON), reasons[0]);
  });

  // The merge brief names a dismissed mutant by its edit, which only the record can carry.
  it('keeps the edit of the mutant it records invalid from a dismissal', async () => {
    const { records } = await secondAttempt([dismissed], [proposes], true);
    assert.equal(records.length, 1);
    assert.equal(records[0]?.verdict.kind, 'invalid');
    assert.equal(records[0]?.original, survivedAdd.original);
    assert.equal(records[0]?.replacement, survivedAdd.replacement);
  });

  it('keeps no edit for a mutant invalid for another reason than a dismissal: regression test', async () => {
    const stray = mutantEdit({ file: 'src/other.mjs', tests: [OWN] });
    const { records } = await secondAttempt([dismissed], [stray], true);
    assert.equal(records.length, 1);
    assert.equal(records[0]?.verdict.kind, 'invalid');
    assert.equal(records[0]?.original, undefined);
    assert.equal(records[0]?.replacement, undefined);
  });

  it('still blocks on a mutant a round did not dismiss, beside the dismissed one', async () => {
    // Another edit of the same line: a place is where the dismissal ends, the edit is what it covers.
    const times = mutantEdit({
      replacement: 'export const add = (a, b) => a * b;',
      description: 'add multiplies',
    });
    const { verdicts, ending } = await secondAttempt([dismissed], [proposes, times], true);
    assert.equal(ending, 'blocked');
    assert.equal(verdicts?.filter((kind) => kind === 'survived').length, 1);
  });

  // The five parts of its place that must agree, one of them off at a time: the code at that line
  // changed, or it is another mutant, so the dismissal does not hold for it.
  const elsewhere: [string, Round][] = [
    [
      'a dismissal of a survivor in another file',
      {
        mutants: [survivor({ file: 'src/other.mjs' })],
        output: answering(disposition('dismissed', { file: 'src/other.mjs' })),
      },
    ],
    [
      'a dismissal of a survivor on another line',
      {
        mutants: [survivor({ line: 2 })],
        output: answering(disposition('dismissed', { line: 2 })),
      },
    ],
    [
      'a dismissal of a survivor of another original line, the line having changed since',
      {
        mutants: [survivor({ original: 'export const sub = (a, b) => a - b;' })],
        output: answering(disposition('dismissed')),
      },
    ],
    [
      'a dismissal of a survivor of another replacement',
      {
        mutants: [survivor({ replacement: 'export const add = (a, b) => a * b;' })],
        output: answering(disposition('dismissed')),
      },
    ],
    [
      'a disposition that is not a dismissal',
      { mutants: [survivor()], output: answering(disposition('pre-existing')) },
    ],
    [
      'a dismissal naming another step as the finder',
      {
        mutants: [survivor()],
        output: answering(disposition('dismissed', { step: 'taste-tests' })),
      },
    ],
  ];
  for (const [what, round] of elsewhere) {
    it(`still blocks on the mutant for ${what}: regression test`, async () => {
      const { verdicts, ending } = await secondAttempt([round], [proposes], true);
      assert.equal(ending, 'blocked');
      assert.deepStrictEqual(verdicts, ['survived']);
    });
  }
});
