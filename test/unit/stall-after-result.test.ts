// What a run is judged by while it runs and after claude's result (#1214, ADR 0457): the stall
// reads the last line of claude's stream and nothing else, and the runner compares no count of
// turns of its own with maxTurns. Each test reads a stream through the real reader and judges its
// progress with the supervisor and its facts with settleAttempt.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readClaudeStream } from '../../src/brewers/claude-stream.ts';
import {
  type AttemptFacts,
  type AttemptLimits,
  settleAttempt,
} from '../../src/engine/brewer-runner.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Stall } from '../../src/engine/recipes.ts';
import { planTick } from '../../src/engine/supervisor.ts';
import type { Event } from '../../src/schemas/events.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';

const minute = 60_000;
const started = new Date('2026-11-27T11:00:00.000Z');
const after = (minutes: number, seconds = 0): Date =>
  new Date(started.getTime() + minutes * minute + seconds * 1000);

const session = '00000000-0000-4000-8000-000000000001';
const init = JSON.stringify({
  type: 'system',
  subtype: 'init',
  session_id: session,
  tools: ['Read', 'Write'],
  mcp_servers: [],
  model: 'claude-haiku-5-5',
  permissionMode: 'dontAsk',
  slash_commands: [],
  skills: [],
  claude_code_version: '2.1.301',
});
const message = (id: string, content: unknown[]): string =>
  JSON.stringify({
    type: 'assistant',
    message: { id, role: 'assistant', content },
    parent_tool_use_id: null,
    session_id: session,
  });
const call = (id: string, name: string, input: Record<string, unknown>) =>
  message(`msg_${id}`, [{ type: 'tool_use', id, name, input }]);
const back = (id: string): string =>
  JSON.stringify({
    type: 'user',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: id, content: 'ok', is_error: false }],
    },
    parent_tool_use_id: null,
    session_id: session,
  });
const result = (numTurns: number): string =>
  JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: false,
    num_turns: numTurns,
    session_id: session,
    usage: {
      input_tokens: 3,
      output_tokens: 4,
      cache_read_input_tokens: 5,
      cache_creation_input_tokens: 6,
    },
  });

/** The reader after each of `lines` at its time, from a start at `started`. */
const read = (lines: readonly (readonly [string, Date])[]) => {
  const reader = readClaudeStream({ sessionId: session, tools: ['Read', 'Write'] }, started);
  for (const [line, at] of lines) reader.read(line, at);
  return reader;
};

const deadlineAt = '2026-11-27T12:00:00.000Z';
const events: Event[] = [
  { type: 'batch.ordered', batchId: 'b1', order: { issue: 1214 }, routeBy: deadlineAt },
  { type: 'batch.recipe_chosen', batchId: 'b1', recipe: 'pint', reason: 'label', source: 'label' },
  { type: 'step.scheduled', batchId: 'b1', stepId: 'implement', attempt: 1, deadlineAt },
  {
    type: 'step.started',
    at: started.toISOString(),
    batchId: 'b1',
    stepId: 'implement',
    attempt: 1,
  },
];

/** The commands one tick issues at `now` for the attempt whose stream `reader` reads. */
const tickAt = (reader: ReturnType<typeof read>, now: Date, stall: Stall) =>
  planTick({
    state: fold(events),
    due: [],
    expiredLeases: [],
    progress: { progress: () => reader.progress() },
    recipes: fakeRecipes({ pint: fakeRecipe({ steps: ['implement'], stall }) }),
    now,
  }).commands;

const hung: Stall = { minutes: 30 };
// A recipe that still carries a turn limit, as before ADR 0457 (cast: its type has none now).
const withTurns = { turns: 60, minutes: 30 } as Stall;

describe('a run that wrote and then ended with a result counting far more turns (#1214)', () => {
  // Batch 37's Cellarman: committed, wrote its out doc, and ten seconds later claude's result
  // said 66 more turns than it had made.
  const ended = (): ReturnType<typeof read> =>
    read([
      [init, after(0, 1)],
      [call('t1', 'Write', { file_path: 'a.ts', content: '' }), after(0, 2)],
      [back('t1'), after(0, 3)],
      [message('msg_2', [{ type: 'text', text: 'done' }]), after(0, 4)],
      [result(200), after(0, 5)],
    ]);
  const limits: AttemptLimits = {
    outDoc: { file: 'implement.md', schema: OutDocFrontmatter },
    maxTurns: 60,
  };
  const facts = (reader: ReturnType<typeof read>): AttemptFacts => ({
    ...reader.facts(),
    exit: { kind: 'exited', code: 0 },
    outDoc: outDoc({ status: 'done', summary: 'Done' }),
  });

  it('is not stalled, with or without a turn limit in its recipe', () => {
    const reader = ended();
    assert.deepEqual(tickAt(reader, after(0, 15), hung), []);
    assert.deepEqual(tickAt(reader, after(0, 15), withTurns), []);
  });

  it('is not over a budget: it succeeds with the count of its own messages', () => {
    const reader = ended();
    assert.equal(reader.facts().turns, 2);
    assert.deepEqual(settleAttempt(facts(reader), limits), {
      kind: 'succeeded',
      output: { status: 'done', summary: 'Done', assumptions: [] },
    });
  });
});

describe('a run that says no line for the stall time (#1214, ADR 0027)', () => {
  const quiet = (): ReturnType<typeof read> =>
    read([
      [init, after(0, 1)],
      [call('t1', 'Write', { file_path: 'a.ts', content: '' }), after(0, 2)],
      [back('t1'), after(0, 3)],
    ]);

  it('is stalled once the last line is as old as the stall time (regression test)', () => {
    const [command, ...others] = tickAt(quiet(), after(30, 3), hung);
    assert.equal(command?.kind, 'stall');
    assert.deepEqual(others, []);
  });

  it('is not stalled a second before (regression test)', () => {
    assert.deepEqual(tickAt(quiet(), after(30, 2), hung), []);
  });
});

describe('a run that keeps saying lines but writes nothing (#1214, ADR 0457)', () => {
  // The Gauger of Brewery #45 read and edited for 452 turns; a reader that only reads is the
  // same to the stall: every line it says shows it lives.
  const reading = (): ReturnType<typeof read> =>
    read([
      [init, after(0, 1)],
      ...[1, 2, 3, 4, 5, 6, 7, 8].flatMap((n): [string, Date][] => [
        [call(`t${n}`, 'Read', { file_path: `f${n}.ts` }), after(n * 5)],
        [back(`t${n}`), after(n * 5, 1)],
      ]),
    ]);

  it('is not stalled 40 minutes after its start, whatever its turns without a write', () => {
    assert.deepEqual(tickAt(reading(), after(40, 30), hung), []);
    assert.deepEqual(tickAt(reading(), after(40, 30), withTurns), []);
  });

  it('is stalled when its lines stop for the stall time', () => {
    const [command] = tickAt(reading(), after(70, 1), hung);
    assert.equal(command?.kind, 'stall');
  });
});
