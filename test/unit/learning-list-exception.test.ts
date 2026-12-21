// A do-not-apply-when proposal in a learning list (#2061): the cropper proposes the exception of one
// rule the base holds, as a proposal of kind `exception` with the sentence (`text`), the case it came
// from (`case`), the layer (`repo`), the rule (`rule`) and the attempts that taught it (`sources`).
// The list keeps it for a rule of its layer that has no exception yet and that enough batches cite,
// and refuses every other. Fake clones and recorded events, no process.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatRule } from '../../src/brewers/house-yeast.ts';
import type { Event } from '../../src/schemas/events.ts';
import { cropperPlans, cropRef, cropStarted, holding } from '../helpers/cropper-clones.ts';
import { exceptionProposal } from '../helpers/exception-proposal.ts';
import { finishedAttempt } from '../helpers/finished-attempt.ts';
import { ordered } from '../helpers/lens-events.ts';
import { ruleText } from '../helpers/rule-file.ts';
import { WHY } from '../helpers/rule-why.ts';

const cite = (batch: string) => ({ batch, step: 'taste', attempt: 1 });

/** The store: the crop step's batch, and batches `1-1` and `2-1` that each ran a taste attempt. */
const events = (): Event[] => [
  ...cropStarted(),
  ...['1-1', '2-1'].flatMap((batch, at) => [
    ...ordered(batch, at + 1, 'nip'),
    ...finishedAttempt(batch, 'taste', 1),
  ]),
];

/** A rule file of the Brewery that already says when it does not apply. */
const withException = (id: string): string =>
  formatRule(
    {
      id,
      scope: {},
      kind: 'semantic',
      source: 'a review',
      ...WHY,
      doNotApplyWhen: { when: 'a fake stands in for the clock', case: 'batch 3-1' },
      created: '2026-01-01',
      status: 'active',
    },
    `${id} body`,
  );

/** An exception as a cropper writes it, for the rule `poll-rule` of the Brewery. */
const exception = (more: Parameters<typeof exceptionProposal>[0] = {}) =>
  exceptionProposal({
    id: 'poll-rule-not-for-a-fake',
    text: 'the poll is driven by a fake clock, not a real wait',
    case: 'batches 1-1 and 2-1 dismissed the rule where a fake clock drove the poll',
    sources: [cite('1-1'), cite('2-1')],
    ...more,
  });

/** The out doc of the crop attempt with `proposals`, read after its plan, with the rules `setup` holds. */
const readOf = async (
  proposals: Record<string, unknown>[],
  setup: Parameters<typeof cropperPlans>[0],
) => {
  const plans = cropperPlans({ events: events(), ...setup });
  const limits = plans.limits(cropRef);
  await plans.plan({ ref: cropRef, limits });
  return limits.outDoc.schema.safeParse({
    status: 'needs_input',
    summary: 'One proposal',
    proposals,
  });
};

const poll = (text = ruleText('poll-rule', 'A poll names its deadline.')) => ({
  files: [{ path: 'house-yeast/poll-rule.md', text }],
});

/** The doc `read` parsed to, which must be a question or a list left out whole. */
const parsed = (read: Awaited<ReturnType<typeof readOf>>) => {
  assert.ok(read.success, JSON.stringify(read.error?.issues));
  return read.data;
};

describe('the learning list: a do-not-apply-when proposal for a rule that has none (#2061)', () => {
  it('offers the proposal, stored with its sentence, its case, its layer, its rule and its sources', async () => {
    const doc = parsed(await readOf([exception()], poll()));
    assert.ok(doc.status === 'needs_input', JSON.stringify(doc));
    const [question] = doc.questions;
    assert.deepEqual(question?.lessons, [exception()]);
    const option = question?.options[0] ?? '';
    assert.ok(option.startsWith('1. exception: '), option);
    assert.ok(option.includes('the poll is driven by a fake clock'), option);
    assert.ok(option.includes('poll-rule'), option);
  });

  it("offers the proposal for a repository's rule whose id the Brewery's rule of that id has an exception for", async () => {
    const doc = parsed(
      await readOf([exception({ repo: 'acme/api' })], {
        ...poll(withException('poll-rule')),
        clones: {
          'acme/api': holding({
            'poll-rule': ruleText('poll-rule', 'An endpoint names its timeout.'),
          }),
          'acme/web': holding({}),
        },
      }),
    );
    assert.equal(doc.status, 'needs_input');
  });
});

describe('the learning list: a do-not-apply-when proposal it refuses (#2061)', () => {
  it('the learning list refuses a do-not-apply-when proposal for a rule that already has one', async () => {
    const doc = parsed(await readOf([exception()], poll(withException('poll-rule'))));
    assert.equal(doc.status, 'done', JSON.stringify(doc));
    assert.ok(doc.summary.includes('poll-rule-not-for-a-fake'), doc.summary);
  });

  it('refuses one for a rule the layer it names does not list, though another layer does', async () => {
    const doc = parsed(
      await readOf([exception({ repo: 'acme/api' })], {
        ...poll(),
        clones: { 'acme/api': holding({}), 'acme/web': holding({}) },
      }),
    );
    assert.equal(doc.status, 'done', JSON.stringify(doc));
    assert.ok(doc.summary.includes('poll-rule-not-for-a-fake'), doc.summary);
  });

  it('refuses one for a repository whose rules the input left out', async () => {
    const doc = parsed(
      await readOf([exception({ repo: 'acme/web' })], {
        clones: { 'acme/api': holding({}), 'acme/web': 'unreadable' },
      }),
    );
    assert.equal(doc.status, 'done', JSON.stringify(doc));
  });

  it('refuses one that a single batch cites, since one dismissal is no exception yet', async () => {
    const doc = parsed(await readOf([exception({ sources: [cite('1-1')] })], poll()));
    assert.equal(doc.status, 'done', JSON.stringify(doc));
    assert.ok(doc.summary.includes('poll-rule-not-for-a-fake'), doc.summary);
  });
});
