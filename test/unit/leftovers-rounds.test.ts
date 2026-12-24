// What a batch leaves when more than one attempt has a say in one finding: the Gauger and the
// Cellarman of one round, a finding a later round raised again, and a list of mutants longer than an
// issue takes. Pure: the events are decided or folded.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Ending } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { followOnsOf } from '../../src/engine/follow-on-issues.ts';
import { type Remark, type RepoLeft, sectionFor } from '../../src/engine/leftovers.ts';
import { issueWriter, preExistingOf } from '../../src/engine/pre-existing-issues.ts';
import { pullRequestText, stepReports } from '../../src/engine/pull-request.ts';
import {
  dispositionKey,
  securityDispositions,
  stepLensesOf,
} from '../../src/engine/security-findings.ts';
import type { Event } from '../../src/schemas/events.ts';
import {
  foundFindingsAttempt,
  roundRef,
  scheduledAttempt,
  startedAttempt,
  succeededAttempt,
  succeededWithOutput,
} from '../helpers/commit-round-events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { findingsStopEvents } from '../helpers/findings-stop.ts';
import { done, fixed, leftAsPreExisting } from '../helpers/follow-on-endings.ts';
import {
  accepted,
  onCode,
  onTest,
  scheduledBy,
  withGauger,
} from '../helpers/gauger-answer-stop.ts';
import { mutantRecord } from '../helpers/readings.ts';
import { stored } from '../helpers/stored-finding.ts';

const tip = 'c'.repeat(40);
/** A batch ordered and routed, with nothing run yet. */
const routed = findingsStopEvents().slice(0, 2);
const batchOf = (events: readonly Event[]) => {
  const batch = fold(events).batches.get('b1');
  assert.ok(batch !== undefined);
  return batch;
};

/**
 * A round of `taste` whose finding in a test, of `lens` and there before the change, the Gauger
 * leaves as pre-existing, and whose finding in code the Cellarman then fixes.
 */
const overBothBrewers = (lens: string) => {
  const context = withGauger({}, 5);
  const inTest = { ...onTest, lens, introduced: false };
  const events: Event[] = [
    ...routed,
    scheduledAttempt('implement', 1),
    startedAttempt('implement', 1, tip),
    succeededAttempt('implement', 1, tip),
    scheduledAttempt('taste', 1),
    startedAttempt('taste', 1, tip),
  ];
  const finish = (stepId: string, ending: Ending): void => {
    const attempt = scheduledBy(events).findLast((each) => each.stepId === stepId)?.attempt ?? 0;
    events.push(
      ...accepted(events, { kind: 'finish', ...roundRef(stepId, attempt), ending }, context),
    );
  };
  const start = (stepId: string): void => {
    const attempt = scheduledBy(events).findLast((each) => each.stepId === stepId)?.attempt ?? 0;
    events.push(startedAttempt(stepId, attempt, tip));
  };
  finish('taste', {
    kind: 'blocked',
    blockerKind: 'findings',
    summary: 'The Taster asks for changes',
    findings: [inTest, { ...onCode }],
    ofGauger: [0],
  });
  start('gauge');
  finish('gauge', done([leftAsPreExisting(inTest)]));
  start('implement');
  finish('implement', done([fixed({ ...onCode })]));
  const batch = batchOf(events);
  const lensesOf = stepLensesOf(batch, context.recipes);
  return {
    body: pullRequestText({ title: 'Add a flag', reports: stepReports(batch, lensesOf) }).body,
    security: preExistingOf(batch, lensesOf).map((found) => found.security),
  };
};

describe('the leftovers of findings two attempts had a say in', () => {
  it('keeps a security finding the Gauger left out of the body after the Cellarman answered', () => {
    const { body, security } = overBothBrewers('diff/security');
    assert.doesNotMatch(body, /poll\.test\.ts/);
    assert.deepStrictEqual(security, [true]);
  });

  it('lists another finding the Gauger left after the Cellarman answered', () => {
    const { body, security } = overBothBrewers('diff/correctness');
    assert.match(body, /^gauge: pre-existing at test\/unit\/poll\.test\.ts:12: /m);
    assert.deepStrictEqual(security, [false]);
  });

  it('files once a security finding a later round raised again', () => {
    const leak = { ...onCode, severity: 'minor', introduced: false } as const;
    const tasted = { status: 'done', summary: 'Tasted', assumptions: [] };
    const batch = batchOf([
      ...routed,
      scheduledAttempt('taste', 1),
      startedAttempt('taste', 1, tip),
      foundFindingsAttempt('taste', 1, [stored(leak)]),
      scheduledAttempt('implement', 1, { from: 'taste', why: 'findings' }),
      startedAttempt('implement', 1, tip),
      succeededWithOutput('implement', 1, tip, {
        ...tasted,
        dispositions: [{ ...leftAsPreExisting(leak) }],
      }),
      scheduledAttempt('taste', 2),
      startedAttempt('taste', 2, tip),
      succeededWithOutput('taste', 2, tip, { ...tasted, verdict: 'approve', findings: [leak] }),
    ]);
    const filed = preExistingOf(batch, () => ['diff/security']);
    assert.deepStrictEqual(
      filed.map(({ key }) => key.effect),
      ['pre-existing.taste.2.1'],
    );
  });

  it('files what a brewer no findings route brought back left as pre-existing', () => {
    const leak = { ...onCode, lens: 'diff/security' };
    const plain = { ...onCode, line: 7, lens: 'diff/correctness' };
    const batch = batchOf([
      ...routed,
      scheduledAttempt('taste', 1),
      startedAttempt('taste', 1, tip),
      foundFindingsAttempt('taste', 1, [stored(leak), stored(plain)]),
      // Scheduled with no route, as a rewind does.
      scheduledAttempt('implement', 1),
      startedAttempt('implement', 1, tip),
      succeededWithOutput('implement', 1, tip, {
        status: 'done',
        dispositions: [leak, plain].map((each) => ({ ...leftAsPreExisting(each) })),
      }),
    ]);
    assert.deepStrictEqual(
      preExistingOf(batch, () => []).map(({ key, security }) => [key.effect, security]),
      [
        ['pre-existing.taste.1.1', true],
        ['pre-existing.taste.1.2', false],
      ],
    );
  });

  it('holds back a review remark’s pre-existing answer at a security finding’s place alone', () => {
    const leak = { ...onCode, lens: 'diff/security' };
    const plain = { ...onCode, line: 7, lens: 'diff/correctness' };
    const both = [leak, plain];
    const answer = (dispositions: ReturnType<typeof fixed>[]) => ({
      status: 'done',
      dispositions: dispositions.map((each) => ({ ...each })),
    });
    const batch = batchOf([
      ...routed,
      scheduledAttempt('taste', 1),
      startedAttempt('taste', 1, tip),
      foundFindingsAttempt('taste', 1, both.map(stored)),
      scheduledAttempt('implement', 1, { from: 'taste', why: 'findings' }),
      startedAttempt('implement', 1, tip),
      succeededWithOutput('implement', 1, tip, answer(both.map(fixed))),
      // A review's remarks come back by the pull request's route, which answers no round.
      scheduledAttempt('implement', 2, {
        from: 'open',
        why: 'pull_request',
        pullRequest: 'https://github.com/acme/api/pull/31',
        head: tip,
      }),
      startedAttempt('implement', 2, tip),
      succeededWithOutput('implement', 2, tip, answer(both.map(leftAsPreExisting))),
    ]);
    const held = securityDispositions(batch, () => ['diff/correctness']);
    assert.deepStrictEqual([...held], [dispositionKey(leftAsPreExisting(leak))]);
  });

  it('holds back an answer that names no step at another step’s security finding', () => {
    const leak = { ...onCode, lens: 'diff/security' };
    const plain = { ...onCode, line: 7, lens: 'diff/correctness' };
    const batch = batchOf([
      ...routed,
      scheduledAttempt('correctness', 1),
      startedAttempt('correctness', 1, tip),
      foundFindingsAttempt('correctness', 1, [stored(plain)]),
      scheduledAttempt('security', 1),
      startedAttempt('security', 1, tip),
      foundFindingsAttempt('security', 1, [stored(leak)]),
      scheduledAttempt('implement', 1, { from: 'correctness', why: 'findings' }),
      startedAttempt('implement', 1, tip),
      succeededWithOutput('implement', 1, tip, {
        status: 'done',
        dispositions: [{ ...leftAsPreExisting(leak) }],
      }),
    ]);
    const held = securityDispositions(batch, () => ['diff/correctness']);
    assert.deepStrictEqual([...held], [dispositionKey(leftAsPreExisting(leak))]);
  });

  it('lists a finding a later round raised again as an unmet item only as that item', () => {
    const found = { ...onCode, lens: 'diff/correctness' };
    const tasted = { status: 'done', summary: 'Tasted', assumptions: [] };
    const batch = batchOf([
      ...routed,
      scheduledAttempt('taste', 1),
      startedAttempt('taste', 1, tip),
      foundFindingsAttempt('taste', 1, [stored(found)]),
      scheduledAttempt('implement', 1, { from: 'taste', why: 'findings' }),
      startedAttempt('implement', 1, tip),
      succeededWithOutput('implement', 1, tip, {
        ...tasted,
        dispositions: [{ ...leftAsPreExisting(found) }],
      }),
      scheduledAttempt('taste', 2),
      startedAttempt('taste', 2, tip),
      succeededWithOutput('taste', 2, tip, {
        ...tasted,
        verdict: 'approve',
        findings: [{ ...found, severity: 'minor', unmet: 'part' }],
      }),
    ]);
    assert.deepStrictEqual(
      preExistingOf(batch, () => []),
      [],
    );
    assert.equal(followOnsOf(batch).length, 1);
  });

  it('reads no lenses for a step without the recipes, so a finding that names none is one', () => {
    const batch = batchOf([...routed, scheduledAttempt('taste', 1)]);
    const recipes = fakeRecipes({ stout: fakeRecipe({ steps: ['taste'], pullRequests: [] }) });
    assert.deepStrictEqual(stepLensesOf(batch, recipes)('taste', 1), []);
    assert.strictEqual(stepLensesOf(batch, undefined)('taste', 1), undefined);
  });
});

/** The section of a batch that left `left`, its parts in `room` characters. */
const sectionWith = (left: Partial<RepoLeft>, room: number): string => {
  const all = { repo: 'acme/api', remarks: [], survivors: new Map(), ...left };
  const writer = issueWriter(fold(routed), 'b1');
  return sectionFor(batchOf(routed), all, [], writer, '', room) ?? 'no section';
};

describe('a part of a section that takes all the room left', () => {
  const remark = (words: string): Remark => ({
    list: 'wrong',
    repo: 'acme/api',
    stepId: 'review',
    kind: 'Finding',
    file: 'src/a.ts',
    line: 1,
    words,
    what: 'minor',
  });
  const itemOf = (words: string): string =>
    `- [ ] Finding at src/a.ts:1: ${words}\n  minor, found by \`review\``;
  const [first, second] = [itemOf('The first'), itemOf('The second one')];
  const remarks = [remark('The first'), remark('The second one')];
  const mutant = mutantRecord({ file: 'src/clamp.ts', line: 7, description: 'clamp at ten' });
  const mutants = 'Step `brett`:\n\n```text\nsrc/clamp.ts:7: clamp at ten\n```';
  const survivors = new Map([['brett', [mutant]]]);

  // Each part takes a character more than its text: the line break that ends it.
  for (const [what, left, text, room] of [
    ['an item', { remarks: remarks.slice(0, 1) }, first, first.length + 1],
    ['an item after another', { remarks }, second, first.length + second.length + 2],
    ['a list of mutants', { survivors }, mutants, mutants.length + 1],
  ] as const) {
    it(`lists ${what} that fits exactly: regression test`, () => {
      const section = sectionWith(left, room);
      assert.ok(section.includes(text), section);
      assert.doesNotMatch(section, /did not fit/);
    });

    it(`counts ${what} that is a character too long: regression test`, () => {
      const section = sectionWith(left, room - 1);
      assert.ok(!section.includes(text), section);
      assert.match(section, /^and 1 more, which did not fit in an issue\.$/m);
    });
  }
});

describe('a list of mutants longer than a section takes', () => {
  const survivors = [1, 2, 3].map((line) =>
    mutantRecord({ file: 'src/clamp.ts', line, description: 'x'.repeat(100) }),
  );
  const sectionIn = (room: number): string =>
    sectionWith({ survivors: new Map([['brett', survivors]]) }, room);

  it('lists the mutants that fit and counts the rest in the list', () => {
    const section = sectionIn(200);
    assert.match(section, /^src\/clamp\.ts:1: x+$/m);
    assert.doesNotMatch(section, /src\/clamp\.ts:2: |did not fit/);
    assert.match(section, /^and 2 more$/m);
  });

  it('counts them all at the end when not one line fits', () => {
    const section = sectionIn(80);
    assert.doesNotMatch(section, /clamp\.ts/);
    assert.match(section, /^and 3 more, which did not fit in an issue\.$/m);
  });
});
