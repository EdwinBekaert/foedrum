// What a proposer reads of a dismissed finding that names a rule: how many an exception's option
// quotes, and the layers named for a rule of another repository only. Folded events; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { learningQuestion } from '../../src/engine/learning-list.ts';
import { learningsInput } from '../../src/engine/learnings.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { exceptionProposal } from '../helpers/exception-proposal.ts';
import { cite } from '../helpers/learning-store.ts';

const at = '2026-10-15T12:00:00.000Z';
const ref = { batchId: '1-1', stepId: 'gauge' };

type Answer = { disposition: string; why: string };

/** A batch whose `gauge` attempt succeeded and answered findings with `dispositions`. */
const answered = (dispositions: Answer[]) =>
  fold([
    eventBuilders['batch.ordered']({ batchId: '1-1', order: { issue: 1 }, routeBy: at }),
    recipeChosenBy.label({ batchId: '1-1', recipe: 'stout', reason: 'label' }),
    eventBuilders['step.scheduled']({ ...ref, attempt: 1, deadlineAt: at }),
    eventBuilders['step.started']({ ...ref, attempt: 1, at }),
    eventBuilders['step.finished']({
      ...ref,
      attempt: 1,
      at,
      outcome: {
        kind: 'succeeded',
        output: { status: 'done', summary: 'Done', assumptions: [], dispositions },
      },
    }),
  ]);

const optionOf = (dispositions: Answer[]): string => {
  const exception = exceptionProposal({ sources: [cite('1-1')] });
  return learningQuestion([exception], [], answered(dispositions)).options[0] ?? '';
};

const dismissed = (why: string) => ({ disposition: 'dismissed', why });
const naming = (count: number) =>
  Array.from({ length: count }, (_, i) => dismissed(`poll-rule, case ${i + 1}`));

describe("an exception's option: the dismissals it quotes", () => {
  it('quotes three and counts the rest', () => {
    const option = optionOf(naming(5));
    assert.ok(option.includes('case 3'), option);
    assert.ok(!option.includes('case 4'), option);
    assert.ok(option.includes('and 2 more dismissed'), option);
  });

  it('counts a single dismissal past the three it quotes', () => {
    const option = optionOf(naming(4));
    assert.ok(option.includes('and 1 more dismissed'), option);
  });

  it('counts no rest for three', () => {
    assert.doesNotMatch(optionOf(naming(3)), /more dismissed/);
  });

  it('quotes nothing of a cited attempt that did not succeed', () => {
    const failed = fold([
      eventBuilders['batch.ordered']({ batchId: '1-1', order: { issue: 1 }, routeBy: at }),
      recipeChosenBy.label({ batchId: '1-1', recipe: 'stout', reason: 'label' }),
      eventBuilders['step.scheduled']({ ...ref, attempt: 1, deadlineAt: at }),
      eventBuilders['step.started']({ ...ref, attempt: 1, at }),
      eventBuilders['step.finished']({
        ...ref,
        attempt: 1,
        at,
        outcome: { kind: 'failed', retryable: false, reason: 'poll-rule broke it' },
      }),
    ]);
    const exception = exceptionProposal({ sources: [cite('1-1')] });
    const [option = ''] = learningQuestion([exception], [], failed).options;
    assert.doesNotMatch(option, /dismissed a finding/);
  });

  it('quotes no finding that was fixed, though its why names the rule', () => {
    const option = optionOf([{ disposition: 'fixed', why: 'poll-rule is kept now' }]);
    assert.doesNotMatch(option, /dismissed a finding/);
  });
});

describe('a learnings input: the layer of a dismissed rule', () => {
  it('names every layer that holds it, when neither the repository nor the Brewery does', () => {
    const rules = ['octo/one', 'octo/two'].map((layer) => ({
      layer,
      rule: { id: 'poll-rule' },
      body: 'Poll with a clock.',
    })) as unknown as Parameters<typeof learningsInput>[1];
    const { text } = learningsInput(answered([dismissed('poll-rule does not apply')]), rules);
    assert.ok(text.includes('dismissed a finding on rule poll-rule of octo/one or octo/two'), text);
  });
});
