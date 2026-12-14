// What a survivor claim's answers become once the engine has found them (#1810): the round's
// `step.finished` holds them and the fold keeps them, `foedrum replay` prints them, and a `fixed`
// that names a test answers a finding with no commit only where the round's answers allow `fixed`.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatReplay } from '../../src/cli/replay.ts';
import {
  type AttemptFacts,
  type AttemptLimits,
  settleAttempt,
} from '../../src/engine/brewer-runner.ts';
import { fold } from '../../src/engine/fold.ts';
import { Event, type SurvivorAnswer } from '../../src/schemas/events.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';
import { accepted, at, withGauger } from '../helpers/gauger-answer-stop.ts';

const killed: SurvivorAnswer = {
  file: 'src/add.mjs',
  line: 1,
  test: 'test/unit/add.test.ts',
  verdict: { kind: 'killed', by: 'adds two numbers' },
};
const open: SurvivorAnswer = {
  file: 'src/add.mjs',
  line: 2,
  test: 'test/unit/clamp.test.ts',
  verdict: { kind: 'open', why: '"test/unit/clamp.test.ts" did not kill the mutant: it survived' },
};

/** The events of a batch whose Gauger started, then ended with `survivorAnswers`, if any. */
const answered = (survivorAnswers?: SurvivorAnswer[]): Event[] => {
  const ref = { batchId: 'b1', stepId: 'gauge', attempt: 1 };
  const before = [
    eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 12 }, routeBy: at }),
    recipeChosenBy.label({ batchId: 'b1', recipe: 'stout', reason: 'l' }),
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
    eventBuilders['step.started']({ ...ref, at }),
  ];
  const finish = {
    kind: 'finish',
    ...ref,
    ending: { kind: 'failed', retryable: true, reason: 'a claim stays open' },
    ...(survivorAnswers === undefined ? {} : { survivorAnswers }),
  } as const;
  return [...before, ...accepted(before, finish, withGauger())];
};

const finishedOf = (events: Event[]) => {
  const found = events.findLast((event) => event.type === 'step.finished');
  assert.ok(found?.type === 'step.finished');
  return found;
};

describe('the answers of a survivor claim on the round’s step.finished', () => {
  it('records them on the event the finish command decides, in order', () => {
    assert.deepStrictEqual(finishedOf(answered([killed, open])).survivorAnswers, [killed, open]);
  });

  it('keeps them on the folded attempt', () => {
    const batch = fold(answered([killed, open])).batches.get('b1');
    const attempt = batch?.steps.get('gauge')?.attempts.get(1);
    assert.ok(attempt?.phase === 'finished');
    assert.deepStrictEqual(attempt.survivorAnswers, [killed, open]);
  });

  it('an attempt that made none records none', () => {
    const events = answered();
    assert.equal('survivorAnswers' in finishedOf(events), false);
    const attempt = fold(events).batches.get('b1')?.steps.get('gauge')?.attempts.get(1);
    assert.ok(attempt?.phase === 'finished');
    assert.equal('survivorAnswers' in attempt, false);
  });

  it('are refused by the event schema when the verdict names neither a kill nor why', () => {
    const event = finishedOf(answered([killed]));
    const bad = { ...event, survivorAnswers: [{ ...killed, verdict: { kind: 'open' } }] };
    const read = Event.safeParse(bad);
    assert.equal(read.success, false);
    assert.equal(Event.safeParse(event).success, true);
  });

  it('are refused by the event schema when a text is longer than a mutant’s', () => {
    const event = finishedOf(answered([killed]));
    const read = Event.safeParse({
      ...event,
      survivorAnswers: [{ ...killed, file: 'f'.repeat(501) }],
    });
    assert.equal(read.success, false);
    assert.deepStrictEqual(read.error?.issues[0]?.path.slice(-2), [0, 'file']);
  });
});

describe('foedrum replay, the answers of a survivor claim', () => {
  const replay = (events: Event[]): string => {
    const batch = fold(events).batches.get('b1');
    assert.ok(batch);
    return formatReplay(
      batch,
      events.map((event, i) => ({ id: i + 1, event })),
    );
  };

  it('lists each with its place, its test file and the round, killed or open', () => {
    const text = replay(answered([killed, open]));
    assert.match(
      text,
      /^ {4}src\/add\.mjs:1 by "test\/unit\/add\.test\.ts": answered, killed by adds two numbers \(gauge#1\)$/m,
    );
    assert.match(
      text,
      /^ {4}src\/add\.mjs:2 by "test\/unit\/clamp\.test\.ts": open, "test\/unit\/clamp\.test\.ts" did not kill the mutant: it survived \(gauge#1\)$/m,
    );
  });

  it('lists none for a batch whose attempts answered none', () => {
    assert.doesNotMatch(replay(answered()), /survivor answers/);
  });
});

describe('settleAttempt, a fixed disposition that names a test file', () => {
  const place = { file: 'src/add.mjs', line: 1 };
  const frontmatter = {
    status: 'done',
    summary: 'Answered',
    dispositions: [{ ...place, disposition: 'fixed', test: 'test/unit/add.test.ts' }],
  };
  const facts: AttemptFacts = {
    exit: { kind: 'exited', code: 0 },
    outDoc: outDoc(frontmatter),
    commits: { kind: 'counted', count: 0 },
    denials: 0,
    deniedTools: [],
    turns: 3,
  };
  const limits = (answers?: AttemptLimits['answers']): AttemptLimits => ({
    outDoc: { file: 'out.md', schema: OutDocFrontmatter },
    commitsSince: 'c0ffee0',
    findingsRoute: { from: 'brett', findings: [place] },
    ...(answers === undefined ? {} : { answers }),
  });

  it('answers a finding with no commit when the round’s answers include fixed', () => {
    assert.equal(settleAttempt(facts, limits(['fixed'])).kind, 'succeeded');
  });

  it('is no answer where the round’s answers leave fixed out, as a Taster’s round does', () => {
    const ending = settleAttempt(facts, limits(['dismissed', 'pre-existing']));
    assert.equal(ending.kind, 'blocked');
  });

  it('is no answer where the round names no answers at all', () => {
    assert.equal(settleAttempt(facts, limits()).kind, 'blocked');
  });
});
