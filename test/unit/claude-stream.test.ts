// The brewer runner's reading of claude's stream: each captured stream in
// test/fixtures/claude-stream must come to the facts settleAttempt decides on.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { readClaudeStream, type StreamAsk } from '../../src/brewers/claude/stream.ts';
import type { AttemptProgress } from '../../src/engine/supervisor.ts';
import {
  documentedSpendLimits,
  documentedUsageLimits,
  limitResults,
  otherLimitTexts,
  otherSpendTexts,
  rateLimitEvent,
  rejectedRateLimit,
  shortWindowTexts,
  zonedResets,
} from '../fixtures/claude-usage-limits.ts';
import {
  assistantLine as assistant,
  initLine as init,
  modelLine,
  resultLine as result,
  streamSession as session,
  toolResultLine as toolResult,
  toolUse,
} from '../helpers/claude-stream-lines.ts';
import { cpuTimeMs, descheduled } from '../helpers/load.ts';

const dir = join(import.meta.dirname, '..', 'fixtures', 'claude-stream');
const lines = (file: string): string[] =>
  readFileSync(join(dir, file), 'utf8')
    .split('\n')
    .filter((line) => line !== '');

const at = (seconds: number): Date => new Date(Date.UTC(2026, 9, 16, 12, 0, seconds));
const started = at(0);

/** Reads every line, one second apart; the answers say where the reader asked to stop. */
const readAll = (all: readonly string[], asked: StreamAsk) => {
  const reader = readClaudeStream(asked, started);
  const answers = all.map((line, index) => reader.read(line, at(index + 1)));
  return { reader, answers, facts: reader.facts() };
};

const asked: StreamAsk = { sessionId: session(1), tools: ['Read', 'Write', 'Bash'] };
const rateLimit = JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'ok' } });
const thinking = JSON.stringify({ type: 'system', subtype: 'thinking_tokens', session_id: '' });
const uiInvalidate = JSON.stringify({ type: 'system', subtype: 'ui_invalidate' });

describe('readClaudeStream over the captured streams', () => {
  it('reads a successful attempt: its session, turns and usage, and nothing wrong', () => {
    const { facts, answers } = readAll(lines('success.jsonl'), {
      sessionId: session(1),
      tools: ['Read'],
    });
    assert.ok(answers.every((answer) => answer === 'go'));
    assert.deepEqual(facts, {
      session: {
        sessionId: session(1),
        model: 'claude-haiku-5-5',
        claudeVersion: '2.1.301',
      },
      denials: 0,
      deniedTools: [],
      turns: 1,
      usage: { inputTokens: 2, outputTokens: 4, cacheReadTokens: 1670, cacheWriteTokens: 2452 },
      lines: 4,
    });
  });

  it('reads the model and the version of the init, and not the login source it names', () => {
    const { facts } = readAll([init(['Read'], session(1), 'apiKeyHelper'), result()], {
      sessionId: session(1),
      tools: ['Read'],
    });
    assert.deepEqual(facts.session, {
      sessionId: session(1),
      model: 'claude-haiku-5-5',
      claudeVersion: '2.1.301',
    });
  });

  it('passes the start check with an init that names no login source, and reads its session', () => {
    const { apiKeySource: _login, ...bare } = JSON.parse(init(['Read'], session(1)));
    const { facts, answers } = readAll([JSON.stringify(bare), result()], {
      sessionId: session(1),
      tools: ['Read'],
    });
    assert.deepEqual(answers, ['go', 'go']);
    assert.equal(facts.environment, undefined);
    assert.deepEqual(facts.session, {
      sessionId: session(1),
      model: 'claude-haiku-5-5',
      claudeVersion: '2.1.301',
    });
  });

  it('reads a resumed session as the same session', () => {
    const { facts } = readAll(lines('resumed.jsonl'), { sessionId: session(1), tools: ['Read'] });
    assert.equal(facts.session?.sessionId, session(1));
    assert.equal(facts.environment, undefined);
    assert.equal(facts.streamError, undefined);
  });

  // A bare deny rule removed Bash: the session is not the one asked for.
  it('stops at an init that is missing a tool, and reads nothing after it', () => {
    const { facts, answers } = readAll(lines('tool-removed-by-deny.jsonl'), {
      sessionId: session(14),
      tools: ['Read', 'Bash'],
    });
    assert.deepEqual(answers.slice(0, 2), ['stop', 'stop']);
    assert.equal(facts.environment, 'tools asked for but missing: "Bash"');
    assert.equal(facts.session, undefined);
    assert.equal(facts.turns, 0);
  });

  it('counts each permission denial and names each denied tool once', () => {
    const { facts, answers } = readAll(lines('permission-denials.jsonl'), {
      sessionId: session(32),
      tools: ['Bash', 'Read', 'Write'],
    });
    assert.ok(answers.every((answer) => answer === 'go'));
    assert.equal(facts.denials, 2);
    assert.deepEqual(facts.deniedTools, ['Write', 'Bash']);
    assert.equal(facts.turns, 4);
  });

  it('stops at the denial that reaches maxDenials', () => {
    const all = lines('permission-denials.jsonl');
    const { answers, facts } = readAll(all, {
      sessionId: session(32),
      tools: ['Bash', 'Read', 'Write'],
      maxDenials: 2,
    });
    const second = all.findLastIndex((line) => line.includes('"permission_denied"'));
    assert.equal(answers.indexOf('stop'), second);
    assert.equal(facts.denials, 2);
  });

  // is_error decides. The turns are the main thread's messages, one fewer than the 2 that
  // claude's num_turns counts for the call it refused.
  it('reads the turns and the error of a run that reached its maximum turns', () => {
    const { facts } = readAll(lines('max-turns.jsonl'), {
      sessionId: session(59),
      tools: ['Read'],
    });
    assert.equal(facts.turns, 1);
    assert.equal(facts.streamError, 'max_turns: Reached maximum number of turns (1)');
    assert.equal(facts.environment, undefined);
  });

  // An unknown model is the environment, not a crash to retry.
  it('makes an error before the first model reply an environment failure', () => {
    const { facts } = readAll(lines('model-not-found.jsonl'), {
      sessionId: session(68),
      tools: ['Read'],
    });
    // It is the refused model fact, which settleAttempt blocks on the environment.
    assert.equal(facts.refusedModel, true);
    assert.equal(facts.environment, undefined);
  });

  it('makes a result before the session started an environment failure', () => {
    for (const [file, why] of [
      ['resume-not-found.jsonl', /No conversation found with session ID/],
      ['sandbox-unavailable.jsonl', /Sandbox required but unavailable/],
    ] as const) {
      const { facts } = readAll(lines(file), { sessionId: session(1), tools: ['Read'] });
      assert.match(facts.environment ?? '', /^claude ended before the session started: /, file);
      assert.match(facts.environment ?? '', why, file);
      assert.equal(facts.session, undefined, file);
    }
  });

  it('makes a result before the session started a session it could not resume, when it resumes one (ADR 0117)', () => {
    const { facts } = readAll(lines('resume-not-found.jsonl'), {
      sessionId: session(1),
      tools: ['Read'],
      resumes: true,
    });
    // What claude said, which settleAttempt quotes.
    assert.match(facts.unresumed ?? '', /^No conversation found with session ID/);
    assert.equal(facts.environment, undefined);
    assert.equal(facts.session, undefined);
  });
});

describe('readClaudeStream', () => {
  // Seen with an API key or a new configuration folder.
  it('skips system events before init', () => {
    const { facts, answers } = readAll([uiInvalidate, thinking, init(), result()], asked);
    assert.deepEqual(answers, ['go', 'go', 'go', 'go']);
    assert.equal(facts.environment, undefined);
    assert.equal(facts.session?.sessionId, session(1));
  });

  it('stops at any other event before init: the session cannot be shown to match', () => {
    const { facts, answers } = readAll(
      [assistant('msg_1', [{ type: 'text', text: 'hi' }]), init()],
      asked,
    );
    assert.deepEqual(answers, ['stop', 'stop']);
    assert.match(facts.environment ?? '', /does not start with an init event/);
  });

  it('keeps the first line that is not a stream-json event, and skips empty lines', () => {
    const { facts, answers } = readAll(
      [init(), '', 'Abort trap', '[1, 2]', '{"no":"type"}', result()],
      asked,
    );
    assert.ok(answers.every((answer) => answer === 'go'));
    assert.equal(facts.garbage, 'Abort trap');
    assert.equal(facts.lines, 6);
  });

  it('records an error claude reported after the model replied as a stream error', () => {
    const { facts } = readAll(
      [
        init(),
        assistant('msg_1', [{ type: 'text', text: 'working' }]),
        result({ is_error: true, terminal_reason: 'api_error', result: 'Overloaded' }),
      ],
      asked,
    );
    assert.equal(facts.environment, undefined);
    assert.equal(facts.streamError, 'api_error: Overloaded');
  });

  // An overloaded API may pass: only an error that names a cause the next attempt meets again
  // is the environment.
  it('keeps an error result before the first model reply that names no lasting cause retryable', () => {
    const { facts } = readAll(
      [init(), result({ is_error: true, terminal_reason: 'api_error', result: 'Overloaded' })],
      asked,
    );
    assert.equal(facts.environment, undefined);
    assert.equal(facts.streamError, 'api_error: Overloaded');
  });

  // A run-out usage window, read only in the forms the docs give, from either arm
  // of an error result, before the model replied or after; any other text stays a stream error.
  it('reads a usage limit from an error result only in a documented form', () => {
    const expected = new Map<string, unknown>([
      // An Opus or Sonnet limit holds for that model family only, a weekly one for every model.
      ...documentedUsageLimits.map(
        ({ text, limit, resets }) =>
          [
            text,
            {
              kind: 'window',
              limit,
              resets,
              ...(limit === 'weekly' ? {} : { models: limit.toLowerCase() }),
            },
          ] as const,
      ),
      ...otherLimitTexts.map((text) => [text, undefined] as const),
    ]);
    const quotaError = assistant('msg_0', [{ type: 'text', text: 'limit' }], {
      error: 'rate_limit',
    });
    const reply = assistant('msg_1', [{ type: 'text', text: 'working' }]);
    for (const [text, usageLimit] of expected) {
      for (const end of limitResults(text)) {
        for (const before of [
          [quotaError, rejectedRateLimit],
          [reply, rejectedRateLimit],
        ]) {
          const { facts } = readAll([init(), ...before, end], asked);
          // Some of these are spend limits: out of tokens, but of no usage window.
          const window = facts.outOfTokens?.kind === 'window' ? facts.outOfTokens : undefined;
          assert.deepEqual(window, usageLimit, `${text} after ${before[0]}`);
          assert.equal(facts.environment, undefined);
          assert.notEqual(facts.streamError, undefined);
        }
      }
    }
  });

  it('keeps a reset with a date and a time zone as claude wrote it', () => {
    for (const resets of zonedResets) {
      for (const end of limitResults(`You've hit your weekly limit · resets ${resets}`)) {
        const { facts } = readAll([init(), end], asked);
        assert.deepEqual(facts.outOfTokens, { kind: 'window', limit: 'weekly', resets });
      }
    }
  });

  describe('the reset of a usage limit as a moment', () => {
    const seconds = Date.parse('2026-10-13T13:00:00.000Z') / 1000;
    const resetsAt = '2026-10-13T13:00:00.000Z';
    /** The moment read for the limit `limit` after the events that say `infos`. */
    const read = (limit: string, ...infos: Record<string, unknown>[]): string | undefined => {
      const [end = ''] = limitResults(`You've hit your ${limit} limit · resets 10am`);
      const { facts } = readAll([init(), ...infos.map(rateLimitEvent), end], asked);
      assert.ok(facts.outOfTokens?.kind === 'window');
      return facts.outOfTokens.resetsAt;
    };
    const rejected = (rateLimitType?: string, at: unknown = seconds) => ({
      status: 'rejected',
      resetsAt: at,
      ...(rateLimitType === undefined ? {} : { rateLimitType }),
    });

    it('is that of the event that refused the call for the same window, or for none named', () => {
      assert.equal(read('weekly', rejected()), resetsAt);
      assert.equal(read('weekly', rejected('seven_day')), resetsAt);
      assert.equal(read('Opus', rejected('seven_day_opus')), resetsAt);
      assert.equal(read('Sonnet', rejected('seven_day_sonnet')), resetsAt);
      assert.equal(
        read('weekly', rejected('seven_day'), rejected('five_hour', seconds - 9000)),
        resetsAt,
      );
    });

    it('is not taken from another window, nor from a call that was allowed', () => {
      assert.equal(read('weekly', rejected('five_hour')), undefined);
      assert.equal(read('Opus', rejected('seven_day_sonnet')), undefined);
      assert.equal(read('weekly', { status: 'allowed_warning', resetsAt: seconds }), undefined);
    });

    it('is left out when the event gives none that can be read', () => {
      for (const at of [null, 'soon', 1e300, -1e12]) {
        assert.equal(read('weekly', rejected('seven_day', at)), undefined, `${at}`);
      }
    });
  });

  // Foedrum looks only for weekly windows: a 5-hour hit is an attempt that failed.
  it('reads no usage limit from the 5-hour window, by its session or 5-hour name: it stays a stream error', () => {
    for (const text of shortWindowTexts) {
      for (const end of limitResults(text)) {
        const { facts } = readAll([init(), end], asked);
        assert.equal(facts.outOfTokens, undefined, text);
        assert.equal(facts.environment, undefined, text);
        assert.notEqual(facts.streamError, undefined, text);
      }
    }
  });

  // The whole text is read trimmed, and the reset is cut like any stream text.
  it('reads a usage limit with whitespace around it, and cuts a long reset', () => {
    const padded = limitResults("  You've hit your weekly limit · resets Mon 12:00am\n");
    for (const end of padded) {
      const { facts } = readAll([init(), end], asked);
      assert.deepEqual(facts.outOfTokens, {
        kind: 'window',
        limit: 'weekly',
        resets: 'Mon 12:00am',
      });
    }
    for (const end of limitResults(`You've hit your weekly limit · resets ${'x'.repeat(5000)}`)) {
      const { facts } = readAll([init(), end], asked);
      assert.deepEqual(facts.outOfTokens, {
        kind: 'window',
        limit: 'weekly',
        resets: `${'x'.repeat(200)}…`,
      });
    }
  });

  // Only claude's own error result names a usage limit, never a reply of the model.
  it('reads no usage limit from a result that reported no error, nor from the model', () => {
    for (const { text } of documentedUsageLimits) {
      for (const end of limitResults(text, false)) {
        const said = assistant('msg_1', [{ type: 'text', text }]);
        const { facts } = readAll([init(), said, end], asked);
        assert.equal(facts.outOfTokens, undefined);
      }
    }
  });

  // A spend limit or a too-low credit balance, read only in the documented
  // forms, from either arm of an error result; any other text stays a stream error.
  it('reads a spend limit from an error result only in a documented form', () => {
    const expected = new Map<string, unknown>([
      ...documentedSpendLimits.map(({ text, spendLimit }) => [text, spendLimit] as const),
      ...otherSpendTexts.map((text) => [text, undefined] as const),
      ...documentedUsageLimits.map(({ text }) => [text, undefined] as const),
    ]);
    const reply = assistant('msg_1', [{ type: 'text', text: 'working' }]);
    for (const [text, spendLimit] of expected) {
      for (const end of limitResults(text)) {
        for (const before of [[], [reply, rejectedRateLimit]]) {
          const { facts } = readAll([init(), ...before, end], asked);
          // Some of these are usage windows: out of tokens, but of no spend limit.
          const spent = facts.outOfTokens?.kind === 'window' ? undefined : facts.outOfTokens;
          assert.deepEqual(spent, spendLimit, `${text} after ${before[0]}`);
          assert.equal(facts.environment, undefined);
          assert.notEqual(facts.streamError, undefined);
        }
      }
    }
    for (const end of limitResults("  You've hit your individual usage limit\n")) {
      const { facts } = readAll([init(), end], asked);
      assert.deepEqual(facts.outOfTokens, { kind: 'spend', limit: 'individual usage limit' });
    }
  });

  it('reads no spend limit from a result that reported no error, nor from the model', () => {
    for (const { text } of documentedSpendLimits) {
      for (const end of limitResults(text, false)) {
        const said = assistant('msg_1', [{ type: 'text', text }]);
        const { facts } = readAll([init(), said, end], asked);
        assert.equal(facts.outOfTokens, undefined);
        assert.equal(facts.streamError, undefined);
      }
    }
  });

  // Only a cause the next attempt meets again is the environment.
  it('makes an assistant error before the first reply the environment only for a lasting cause', () => {
    for (const [error, lasting] of [
      ['authentication_failed', true],
      ['billing_error', true],
      ['invalid_request', true],
      ['model_not_found', true],
      ['rate_limit', false],
      ['server_error', false],
      ['unknown', false],
    ] as const) {
      const { facts } = readAll(
        [
          init(),
          assistant('msg_1', [{ type: 'text', text: 'It failed.' }], { error }),
          result({ is_error: true, terminal_reason: 'api_error', result: 'It failed.' }),
        ],
        asked,
      );
      // A refused key and a refused model are facts of their own, never an environment text.
      const typed = error === 'authentication_failed' || error === 'model_not_found';
      assert.equal(
        facts.environment,
        lasting && !typed
          ? `claude failed before the model replied: ${error}: It failed.`
          : undefined,
        error,
      );
      assert.equal(facts.refusedKey, error === 'authentication_failed' ? true : undefined, error);
      assert.equal(facts.refusedModel, error === 'model_not_found' ? true : undefined, error);
      if (error !== 'authentication_failed') {
        assert.equal(facts.streamError, 'api_error: It failed.', error);
      }
    }
  });

  // The API refused the whole prompt (Brewery #380): the same prompt is refused again, and the cause
  // is the prompt's size, which a session the runner did not get would hide.
  it('reads a refusal of a prompt that is too long before the first reply as that, not as an environment', () => {
    for (const text of [
      'Prompt is too long',
      'prompt is too long: 1700000 tokens > 1000000 maximum',
    ]) {
      const { facts } = readAll(
        [
          init(),
          assistant('msg_1', [{ type: 'text', text }], { error: 'invalid_request' }),
          result({ is_error: true, terminal_reason: 'api_error', result: text }),
        ],
        asked,
      );
      assert.equal(facts.promptRefusedAsTooLong, true, text);
      assert.equal(facts.environment, undefined, text);
      assert.notEqual(facts.streamError, undefined, text);
    }
  });

  it('reads no too-long prompt from another invalid request, which stays the environment it was (regression test)', () => {
    const { facts } = readAll(
      [
        init(),
        assistant('msg_1', [{ type: 'text', text: 'It failed.' }], { error: 'invalid_request' }),
        result({ is_error: true, terminal_reason: 'api_error', result: 'It failed.' }),
      ],
      asked,
    );
    assert.equal(facts.promptRefusedAsTooLong, undefined);
    assert.equal(
      facts.environment,
      'claude failed before the model replied: invalid_request: It failed.',
    );
  });

  it('reads no too-long prompt from an error after the model replied: the run failed, not its prompt (regression test)', () => {
    const text = 'Prompt is too long';
    const { facts } = readAll(
      [
        init(),
        assistant('msg_1', [{ type: 'text', text: 'working' }]),
        assistant('msg_2', [{ type: 'text', text }], { error: 'invalid_request' }),
        result({ is_error: true, terminal_reason: 'api_error', result: text }),
      ],
      asked,
    );
    assert.equal(facts.promptRefusedAsTooLong, undefined);
    assert.equal(facts.environment, undefined);
  });

  it('reads nothing more after the denial that reaches maxDenials', () => {
    const denial = (tool: string): string =>
      JSON.stringify({ type: 'system', subtype: 'permission_denied', tool_name: tool });
    const { facts, answers } = readAll(
      [init(), denial('Write'), denial('Bash'), denial('WebFetch'), result()],
      { ...asked, maxDenials: 2 },
    );
    assert.deepEqual(answers, ['go', 'go', 'stop', 'stop', 'stop']);
    assert.equal(facts.denials, 2);
    assert.deepEqual(facts.deniedTools, ['Write', 'Bash']);
  });

  it('records a result event it cannot read as a stream error', () => {
    const { facts } = readAll([init(), assistant('msg_1', []), result({ is_error: 'yes' })], asked);
    assert.equal(facts.streamError, 'the result event could not be read');
  });

  it('cuts a long error to 200 characters and an ellipsis', () => {
    const { facts } = readAll(
      [init(), assistant('msg_1', []), result({ is_error: true, errors: ['x'.repeat(5000)] })],
      asked,
    );
    const said = `success: ${'x'.repeat(5000)}`;
    assert.equal(facts.streamError, `${said.slice(0, 200)}…`);
  });

  it('cuts a long error short', () => {
    const { facts } = readAll(
      [init(), assistant('msg_1', []), result({ is_error: true, errors: ['x'.repeat(5000)] })],
      asked,
    );
    assert.ok((facts.streamError ?? '').length <= 220, `${facts.streamError?.length}`);
  });

  it('counts turns live by the main thread’s messages, one per message id', () => {
    const reader = readClaudeStream(asked, started);
    reader.read(init(), at(1));
    reader.read(assistant('msg_1', [{ type: 'thinking', thinking: '' }]), at(2));
    reader.read(assistant('msg_1', [toolUse('t1', 'Read', { file_path: 'a' })]), at(3));
    reader.read(
      assistant('msg_sub', [{ type: 'text', text: 'sub' }], { parent_tool_use_id: 't1' }),
      at(4),
    );
    reader.read(assistant('msg_2', [{ type: 'text', text: 'done' }]), at(5));
    assert.equal(reader.facts().turns, 2);
  });
});

// The turns of a run: the main thread's messages by id, before and after claude's result,
// so the live line, the receipt and the facts the runner settles on read one count.
describe('readClaudeStream turns', () => {
  /** A run that wrote a file and then answered: two messages, the last one text. */
  const wrote = (): string[] => [
    init(),
    assistant('msg_1', [toolUse('t1', 'Write', { file_path: 'a', content: '' })]),
    toolResult('t1'),
    assistant('msg_2', [{ type: 'text', text: 'done' }]),
  ];

  it('keeps the count of messages when the result says far more turns', () => {
    const reader = readClaudeStream(asked, started);
    [...wrote(), result({ num_turns: 66 })].forEach((line, index) => {
      reader.read(line, at(index + 1));
    });
    assert.equal(reader.facts().turns, 2);
    assert.equal(reader.receipt().turns, 2);
    assert.equal(reader.progress().turn, 2);
  });

  it('reports the same count before and after the result arrives', () => {
    const reader = readClaudeStream(asked, started);
    wrote().forEach((line, index) => {
      reader.read(line, at(index + 1));
    });
    const before = [reader.facts().turns, reader.receipt().turns, reader.progress().turn];
    reader.read(result({ num_turns: 9 }), at(10));
    const after = [reader.facts().turns, reader.receipt().turns, reader.progress().turn];
    assert.deepEqual(before, [2, 2, 2]);
    assert.deepEqual(after, before);
  });

  it('counts a message whose model is not a string, with its turn and its tool call', () => {
    const reader = readClaudeStream(asked, started);
    const content = [toolUse('t1', 'Read', { file_path: 'a' })];
    const unread = assistant('msg_1', [], {
      message: { id: 'msg_1', role: 'assistant', model: 7, content },
    });
    [init(), unread].forEach((line, index) => {
      reader.read(line, at(index + 1));
    });
    assert.equal(reader.facts().turns, 1);
    assert.equal(reader.progress().lastTool?.name, 'Read');
  });

  it('reads nothing after a switched model, so a later message renames none', () => {
    const { facts, answers } = readAll(
      [init(), modelLine('msg_1', 'claude-sonnet-5-5'), modelLine('msg_2', 'claude-fable-5-2')],
      { ...asked, model: 'opus' },
    );
    assert.deepEqual(answers, ['go', 'stop', 'stop']);
    assert.deepEqual(facts.switchedModel, { ran: 'claude-sonnet-5-5' });
  });

  it('adds no turns for a result that follows no message', () => {
    const reader = readClaudeStream(asked, started);
    [init(), result({ num_turns: 5 })].forEach((line, index) => {
      reader.read(line, at(index + 1));
    });
    assert.equal(reader.facts().turns, 0);
    assert.equal(reader.receipt().turns, 0);
  });
});

// The stall's signal: the last line of claude's stream, of any
// kind; a run that reads, thinks or waits on a long command is never stalled.
describe('readClaudeStream progress', () => {
  // The watchdog's signal; the live line's fields are tested in claude-stream-live.test.ts.
  const watched = ({ lastProgressAt }: AttemptProgress): Date => lastProgressAt;
  const run = (events: string[]) => {
    const reader = readClaudeStream(asked, started);
    events.forEach((line, index) => {
      reader.read(line, at(index + 1));
    });
    return watched(reader.progress());
  };

  it('starts at the start of the attempt with no turns', () => {
    assert.deepEqual(watched(readClaudeStream(asked, started).progress()), started);
  });

  it('moves to the latest line when it is a read, a message or a result of a tool', () => {
    const progress = run([
      init(),
      assistant('msg_1', [toolUse('t1', 'Read', { file_path: 'a' })]),
      toolResult('t1'),
      assistant('msg_2', [toolUse('t2', 'Bash', { command: 'git status' })]),
      toolResult('t2'),
    ]);
    assert.deepEqual(progress, at(5));
  });

  it('moves to the latest line when it is a failed write, a system event or a rate-limit event', () => {
    for (const last of [toolResult('t2', true), rateLimit, thinking, uiInvalidate]) {
      const progress = run([
        init(),
        assistant('msg_1', [toolUse('t1', 'Read', { file_path: 'a' })]),
        toolResult('t1'),
        assistant('msg_2', [toolUse('t2', 'Write', { file_path: 'b', content: '' })]),
        last,
      ]);
      assert.deepEqual(progress, at(5), last);
    }
  });

  it('is not behind the write it made before a run of reads', () => {
    const progress = run([
      init(),
      assistant('msg_1', [toolUse('t1', 'Write', { file_path: 'a', content: '' })]),
      toolResult('t1'),
      assistant('msg_2', [toolUse('t2', 'Read', { file_path: 'b' })]),
      toolResult('t2'),
      assistant('msg_3', [{ type: 'thinking', thinking: '' }]),
    ]);
    assert.deepEqual(progress, at(6));
  });

  it('moves to the result, which is a line too', () => {
    assert.deepEqual(run([init(), assistant('msg_1', []), result()]), at(3));
  });

  // The command is model output: a long one must not hold the engine.
  it('reads a long shell command in linear time', () => {
    const command = 'git '.repeat(16_000);
    // In CPU time, which a loaded machine leaves alone.
    const t0 = cpuTimeMs();
    // A loaded machine takes the CPU away for a while.
    descheduled(250);
    const progress = run([
      init(),
      assistant('msg_1', [toolUse('t1', 'Bash', { command })]),
      toolResult('t1'),
    ]);
    const used = cpuTimeMs() - t0;
    assert.ok(used < 200, `used ${Math.round(used)} ms of CPU time`);
    assert.deepEqual(progress, at(3));
  });
});
