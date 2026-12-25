// The words for who decided where the text holds more than the name: brewer inputs on words given
// through `foedrum once`, serve's and status's lines with something to say beside it, and skips of
// the Barkeeper and of a person on one batch. An in-memory event store: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  earlierFindingsInput,
  earlierRoundsOf,
  rewoundFindingsInput,
} from '../../src/brewers/attempt-rounds.ts';
import { routeOf } from '../../src/brewers/attempt-routes.ts';
import { runCli } from '../../src/cli/run.ts';
import { commandLines } from '../../src/cli/serve-lines.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import { learningsInput } from '../../src/engine/learnings.ts';
import { notRunLines } from '../../src/engine/merge-brief-post.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import { append, eventsOf, grantsOf, KINDS } from '../helpers/barkeeper.ts';
import { attemptEvents, stick } from '../helpers/barkeeper-stands.ts';
import {
  barkeeperAdds,
  batchIn,
  failedStop,
  findingsStop,
  questionsStop,
  recipeStop,
  stopRecipes,
  storeAt,
} from '../helpers/barkeeper-stops.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

const ref = (stepId: string, attempt: number) => ({ batchId: 'b1', stepId, attempt });
const comment = (store: EventStore, steps: readonly string[]): string =>
  renderStatus(batchIn(store), steps, { login: 'octocat' });

/** A person's `argv`, which must be accepted. */
const person = async (store: EventStore, argv: readonly string[]): Promise<void> => {
  const { exitCode, stderr } = await runCli(argv, storeCliContext(store, stopRecipes));
  assert.equal(exitCode, 0, stderr);
};

/** Serve's line that matches `what` of what the Barkeeper's `argv` added. */
const served = async (
  store: EventStore,
  argv: readonly string[],
  what: RegExp,
): Promise<string> => {
  const { added } = await barkeeperAdds(store, argv);
  const lines = commandLines(fold(eventsOf(store)), added);
  return (
    lines.find((line) => what.test(line)) ?? assert.fail(`no line ${what} in: ${lines.join('\n')}`)
  );
};

describe('words given through foedrum once, in the inputs of findings', () => {
  const ANSWER = ['once', 'answer', '100', 'fix', '1', 'ignore', '2'];

  it('heads the fix round with who marked the findings and on whose word', async () => {
    const store = storeAt(findingsStop());
    await barkeeperAdds(store, ANSWER);
    const route = routeOf(batchIn(store), ref('implement', 3), () => 'out.md');
    assert.match(
      route?.text ?? '',
      /of which the Barkeeper marked these to fix on the engineer's word:/,
    );
  });

  it("says who ignored a finding on whose word, and nothing on top of a person's ignore", async () => {
    const store = storeAt(findingsStop());
    await barkeeperAdds(store, ANSWER);
    const rounds = earlierRoundsOf(batchIn(store), ref('taste', 3));
    const { text } = earlierFindingsInput('taste', rounds);
    assert.match(text, /ignored by the Barkeeper on the engineer's word$/m);
    assert.doesNotMatch(text, /settled as one a person ignored/);
  });

  it("says that what the Barkeeper ignored on its own is settled as a person's ignore", async () => {
    const store = storeAt(findingsStop(), grantsOf(KINDS));
    await barkeeperAdds(store, ANSWER.slice(1));
    const rounds = earlierRoundsOf(batchIn(store), ref('taste', 3));
    const { text } = earlierFindingsInput('taste', rounds);
    assert.match(text, /ignored by the Barkeeper, settled as one a person ignored$/m);
  });

  it('heads the findings of a rewound round with whose word the rewind was', () => {
    const { text } = rewoundFindingsInput('implement', 'taste', [], 'once');
    assert.ok(
      text.startsWith(
        "The Barkeeper rewound the batch to step implement on the engineer's word, after step taste",
      ),
      text,
    );
  });
});

describe('the learnings input on a recipe chosen through foedrum once', () => {
  const sign = (store: EventStore): string =>
    learningsInput(fold(eventsOf(store)), [])
      .text.split('\n')
      .find((line) => line.startsWith('b1 sign: ')) ?? assert.fail('no sign of b1');

  it("says the Barkeeper chose the answer's recipe on the engineer's word", async () => {
    const store = storeAt(recipeStop());
    await barkeeperAdds(store, ['once', 'answer', '100', 'stout']);
    assert.match(
      sign(store),
      /; the Barkeeper chose stout on the engineer's word, not the suggested nip$/,
    );
  });

  it("says the Barkeeper changed the recipe on the engineer's word", async () => {
    const store = storeAt(failedStop());
    await barkeeperAdds(store, ['once', 'recipe', '100', 'nip', 'a smaller recipe']);
    assert.match(
      sign(store),
      /the Barkeeper changed the recipe asks to nip with the recipe command on the engineer's word$/,
    );
  });
});

describe("the Barkeeper's line with more to say than who", () => {
  it('ends a pause with a why with by barkeeper, in serve and in status', async () => {
    const store = storeAt(failedStop(), grantsOf(KINDS));
    const line = await served(store, ['pause', '100', '--why', 'release first'], /paused:/);
    assert.match(line, /paused: release first by barkeeper$/);
    const context = storeCliContext(store, stopRecipes);
    const { stdout } = await runCli(['status', '--all'], context);
    assert.match(stdout, /paused why: release first; by barkeeper$/m);
  });

  it('ends what status says of a pause that stops what runs with by barkeeper', async () => {
    const store = storeAt(failedStop(), grantsOf(KINDS));
    await barkeeperAdds(store, ['pause', '100', '--by', '23:00']);
    const context = storeCliContext(store, stopRecipes);
    const { stdout } = await runCli(['status', '--all'], context);
    assert.match(stdout, /paused what still runs is stopped at .*; by barkeeper$/m);
  });

  it('says why before when what runs is stopped, in status: regression test', async () => {
    const store = storeAt(failedStop(), grantsOf(KINDS));
    await barkeeperAdds(store, ['pause', '100', '--why', 'release first', '--by', '23:00']);
    const context = storeCliContext(store, stopRecipes);
    const { stdout } = await runCli(['status', '--all'], context);
    assert.match(
      stdout,
      /paused why: release first; what still runs is stopped at .*; by barkeeper$/m,
    );
  });

  it('ends an answer to questions with by barkeeper', async () => {
    const store = storeAt(questionsStop(), grantsOf(KINDS));
    const line = await served(store, ['answer', '100', 'redis'], /\banswered \(/);
    assert.match(line, /answered \(1 answer\) by barkeeper$/);
  });

  it('ends an answer to findings with by barkeeper', async () => {
    const store = storeAt(findingsStop(), grantsOf(KINDS));
    const argv = ['answer', '100', 'ignore', 'all'];
    const line = await served(store, argv, /findings answered/);
    assert.match(line, /findings answered: ignore 1,2 by barkeeper$/);
  });

  it('says on the attempt an answer through once started who answered and who typed it', async () => {
    const store = storeAt(questionsStop());
    await barkeeperAdds(store, ['once', 'answer', '100', 'redis']);
    assert.match(
      comment(store, ['plan']),
      /^- ▶️ `plan`: brewing, attempt 2, answered by octocat, typed by the Barkeeper$/m,
    );
  });

  it('says the Barkeeper, not you, disagreed with the suggested recipe', async () => {
    const store = storeAt(recipeStop(), grantsOf(KINDS));
    await barkeeperAdds(store, ['answer', '100', 'stout']);
    assert.match(comment(store, []), /\(Innkeeper suggested nip; the Barkeeper chose stout\)/);
  });
});

describe("skips of the Barkeeper and of a person on one batch's steps", () => {
  const FAILED = { kind: 'failed', retryable: true, reason: 'tests fail' } as const;
  const stuckAt = (stepId: string) =>
    ({ kind: 'attempts_exhausted', stepId, attempts: 2, lastReason: 'tests fail' }) as const;
  /** The line of the comment on the step `stepId` that a skip went past. */
  const past = (store: EventStore, stepId: string): string =>
    comment(store, ['plan', 'brew'])
      .split('\n')
      .find((line) => line.startsWith(`- \`${stepId}\` `)) ?? assert.fail(`no line of ${stepId}`);

  it("keeps a step the Barkeeper's skip went past as its own after a person's later skip", async () => {
    const store = storeAt(failedStop(), grantsOf(KINDS));
    await barkeeperAdds(store, ['skip', '100']);
    // The skip scheduled brew, which fails.
    append(store, attemptEvents('brew', 1, FAILED).slice(1));
    stick(store, stuckAt('brew'));
    await person(store, ['skip', '100']);
    assert.match(past(store, 'plan'), /the Barkeeper's skip went past it/);
    assert.match(past(store, 'brew'), /a person's skip went past it/);
  });

  it("names the Barkeeper's skip in the brief's line of a step that did not pass", async () => {
    const store = storeAt(failedStop(), grantsOf(KINDS));
    await barkeeperAdds(store, ['skip', '100']);
    const steps = { batch: batchIn(store), recipe: undefined, ids: ['plan'] };
    assert.match(
      notRunLines(steps, undefined, (text) => text).join('\n'),
      /did not pass: its attempt 1 was stopped, and the Barkeeper's skip went past it\./,
    );
  });

  it('records nothing for a skip from a stop on a step that passed', () => {
    const at = '2026-10-15T12:00:00.000Z';
    const step = { batchId: 'b1', stepId: 'plan', attempt: 1 };
    const batch = fold([
      eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 1 }, routeBy: at }),
      recipeChosenBy.label({ batchId: 'b1', recipe: 'a', reason: 'label' }),
      eventBuilders['step.scheduled']({ ...step, deadlineAt: at }),
      eventBuilders['step.started']({ at, ...step }),
      eventBuilders['step.finished']({ at, ...step, outcome: { kind: 'succeeded', output: {} } }),
      eventBuilders['batch.stuck']({
        at,
        batchId: 'b1',
        reason: { kind: 'blocked', stepId: 'plan', blockerKind: 'environment', summary: 'No disk' },
        options: ['skip'],
        remindAt: at,
      }),
      eventBuilders['batch.resumed']({
        batchId: 'b1',
        by: 'ada',
        via: 'barkeeper',
        action: 'skip',
      }),
    ]).batches.get('b1');
    assert.ok(batch !== undefined);
    assert.equal(batch.skips, undefined);
    assert.equal(batch.skipVia, undefined);
  });

  it("gives a person's skip of a later attempt of the step to the person", async () => {
    const store = storeAt(failedStop(), grantsOf(KINDS));
    await barkeeperAdds(store, ['skip', '100']);
    append(store, attemptEvents('plan', 2, FAILED));
    stick(store, stuckAt('plan'));
    await person(store, ['skip', '100']);
    assert.match(past(store, 'plan'), /a person's skip went past it/);
  });
});
