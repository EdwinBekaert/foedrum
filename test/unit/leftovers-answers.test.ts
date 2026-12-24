// Which finding an answer that names no step counts for, when two reviewers raised one at its place,
// and what an answer a later round may have settled still leaves to file. Pure: the events are folded.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { roundsBeforeRewind } from '../../src/brewers/attempt-rounds.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { remarksOf } from '../../src/engine/leftovers.ts';
import { lensRounds } from '../../src/engine/lens-rounds.ts';
import { filedIssues, preExistingOf } from '../../src/engine/pre-existing-issues.ts';
import { pullRequestText, stepReports } from '../../src/engine/pull-request.ts';
import {
  dispositionKey,
  type StepLenses,
  securityDispositions,
  withheldFinding,
  withheldOfStep,
} from '../../src/engine/security-findings.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Disposition, TastingFinding } from '../../src/schemas/out-doc.ts';
import {
  foundFindingsAttempt,
  scheduledAttempt,
  startedAttempt,
  succeededWithOutput,
} from '../helpers/commit-round-events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { findingsStopEvents } from '../helpers/findings-stop.ts';
import { fixed, leftAsPreExisting } from '../helpers/follow-on-endings.ts';
import { onCode } from '../helpers/gauger-answer-stop.ts';
import { stored } from '../helpers/stored-finding.ts';

const tip = 'c'.repeat(40);
/** A batch ordered and routed, with nothing run yet. */
const routed = findingsStopEvents().slice(0, 2);
const batchOf = (events: readonly Event[]) => {
  const batch = fold(events).batches.get('b1');
  assert.ok(batch !== undefined);
  return batch;
};

const plain: TastingFinding = { ...onCode, lens: 'diff/correctness' };
const leak: TastingFinding = {
  ...onCode,
  lens: 'diff/security',
  why: 'the session is not checked',
};
const elsewhere: TastingFinding = { ...leak, line: 9 };
const lensesOf: StepLenses = (stepId) => [`diff/${stepId}`];

/** A Taster's round of `stepId` blocked by `findings`. */
const raised = (stepId: string, findings: TastingFinding[]): Event[] => [
  scheduledAttempt(stepId, 1),
  startedAttempt(stepId, 1, tip),
  foundFindingsAttempt(stepId, 1, findings.map(stored)),
];

/** A brewer's attempt that answers `dispositions`, brought back by the route of `from` when given. */
const answered = (dispositions: Disposition[], from?: string, attempt = 1): Event[] => [
  scheduledAttempt(
    'implement',
    attempt,
    from === undefined ? undefined : { from, why: 'findings' },
  ),
  startedAttempt('implement', attempt, tip),
  succeededWithOutput('implement', attempt, tip, {
    status: 'done',
    summary: 'Answered',
    assumptions: [],
    dispositions: dispositions.map((each) => ({ ...each })),
  }),
];

/** Both reviewers raise at one place, and the answer comes back by correctness's route. */
const group = (answer: Disposition, security = leak): Event[] => [
  ...routed,
  ...raised('correctness', [plain]),
  ...raised('security', [security]),
  ...answered([answer], 'correctness'),
];

const filedKeys = (events: readonly Event[]) =>
  preExistingOf(batchOf(events), lensesOf).map(({ key, security }) => [key.effect, security]);

describe('a pre-existing answer that names no step, at a security finding’s place', () => {
  const events = group(leftAsPreExisting(plain));

  it('opens the Brewery issue of the security finding too', () => {
    assert.deepStrictEqual(filedKeys(events), [
      ['pre-existing.correctness.1.1', false],
      ['pre-existing.security.1.1', true],
    ]);
  });

  it('keeps its words out of the pull request’s body and the leftovers issue', () => {
    const batch = batchOf(events);
    const reports = stepReports(batch, lensesOf);
    const { body } = pullRequestText({ title: 'Add a flag', reports });
    assert.doesNotMatch(body, /It was never there/);
    assert.deepStrictEqual(
      remarksOf(batch, lensesOf).map(({ stepId, words, left }) => [stepId, words, left]),
      [['correctness', plain.why, undefined]],
    );
  });

  it('keeps its words in both once no security finding is at its place', () => {
    const batch = batchOf(group(leftAsPreExisting(plain), elsewhere));
    const reports = stepReports(batch, lensesOf);
    const { body } = pullRequestText({ title: 'Add a flag', reports });
    assert.match(body, /It was never there/);
    assert.deepStrictEqual(
      remarksOf(batch, lensesOf).map(({ left }) => left),
      [{ why: 'It was never there', by: 'implement' }],
    );
  });

  for (const [what, answer] of [
    ['one marked fixed', fixed(plain)],
    ['one that names the other step', { ...leftAsPreExisting(plain), step: 'correctness' }],
    ['one at another line', leftAsPreExisting(elsewhere)],
  ] as const) {
    it(`opens no security issue for ${what}`, () => {
      assert.deepStrictEqual(
        filedKeys(group(answer)).filter(([, security]) => security),
        [],
      );
    });
  }

  it('opens no security issue once another answer says the security finding is fixed: regression test', () => {
    const events = [
      ...routed,
      ...raised('correctness', [plain]),
      ...raised('security', [leak]),
      ...answered([leftAsPreExisting(plain), { ...fixed(leak), step: 'security' }], 'correctness'),
    ];
    assert.deepStrictEqual(filedKeys(events), [['pre-existing.correctness.1.1', false]]);
  });

  it('opens no security issue for an answer written before the security round', () => {
    const before = [
      ...routed,
      ...raised('correctness', [plain]),
      ...answered([leftAsPreExisting(plain)], 'correctness'),
      ...raised('security', [leak]),
    ];
    assert.deepStrictEqual(filedKeys(before), [['pre-existing.correctness.1.1', false]]);
  });

  it('lists the Brewery issue of a finding that only its step makes a security one', () => {
    const state = fold([
      ...group(leftAsPreExisting(plain), { ...leak, lens: 'diff/design' }),
      eventBuilders['effect.applied']({
        key: effectKey.encode({ batchId: 'b1', effect: 'pre-existing.security.1.1' }),
        result: { number: 7, id: 70 },
      }),
    ]);
    assert.deepStrictEqual(filedIssues(state, 'b1'), [{ number: 7 }]);
  });
});

describe('which introduced security finding a pre-existing answer holds back', () => {
  /** Whether the finding `found` of the security step's round may not be named, after `events`. */
  const held = (events: readonly Event[], found: TastingFinding = leak): boolean =>
    withheldFinding(batchOf(events), lensesOf)('security', 1, stored(found));

  it('one at its place that names no step, or its step', () => {
    assert.equal(held(group(leftAsPreExisting(plain))), true);
    assert.equal(held(group({ ...leftAsPreExisting(plain), step: 'security' })), true);
  });

  it('one raised again by its lens that an answer at its place naming no step may be about', () => {
    const again = [
      ...group(leftAsPreExisting(plain)),
      scheduledAttempt('security', 2),
      startedAttempt('security', 2, tip),
      foundFindingsAttempt('security', 2, [stored(leak)]),
    ];
    const withheld = withheldFinding(batchOf(again), lensesOf);
    assert.equal(withheld('security', 2, stored(leak)), true);
    assert.equal(withheld('security', 2, stored({ ...leak, lens: 'diff/design' })), false);
  });

  it('one no round raised in its words, by any answer at its place', () => {
    const withheld = withheldOfStep(batchOf(group(leftAsPreExisting(plain))), lensesOf);
    const unknown = stored({ ...leak, why: 'no round has these words' });
    assert.equal(withheld('security', unknown), true);
    assert.equal(withheld('security', { ...unknown, line: 99 }), false);
  });

  it('none in a batch that scheduled no step', () => {
    assert.equal(held(routed), false);
  });

  it('none at its place that names another step', () => {
    assert.equal(held(group({ ...leftAsPreExisting(plain), step: 'correctness' })), false);
  });

  it('none at another line', () => {
    assert.equal(held(group(leftAsPreExisting({ ...plain, line: 99 }))), false);
  });

  it('none written before its step raised there', () => {
    const before = [
      ...routed,
      ...raised('correctness', [plain]),
      ...answered([leftAsPreExisting(plain)], 'correctness'),
      ...raised('security', [leak]),
    ];
    assert.equal(held(before), false);
  });

  it('none about the change as a whole that answers another finding about it', () => {
    const { file: _, line: _line, ...wholePlain } = plain;
    const { file: __, line: __line, ...wholeLeak } = leak;
    const events = [
      ...routed,
      ...raised('correctness', [wholePlain]),
      ...raised('security', [wholeLeak]),
      ...answered([leftAsPreExisting(wholePlain)], 'correctness'),
    ];
    assert.equal(held(events, wholeLeak), false);
    assert.deepStrictEqual(filedKeys(events), [['pre-existing.correctness.1.1', false]]);
  });

  it('none about the change as a whole that answers another step in the same words: regression test', () => {
    const { file: _, line: _line, ...wholePlain } = plain;
    const sameWords: TastingFinding = { ...wholePlain, lens: 'diff/security' };
    const events = [
      ...routed,
      ...raised('correctness', [wholePlain]),
      ...raised('security', [sameWords]),
      ...answered([leftAsPreExisting(wholePlain)], 'correctness'),
    ];
    assert.equal(held(events, sameWords), false);
  });
});

describe('a pre-existing answer of a rewound brewer, at the place of a finding of no security lens', () => {
  for (const [what, security] of [
    ['only its file', elsewhere],
    ['only its line', { ...leak, file: 'src/other.ts' }],
  ] as const) {
    it(`is none of a security finding that shares ${what}: regression test`, () => {
      const batch = batchOf([
        ...routed,
        ...raised('correctness', [plain]),
        ...raised('security', [security]),
        ...answered([leftAsPreExisting(plain)]),
      ]);
      assert.deepStrictEqual([...securityDispositions(batch, lensesOf)], []);
    });
  }
});

describe('a pre-existing answer that names no step, at a place no finding has', () => {
  const offByOne = leftAsPreExisting({ ...plain, line: 99 });

  it('is held back once a security step tasted', () => {
    const batch = batchOf(group(offByOne));
    const reports = stepReports(batch, lensesOf);
    assert.doesNotMatch(
      pullRequestText({ title: 'Add a flag', reports }).body,
      /It was never there/,
    );
    assert.deepStrictEqual([...securityDispositions(batch, lensesOf)], [dispositionKey(offByOne)]);
  });

  it('is not held back when no step that tasted is a security one', () => {
    const batch = batchOf(group(offByOne));
    assert.deepStrictEqual([...securityDispositions(batch, () => ['diff/correctness'])], []);
  });
});

describe('a pre-existing answer that names a step, at a place no finding has', () => {
  const named = { ...leftAsPreExisting({ ...plain, line: 99 }), step: 'correctness' };

  it('is not held back once the round of that step holds it: regression test', () => {
    const batch = batchOf(group(named));
    assert.deepStrictEqual([...securityDispositions(batch, lensesOf)], []);
  });

  it('is held back when no round holds it and a security step tasted: regression test', () => {
    const batch = batchOf([
      ...routed,
      ...raised('correctness', [plain]),
      ...raised('security', [leak]),
      ...answered([named]),
    ]);
    assert.deepStrictEqual([...securityDispositions(batch, lensesOf)], [dispositionKey(named)]);
  });
});

describe('a finding a later round marks past the ten it files', () => {
  it('is filed by the answer of its earlier round', () => {
    const others = Array.from({ length: 10 }, (_, at) => ({
      ...leak,
      line: at + 20,
      introduced: false,
    }));
    const events = [
      ...routed,
      ...raised('security', [leak]),
      ...answered([leftAsPreExisting(leak)], 'security'),
      scheduledAttempt('security', 2),
      startedAttempt('security', 2, tip),
      succeededWithOutput('security', 2, tip, {
        status: 'done',
        summary: 'Tasted',
        assumptions: [],
        verdict: 'approve',
        // Through JSON, as the event log keeps it: a finding's optional keys are left out.
        findings: JSON.parse(
          JSON.stringify([...others, { ...leak, severity: 'minor', introduced: false }]),
        ),
      }),
    ];
    const keys = filedKeys(events).map(([key]) => key);
    assert.deepStrictEqual(keys.slice(0, 2), [
      'pre-existing.security.1.1',
      'pre-existing.security.2.1',
    ]);
    assert.ok(!keys.includes('pre-existing.security.2.11'), keys.join());
  });
});

describe('the answers of a brewer no findings route brought back', () => {
  /** The dispositions each step's round holds once a rewound brewer answered `fixed` at the place. */
  const held = (security: TastingFinding) => {
    const batch = batchOf([
      ...routed,
      ...raised('correctness', [plain]),
      ...raised('security', [security]),
      ...answered([fixed(plain)]),
    ]);
    return ['correctness', 'security'].map(
      (stepId) => lensRounds(batch, stepId)[0]?.dispositions.length,
    );
  };

  it('count one that names no step for the latest reviewer at its place alone', () => {
    assert.deepStrictEqual(held(leak), [0, 1]);
  });

  it('count it for an earlier reviewer when the later one raised nothing at its place', () => {
    assert.deepStrictEqual(held(elsewhere), [1, 0]);
  });

  it('add nothing at a finding its round already answered: regression test', () => {
    const batch = batchOf([
      ...routed,
      ...raised('correctness', [plain]),
      ...answered([fixed(plain)], 'correctness'),
      ...answered([leftAsPreExisting(plain)], undefined, 2),
    ]);
    assert.deepStrictEqual(
      lensRounds(batch, 'correctness').map(({ dispositions }) => dispositions),
      [[fixed(plain)]],
    );
  });

  it('count for the reviewer that raised before them, not one that ran after: regression test', () => {
    const batch = batchOf([
      ...routed,
      ...raised('correctness', [plain]),
      ...answered([fixed(plain)]),
      ...raised('security', [leak]),
    ]);
    assert.deepStrictEqual(
      ['correctness', 'security'].map(
        (stepId) => lensRounds(batch, stepId)[0]?.dispositions.length,
      ),
      [1, 0],
    );
  });

  it('reach a later rewind’s input once, so a second finding at the place stays open', () => {
    const second = { ...plain, why: 'the poll is never stopped' };
    const batch = batchOf([
      ...routed,
      ...raised('correctness', [plain, second]),
      ...answered([fixed(plain)]),
    ]);
    const rounds = roundsBeforeRewind(batch, ['correctness'])?.rounds;
    assert.deepStrictEqual(
      rounds?.map(({ dispositions }) => dispositions),
      [[fixed(plain)]],
    );
  });
});
