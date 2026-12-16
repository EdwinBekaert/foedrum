// The openPullRequest action and a mixed change (ADR 1896): a change of text a model reads and code
// stops before its pull request with two questions; `no` goes on as it always did; `evaluate` hands
// the text to the Brewery, and the pull request opens at once, or once the evaluation issue is
// closed when the order waits. A fake push, host and evaluation host; the driver's loop is played
// by `settle`, which finds or applies each key the action calls for until none is left.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Ending } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EvaluationHost, EvaluationRequest } from '../../src/engine/evaluate-text.ts';
import { pullRequestActions } from '../../src/engine/pull-request-actions.ts';
import type { Event } from '../../src/schemas/events.ts';
import { brewingToOpen, OPENING_ACTION } from '../helpers/brewing-to-open.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { ACCEPTANCE, CORRECTNESS } from '../helpers/text-comparison.ts';

const CODE = 'src/engine/route.ts';
const url = 'https://github.com/acme/api/pull/9';

/** The action over a batch that changed `touched`, with a code host and evaluation host that record. */
const setup = (touched: readonly string[], evaluated = true) => {
  const opened: string[] = [];
  const evaluations: EvaluationRequest[] = [];
  const state = { evaluationOpen: true };
  const order: string[] = [];
  const evaluation: EvaluationHost = {
    run: async (request) => {
      evaluations.push(request);
      order.push('evaluate');
      return { issue: 31 };
    },
    open: async () => state.evaluationOpen,
  };
  const actions = pullRequestActions({
    brewery: 'acme/brewery',
    repositories: [
      {
        repo: 'acme/api',
        base: 'main',
        push: fakeBranchPush({ touchedFiles: async () => [...touched] }),
      },
    ],
    host: {
      find: async () => [],
      open: async (_repo, request) => {
        opened.push(request.head);
        order.push('open');
        return url;
      },
      body: async () => '',
      update: async () => {},
    },
    orderTitle: async () => 'Improve the lenses and the router',
    visibility: () => 'public',
    ...(evaluated ? { evaluation } : {}),
  });
  /**
   * Plays the driver's loop over the events so far: finds or applies each due key and records it,
   * until nothing is due. An apply that throws is a key for a later pass, as the driver treats it.
   */
  const settle = async (events: Event[]): Promise<{ events: Event[]; ending: Ending }> => {
    const all = [...events];
    for (let pass = 0; pass < 10; pass++) {
      const state = brewingToOpen(...all);
      // A key the ledger holds is done: the driver applies only those it does not.
      const due = actions
        .due(state, OPENING_ACTION)
        .filter((key) => !state.effects.has(effectKey.encode(key)));
      if (due.length === 0) break;
      let progress = false;
      for (const key of due) {
        const encoded = effectKey.encode(key);
        try {
          const found = await actions.target.find(encoded);
          const result = found === undefined ? await actions.target.apply(encoded) : found.result;
          all.push(eventBuilders['effect.applied']({ key: encoded, result }));
          progress = true;
        } catch {
          // Tried again on the next pass of the driver.
        }
      }
      if (!progress) break;
    }
    return { events: all, ending: actions.ending(brewingToOpen(...all), OPENING_ACTION) };
  };
  return { settle, opened, evaluations, state, order };
};

/** The person's answers to the stop's questions, as the engine records them on the step. */
const answered = (ending: Ending, evaluate: 'evaluate' | 'no', wait: 'yes' | 'no'): Event =>
  eventBuilders['input.received']({
    batchId: '12-1',
    stepId: 'open-pull-request',
    answers:
      ending.kind === 'needs_input'
        ? [
            { q: ending.questions[0]?.q ?? '', answer: evaluate },
            { q: ending.questions[1]?.q ?? '', answer: wait },
          ]
        : assert.fail(`the batch did not stop: ${JSON.stringify(ending)}`),
  });

/** What an ending that holds or fails the batch says. */
const said = (ending: Ending): string => {
  if (ending.kind === 'blocked') return ending.summary;
  return ending.kind === 'failed' ? ending.reason : '';
};

describe('the openPullRequest action: a change of text and code', () => {
  it('stops before its pull request with two questions that name the text files, not the code', async () => {
    const { settle, opened, evaluations } = setup([CORRECTNESS, ACCEPTANCE, CODE]);
    const { ending } = await settle([]);
    assert.ok(ending.kind === 'needs_input', JSON.stringify(ending));
    assert.equal(ending.questions.length, 2);
    const [first] = ending.questions;
    assert.match(first?.q ?? '', /evaluate/i);
    assert.ok(first?.q.includes(CORRECTNESS) && first.q.includes(ACCEPTANCE));
    assert.ok(!first?.q.includes(CODE));
    assert.deepEqual(opened, []);
    assert.deepEqual(evaluations, []);
  });

  it('goes on as today on no: the pull request opens, with the text in it, and nothing is evaluated', async () => {
    const { settle, opened, evaluations } = setup([CORRECTNESS, CODE]);
    const stopped = await settle([]);
    const { ending } = await settle([...stopped.events, answered(stopped.ending, 'no', 'no')]);
    assert.deepEqual(ending, { kind: 'succeeded', output: { pullRequest: url } });
    assert.equal(opened.length, 1);
    assert.deepEqual(evaluations, []);
  });

  it('on evaluate without wait hands the text files to the Brewery, then opens the pull request at once', async () => {
    const { settle, opened, evaluations, order } = setup([CORRECTNESS, ACCEPTANCE, CODE]);
    const stopped = await settle([]);
    const { ending } = await settle([
      ...stopped.events,
      answered(stopped.ending, 'evaluate', 'no'),
    ]);
    assert.deepEqual(evaluations, [
      { batchId: '12-1', textFiles: [CORRECTNESS, ACCEPTANCE], wait: false },
    ]);
    assert.deepEqual(ending, { kind: 'succeeded', output: { pullRequest: url } });
    assert.equal(opened.length, 1);
    // The text is off the branch before the pull request is opened.
    assert.deepEqual(order, ['evaluate', 'open']);
  });

  it('on evaluate with wait hands the files over, and opens no pull request while the issue is open', async () => {
    const { settle, opened, evaluations, state } = setup([CORRECTNESS, CODE]);
    const stopped = await settle([]);
    const held = await settle([...stopped.events, answered(stopped.ending, 'evaluate', 'yes')]);
    assert.deepEqual(evaluations, [{ batchId: '12-1', textFiles: [CORRECTNESS], wait: true }]);
    // The batch is held, not failed for good, and the line says which issue it waits for.
    assert.ok(
      held.ending.kind === 'blocked' || (held.ending.kind === 'failed' && held.ending.retryable),
      JSON.stringify(held.ending),
    );
    assert.match(said(held.ending), /#31\b/);
    assert.deepEqual(opened, []);
    // Once the evaluation issue is closed, the batch goes on, and the text is not handed over twice.
    state.evaluationOpen = false;
    const after = await settle(held.events);
    assert.deepEqual(after.ending, { kind: 'succeeded', output: { pullRequest: url } });
    assert.equal(opened.length, 1);
    assert.equal(evaluations.length, 1);
  });

  it('stops again, asking the same questions, when the files changed after the answer', async () => {
    const first = setup([CORRECTNESS, CODE]);
    const stopped = await first.settle([]);
    const answer = answered(stopped.ending, 'evaluate', 'no');
    // The same batch rewound and brewed again changed another text file too: the answer is no longer to this change.
    const again = setup([CORRECTNESS, ACCEPTANCE, CODE]);
    const { ending } = await again.settle([answer]);
    assert.ok(ending.kind === 'needs_input', JSON.stringify(ending));
    assert.deepEqual(again.evaluations, []);
    assert.deepEqual(again.opened, []);
  });

  for (const [name, touched] of [
    ['text alone', [CORRECTNESS, ACCEPTANCE]],
    ['code alone', [CODE]],
    ['no file', []],
  ] as const) {
    it(`opens the pull request of a change of ${name} and asks nothing`, async () => {
      const { settle, opened, evaluations } = setup(touched);
      const { ending } = await settle([]);
      assert.deepEqual(ending, { kind: 'succeeded', output: { pullRequest: url } });
      assert.equal(opened.length, 1);
      assert.deepEqual(evaluations, []);
    });
  }

  it('opens the pull request of a mixed change when the Brewery wired no evaluation', async () => {
    const { settle, opened } = setup([CORRECTNESS, CODE], false);
    const { ending } = await settle([]);
    assert.deepEqual(ending, { kind: 'succeeded', output: { pullRequest: url } });
    assert.equal(opened.length, 1);
  });
});
