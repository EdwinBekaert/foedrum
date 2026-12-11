// The stop of a step that chooses a verdict (ADR 1730) reads in plain words wherever a person meets
// it: `foedrum stuck`, the status comment, serve's line and `foedrum --help` say the verdict, each
// line of its evidence, and the two lines to type, brew with its note and close without one. Pure:
// no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runCli } from '../../src/cli/run.ts';
import { lastingLines } from '../../src/cli/serve-lines.ts';
import { formatStuck } from '../../src/cli/stuck.ts';
import { emptyState } from '../../src/engine/fold.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import { answerFormsOf, decidesWhat, stuckLines } from '../../src/engine/stuck-text.ts';
import type { StuckReason } from '../../src/schemas/events.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { fakeRecipes } from '../helpers/fake-recipes.ts';
import { blockOf, ONE_LINE_END, stateOf, stuckBatch } from '../helpers/stuck-reasons.ts';

const evidence = [
  'order 212 built the fix and its pull request merged',
  'decide.ts line 1919 refuses the input the report sends',
];
const brew = 'foedrum answer 41 brew [--note "<text>"]';
const close = 'foedrum answer 41 close';
const reason: StuckReason = {
  kind: 'needs_input',
  stepId: 'check',
  questions: [
    {
      q: 'Close the report as not a bug, or brew it anyway?',
      options: ['close', 'brew'],
      recommended: 'close',
      whyBlocking: 'closing comments on the report in public',
      verdict: 'not_a_bug',
      evidence,
    },
  ],
  choosesVerdict: true,
};
const batch = stuckBatch(reason, ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel']);
const ordinary: StuckReason = {
  kind: 'needs_input',
  stepId: 'plan',
  questions: [
    { q: 'Which database?', options: ['sqlite', 'redis'], recommended: 'sqlite', whyBlocking: 'x' },
  ],
};

describe('the lines to type at a verdict (ADR 1730)', () => {
  it('are brew with its note and close with none', () => {
    assert.deepEqual(answerFormsOf(reason), ['brew [--note "<text>"]', 'close']);
    assert.deepEqual(
      stuckLines(reason, ['answer'], '41').map(({ command }) => command),
      [brew, close],
    );
  });

  it('say what each does', () => {
    const [toBrew, toClose] = stuckLines(reason, ['answer'], '41');
    assert.match(toBrew?.does ?? '', /brew/);
    assert.match(toClose?.does ?? '', /close/);
    assert.match(toClose?.does ?? '', /report/);
  });

  it('leave the questions of a stop that is no verdict as they are: regression test', () => {
    assert.deepEqual(answerFormsOf(ordinary), ['"<answer 1>" [--note "<text>"]']);
  });

  it('say what the person decides: whether to close the report or brew it anyway', () => {
    assert.match(decidesWhat(reason), /close/);
    assert.match(decidesWhat(reason), /brew/);
  });
});

describe('foedrum stuck at a verdict (ADR 1730)', () => {
  const block = () => blockOf(formatStuck(stateOf(batch)), batch.id).join('\n');

  it('says the verdict, each line of the evidence and the two lines to type', () => {
    const text = block();
    for (const line of ['not_a_bug', ...evidence, brew, close]) {
      assert.ok(text.includes(line), `${line} is not in:\n${text}`);
    }
  });

  it('does not ask for an answer to each question, which a verdict has not', () => {
    const text = block();
    assert.ok(text.includes('foedrum answer 41 close'), text);
    assert.equal(text.includes('<answer 1>'), false, text);
  });
});

describe('the status comment at a verdict (ADR 1730)', () => {
  const comment = () => renderStatus(batch);

  it('says the verdict, each line of the evidence and the two lines to type', () => {
    const text = comment();
    for (const line of ['not_a_bug', ...evidence, 'foedrum answer 41 brew', close]) {
      assert.ok(text.includes(line), `${line} is not in:\n${text}`);
    }
  });

  it('does not ask for an answer to each question, which a verdict has not', () => {
    const text = comment();
    assert.ok(text.includes('foedrum answer 41 close'), text);
    assert.equal(text.includes('<answer 1>'), false, text);
  });
});

describe("serve's line at a verdict (ADR 1730)", () => {
  it('says the batch is stuck with the verdict, and where the rest is', () => {
    const [line, ...others] = lastingLines(emptyState, stateOf(batch));
    assert.match(line ?? '', /is stuck: .*not_a_bug/);
    assert.ok(line?.endsWith(ONE_LINE_END), line);
    assert.deepEqual(others, []);
  });
});

describe('foedrum --help at a verdict (ADR 1730)', () => {
  it('shows the two lines of a verdict beside those of the other stops', async () => {
    const store = openSqliteEventStore(':memory:');
    try {
      const { stdout } = await runCli(['--help'], storeCliContext(store, fakeRecipes({})));
      for (const line of [
        'verdict     foedrum answer <issue> brew [--note "<text>"]',
        '            foedrum answer <issue> close',
      ]) {
        assert.ok(stdout.includes(line), `${line} is not in:\n${stdout}`);
      }
    } finally {
      store.close();
    }
  });
});
