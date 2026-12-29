import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readClaudeStream } from '../../src/brewers/claude/stream.ts';
import {
  type AttemptFacts,
  type AttemptLimits,
  type CommitsSeen,
  noteDenial,
  scannedEnding,
  settleAttempt,
} from '../../src/engine/brewer-runner.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { findSecrets } from '../../src/formats/secrets.ts';
import {
  MAX_RISK_LEFT,
  OutDocFrontmatter,
  outDocFrontmatter,
  tastingOf,
  tastingOutDocOf,
} from '../../src/schemas/out-doc.ts';
import { z } from '../../src/schemas/zod.ts';
import { documentedSpendLimits, documentedUsageLimits } from '../fixtures/claude-usage-limits.ts';
import { initLine, resultLine, streamSession } from '../helpers/claude-stream-lines.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';

const limits: AttemptLimits = {
  outDoc: { file: 'plan.md', schema: OutDocFrontmatter },
  maxTurns: 100,
  maxDenials: 5,
};
const done = outDoc({ status: 'done', summary: 'Planned' });
const facts = (more: Partial<AttemptFacts> = {}): AttemptFacts => ({
  exit: { kind: 'exited', code: 0 },
  outDoc: done,
  denials: 0,
  deniedTools: [],
  turns: 10,
  ...more,
});
const succeeded = {
  kind: 'succeeded',
  output: { status: 'done', summary: 'Planned', assumptions: [] },
};

/**
 * A usage limit blocks the step on the environment for the engineer: its summary names the limit
 * and its reset, then says what the engineer does, which is to switch the agent or wait, then retry.
 */
const assertUsageEnding = (
  ending: Ending,
  usageLimit: { limit: string; resets: string },
  why = '',
): void => {
  assert.equal(ending.kind, 'blocked', why);
  if (ending.kind !== 'blocked') return;
  assert.equal(ending.blockerKind, 'environment', why);
  assert.deepStrictEqual(ending.outOfTokens, { kind: 'window', ...usageLimit }, why);
  const { limit, resets } = usageLimit;
  assert.ok(
    ending.summary.startsWith(`claude hit its ${limit} limit, which resets ${resets}`),
    ending.summary,
  );
  assert.match(ending.summary, /switch the agent/, why);
  assert.match(ending.summary, /retry the step/, why);
};

describe('noteDenial', () => {
  it('counts every denial and keeps each tool once, in the order first denied', () => {
    const tools = ['WebFetch', 'Bash(npm test)', 'WebFetch', 'Edit', 'Bash(npm test)'];
    const seen = tools.reduce(noteDenial, { denials: 0, deniedTools: [] });
    assert.deepStrictEqual(seen, {
      denials: 5,
      deniedTools: ['WebFetch', 'Bash(npm test)', 'Edit'],
    });
  });

  it('changes none of what it was given', () => {
    const before = { denials: 1, deniedTools: ['WebFetch'] };
    noteDenial(before, 'Edit');
    assert.deepStrictEqual(before, { denials: 1, deniedTools: ['WebFetch'] });
  });
});

describe('settleAttempt', () => {
  it('succeeds at its limits, not past them', () => {
    assert.deepStrictEqual(settleAttempt(facts({ turns: 100, denials: 4 }), limits), succeeded);
  });

  it('counts a crash as a failure even after a valid out doc', () => {
    assert.deepStrictEqual(settleAttempt(facts({ exit: { kind: 'exited', code: 3 } }), limits), {
      kind: 'failed',
      retryable: true,
      reason: 'the brewer process exited with code 3',
    });
  });

  it('puts a process that never started before every limit', () => {
    const unstartable = { kind: 'unstartable', reason: 'claude was not found' } as const;
    const ending = settleAttempt(
      facts({ exit: unstartable, outDoc: undefined, denials: 9, turns: 101 }),
      limits,
    );
    assert.deepStrictEqual(ending, {
      kind: 'failed',
      retryable: false,
      reason: 'the brewer could not start: claude was not found',
    });
  });

  // The session claude set up is not the one asked for (dropped settings, a user's
  // settings); another attempt would meet the same environment, so it is Stuck at once.
  it('blocks on the environment when the session is not what the runner asked for, before anything else', () => {
    const ending = settleAttempt(
      facts({
        environment: 'permission mode "default", not dontAsk',
        exit: { kind: 'unstartable', reason: 'claude was not found' },
        denials: 9,
        turns: 101,
      }),
      limits,
    );
    assert.deepStrictEqual(ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary:
        'claude did not set up the session the runner asked for: permission mode "default", not dontAsk',
    });
  });

  it('says an environment of several lines on one line', () => {
    const environment =
      'claude failed before the model replied: billing_error: no funds\r\n## forged\u2028heading';
    const ending = settleAttempt(facts({ environment }), limits);
    assert.equal(
      ending.kind === 'blocked' ? ending.summary : '',
      'claude did not set up the session the runner asked for: claude failed before the model replied: billing_error: no funds ## forged heading',
    );
  });

  // The same prompt is refused again, so a retry fails the same way (Brewery #380): the summary says
  // what was too long, by step and by input, instead of a session the runner did not get.
  it('blocks on the environment when the API refused a prompt for being too long, naming the step and the size of each input', () => {
    const ending = settleAttempt(
      facts({
        promptTooLong: {
          step: 'crop',
          chars: 6_800_000,
          inputs: [
            { name: 'learnings', chars: 6_790_000 },
            { name: 'order', chars: 1_200 },
          ],
        },
        exit: { kind: 'exited', code: 1 },
        streamError: 'api_error: Prompt is too long',
        outDoc: undefined,
        turns: 0,
      }),
      limits,
    );
    assert.equal(ending.kind, 'blocked');
    if (ending.kind !== 'blocked') return;
    assert.equal(ending.blockerKind, 'environment');
    // Sizes are plain digits, in characters.
    for (const word of ['too long', 'crop', '6800000', 'learnings', '6790000', 'order', '1200']) {
      assert.ok(ending.summary.includes(word), `${word} in: ${ending.summary}`);
    }
    assert.doesNotMatch(ending.summary, /did not set up the session/);
  });

  it('names the step and the size of a prompt that is too long even when it knows no input', () => {
    const ending = settleAttempt(
      facts({
        promptTooLong: { step: 'crop', chars: 9_000, inputs: [] },
        exit: { kind: 'exited', code: 1 },
        outDoc: undefined,
      }),
      limits,
    );
    assert.equal(ending.kind, 'blocked');
    if (ending.kind !== 'blocked') return;
    assert.equal(ending.blockerKind, 'environment');
    for (const word of ['too long', 'crop', '9000']) {
      assert.ok(ending.summary.includes(word), `${word} in: ${ending.summary}`);
    }
    assert.doesNotMatch(ending.summary, /did not set up the session/);
  });

  // However the attempt went on after the refusal, the prompt is what to shorten: a retry sends it again.
  it('puts a prompt that was too long before every rule below it: limits, an unresumed session, denials and every exit', () => {
    const promptTooLong = { step: 'crop', chars: 6_800_000, inputs: [] };
    const lower: Partial<AttemptFacts>[] = [
      { outOfTokens: { kind: 'window', limit: 'Opus', resets: '3:45pm' } },
      { outOfTokens: { kind: 'credit' } },
      { unresumed: 'No conversation found with session ID: 0f8fad5b-d9cb-469f-a165-708677289500' },
      { denials: 9, deniedTools: ['WebFetch'] },
      { exit: { kind: 'unstartable', reason: 'claude was not found' } },
      { exit: { kind: 'stopped' } },
      { exit: { kind: 'killed', signal: 'SIGTERM' } },
      { exit: { kind: 'overflowed', what: 'a stream line passed 8388608 bytes' } },
      { exit: { kind: 'exited', code: 1 }, streamError: 'api_error: Prompt is too long' },
    ];
    for (const also of lower) {
      const ending = settleAttempt(facts({ outDoc: undefined, ...also, promptTooLong }), limits);
      const why = JSON.stringify(also);
      assert.equal(ending.kind, 'blocked', why);
      if (ending.kind !== 'blocked') continue;
      assert.equal(ending.blockerKind, 'environment', why);
      assert.ok(
        ending.summary.startsWith('the API refused the prompt of step crop'),
        ending.summary,
      );
      assert.ok(ending.summary.includes('6800000'), ending.summary);
      assert.equal('outOfTokens' in ending, false, why);
    }
  });

  // claude refuses every request until the window resets, so another attempt now would be refused
  // too. The engineer decides: switch the agent, or wait for the reset, then retry.
  it('blocks on the environment when a usage window ran out, naming the limit, its reset and what the engineer does', () => {
    for (const { limit, resets } of documentedUsageLimits) {
      const ending = settleAttempt(
        facts({
          outOfTokens: { kind: 'window', limit, resets },
          exit: { kind: 'exited', code: 1 },
          streamError: 'api_error: rejected',
          outDoc: undefined,
          denials: 9,
          turns: 101,
        }),
        limits,
      );
      assertUsageEnding(ending, { limit, resets });
    }
  });

  // However the process ended after the refusal, the window is what to wait for.
  it('puts a usage limit before a process that could not start, was killed, overflowed or stopped', () => {
    const exits = [
      { kind: 'unstartable', reason: 'claude was not found' },
      { kind: 'killed', signal: 'SIGTERM' },
      { kind: 'overflowed', what: 'a stream line passed 8388608 bytes' },
      { kind: 'stopped' },
    ] as const;
    for (const exit of exits) {
      const ending = settleAttempt(
        facts({
          exit,
          outOfTokens: { kind: 'window', limit: 'Opus', resets: '3:45pm' },
          outDoc: undefined,
        }),
        limits,
      );
      assertUsageEnding(ending, { limit: 'Opus', resets: '3:45pm' }, exit.kind);
    }
  });

  // No request goes through until a human raises the limit or adds credits, and
  // no reset comes by itself, so another attempt now would be refused too.
  it('blocks on the environment when a spend limit or the credit balance refused it', () => {
    const summaryOf = (spendLimit: (typeof documentedSpendLimits)[number]['spendLimit']) =>
      spendLimit.kind === 'credit'
        ? "claude's credit balance is too low: no request goes through until credits are added, then retry the step"
        : `claude hit its ${spendLimit.limit}: no request goes through until the limit is raised, then retry the step`;
    const exits = [
      { kind: 'exited', code: 1 },
      { kind: 'unstartable', reason: 'claude was not found' },
      { kind: 'killed', signal: 'SIGTERM' },
      { kind: 'overflowed', what: 'a stream line passed 8388608 bytes' },
      { kind: 'stopped' },
    ] as const;
    for (const { spendLimit } of documentedSpendLimits) {
      const summary = summaryOf(spendLimit);
      for (const exit of exits) {
        const ending = settleAttempt(
          facts({
            outOfTokens: spendLimit,
            exit,
            streamError: 'api_error: rejected',
            outDoc: undefined,
            denials: 9,
            turns: 101,
          }),
          limits,
        );
        assert.deepStrictEqual(ending, {
          kind: 'blocked',
          blockerKind: 'environment',
          summary,
          outOfTokens: spendLimit,
        });
      }
    }
  });

  // The next attempt starts fresh, which a block on the environment would not let it.
  it('fails retryably when claude could not resume the session, before the error its result reported', () => {
    const said = 'No conversation found with session ID: 0f8fad5b-d9cb-469f-a165-708677289500';
    const ending = settleAttempt(
      facts({
        unresumed: said,
        exit: { kind: 'exited', code: 1 },
        outDoc: undefined,
        streamError: 'error_during_execution: No conversation found',
        turns: 0,
      }),
      limits,
    );
    assert.deepStrictEqual(ending, {
      kind: 'failed',
      retryable: true,
      reason: `claude could not resume the session: ${said}`,
      lostSession: true,
    });
  });

  // A limit the result names lasts whatever session ran: a fresh attempt would meet it too.
  it('puts a usage or spend limit before a session claude could not resume (review of #371)', () => {
    const unresumed = 'You have hit your limit';
    const usageLimit = { limit: 'weekly', resets: '3:45pm' } as const;
    const window = { kind: 'window', ...usageLimit } as const;
    assertUsageEnding(settleAttempt(facts({ unresumed, outOfTokens: window }), limits), usageLimit);
    const outOfTokens = { kind: 'credit' } as const;
    const ending = settleAttempt(facts({ unresumed, outOfTokens }), limits);
    assert.equal(ending.kind === 'blocked' && ending.blockerKind, 'environment');
  });

  it('puts a session that is not what was asked, and a usage limit, before a spend limit', () => {
    const outOfTokens = { kind: 'credit' } as const;
    assert.deepStrictEqual(settleAttempt(facts({ environment: 'no init', outOfTokens }), limits), {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: 'claude did not set up the session the runner asked for: no init',
    });
    // One error result that names both: claude's reader types the window, not the spend limit.
    const reader = readClaudeStream({ sessionId: streamSession(1), tools: ['Read'] }, new Date(0));
    const both = resultLine({
      is_error: true,
      errors: ['Credit balance is too low', "You've hit your weekly limit · resets 3:45pm"],
    });
    for (const line of [initLine(['Read']), both]) reader.read(line, new Date(0));
    const { outOfTokens: typed } = reader.facts();
    assertUsageEnding(settleAttempt(facts({ outOfTokens: typed }), limits), {
      limit: 'weekly',
      resets: '3:45pm',
    });
  });

  it('puts a session that is not what was asked before a usage limit', () => {
    const ending = settleAttempt(
      facts({
        environment: 'no init',
        outOfTokens: { kind: 'window', limit: 'weekly', resets: 'Mon 12:00am' },
      }),
      limits,
    );
    assert.deepStrictEqual(ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: 'claude did not set up the session the runner asked for: no init',
    });
  });

  it('puts a crash before garbage in the stream', () => {
    const killed = { kind: 'killed', signal: 'SIGSEGV' } as const;
    assert.deepStrictEqual(settleAttempt(facts({ exit: killed, garbage: 'x' }), limits), {
      kind: 'failed',
      retryable: true,
      reason: 'the brewer process was killed by SIGSEGV',
    });
  });

  // is_error decides, not the subtype or the exit code; an API error ends as success.
  it('fails, retryably, when claude reported an error, even after a clean exit and a valid out doc', () => {
    for (const exit of [
      { kind: 'exited', code: 0 },
      { kind: 'exited', code: 1 },
    ] as const) {
      assert.deepStrictEqual(
        settleAttempt(facts({ exit, streamError: 'api_error: Overloaded' }), limits),
        {
          kind: 'failed',
          retryable: true,
          reason: 'claude reported an error: api_error: Overloaded',
        },
      );
    }
  });

  it('puts a crash before an error claude reported, and the error before garbage', () => {
    const killed = { kind: 'killed', signal: 'SIGSEGV' } as const;
    const crashed = settleAttempt(facts({ exit: killed, streamError: 'api_error' }), limits);
    assert.equal(
      crashed.kind === 'failed' && crashed.reason,
      'the brewer process was killed by SIGSEGV',
    );
    const both = settleAttempt(facts({ streamError: 'api_error', garbage: 'x' }), limits);
    assert.equal(both.kind === 'failed' && both.reason, 'claude reported an error: api_error');
  });

  // The runner caps the out doc it reads, so an oversized one never reaches the log.
  it('fails, retryably, with the reason when the runner did not read the out doc', () => {
    const ending = settleAttempt(
      facts({ outDoc: undefined, outDocUnread: 'it is larger than 1 MiB' }),
      limits,
    );
    assert.deepStrictEqual(ending, {
      kind: 'failed',
      retryable: true,
      reason: 'the out doc plan.md was not read: it is larger than 1 MiB',
    });
  });

  // A line or stderr past the runner's limit: another attempt may read less.
  it('fails, retryably, when the output passed a limit of the runner', () => {
    const exit = { kind: 'overflowed', what: 'a stream line passed 8 MiB' } as const;
    assert.deepStrictEqual(settleAttempt(facts({ exit }), limits), {
      kind: 'failed',
      retryable: true,
      reason: "the brewer's output passed a limit: a stream line passed 8 MiB",
    });
  });

  it('cancels an attempt the engine stopped within its limits', () => {
    assert.deepStrictEqual(settleAttempt(facts({ exit: { kind: 'stopped' } }), limits), {
      kind: 'cancelled',
    });
  });

  it('puts the denials before the budget: the environment is what to fix', () => {
    const ending = settleAttempt(
      facts({ exit: { kind: 'stopped' }, denials: 9, deniedTools: ['WebFetch'], turns: 101 }),
      limits,
    );
    assert.deepStrictEqual(ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: '9 permission denials, maxDenials is 5; denied: WebFetch',
    });
  });

  // claude's --max-turns is the only turn limit. The runner compares no count of its own
  // with maxTurns, whatever the count says after the result.
  it('does not fail a run for a count of turns past maxTurns', () => {
    assert.deepStrictEqual(settleAttempt(facts({ turns: 101 }), limits), succeeded);
    const resumable = { ...limits, resumable: true };
    assert.deepStrictEqual(
      settleAttempt(facts({ turns: 160, sessionStarted: true }), resumable),
      succeeded,
    );
  });

  it('cancels a stopped run whatever its count of turns says', () => {
    const stopped = facts({ exit: { kind: 'stopped' }, outDoc: undefined, turns: 101 });
    assert.deepStrictEqual(settleAttempt(stopped, limits), { kind: 'cancelled' });
    assert.deepStrictEqual(settleAttempt(stopped, { ...limits, resumable: true }), {
      kind: 'cancelled',
    });
  });

  describe('a run claude stopped at its maximum turns (ADR 0042, ADR 0175, ADR 0457)', () => {
    const reached = 'max_turns: Reached maximum number of turns (100)';
    const reason = `claude reported an error: ${reached}`;
    const stopped = facts({
      exit: { kind: 'exited', code: 1 },
      outDoc: undefined,
      streamError: reached,
      outOfTurns: true,
      turns: 100,
      sessionStarted: true,
    });

    // A fresh attempt would meet the same limit.
    it('fails not retryably when the driver cannot resume its session', () => {
      assert.deepStrictEqual(settleAttempt(stopped, limits), {
        kind: 'failed',
        retryable: false,
        reason,
      });
    });

    it('fails not retryably when claude started no session to resume', () => {
      const { sessionStarted: _, ...unstarted } = stopped;
      assert.deepStrictEqual(settleAttempt(unstarted, { ...limits, resumable: true }), {
        kind: 'failed',
        retryable: false,
        reason,
      });
    });

    // A retry that continues the session starts with the work done.
    it('fails retryably, marked, when claude started its session and the driver can resume it', () => {
      assert.deepStrictEqual(settleAttempt(stopped, { ...limits, resumable: true }), {
        kind: 'failed',
        retryable: true,
        reason,
        overran: 'turns',
      });
    });

    it('marks it whatever the count of turns the stream reached', () => {
      const ending = settleAttempt({ ...stopped, turns: 3 }, { ...limits, resumable: true });
      assert.equal(ending.kind === 'failed' && ending.overran, 'turns');
    });

    it('does not mark another stream error', () => {
      const other = { ...stopped, streamError: 'api_error: overloaded', outOfTurns: undefined };
      assert.deepStrictEqual(settleAttempt(other, { ...limits, resumable: true }), {
        kind: 'failed',
        retryable: true,
        reason: 'claude reported an error: api_error: overloaded',
      });
    });

    it('puts the denials before the stop at its maximum turns', () => {
      const ending = settleAttempt({ ...stopped, denials: 5 }, { ...limits, resumable: true });
      assert.equal(ending.kind, 'blocked');
    });
  });

  // The facts an agent's reader types: each ends the attempt whatever came after it.
  describe('a refused key, a refused model and a switched model (ADR 1600b)', () => {
    const asked = { model: 'opus', level: 'strong', agent: 'claude_sub' } as const;
    const below: Partial<AttemptFacts>[] = [
      {},
      { unresumed: 'No conversation found with session ID: 0f8fad5b-d9cb-469f-a165-708677289500' },
      { denials: 9, deniedTools: ['WebFetch'] },
      { exit: { kind: 'unstartable', reason: 'claude was not found' } },
      { exit: { kind: 'stopped' } },
      { exit: { kind: 'killed', signal: 'SIGTERM' } },
      { exit: { kind: 'overflowed', what: 'a stream line passed 8388608 bytes' } },
      { exit: { kind: 'exited', code: 1 }, streamError: 'api_error: rejected' },
      { exit: { kind: 'exited', code: 3 } },
      { garbage: 'x' },
      { outDocUnread: 'it is larger than 1 MiB' },
      { outDoc: undefined },
    ];
    /** Every rule below gives way to `fact`, which blocks on the environment. */
    const assertBlocksFirst = (fact: Partial<AttemptFacts>, summary: RegExp): void => {
      for (const also of below) {
        const ending = settleAttempt(facts({ asked, ...also, ...fact }), limits);
        const why = JSON.stringify(also);
        assert.ok(ending.kind === 'blocked', `${why}: ${JSON.stringify(ending)}`);
        assert.equal(ending.blockerKind, 'environment', why);
        assert.match(ending.summary, summary, why);
      }
    };

    it('blocks on a refused key before every rule below it', () => {
      assertBlocksFirst({ refusedKey: true }, /key/i);
    });

    it('blocks on a refused model before every rule below it', () => {
      assertBlocksFirst({ refusedModel: true }, /strong of claude_sub/);
    });

    it('blocks on a switched model before every rule below it', () => {
      assertBlocksFirst(
        { switchedModel: { ran: 'claude-sonnet-5-5' } },
        /strong of claude_sub asks for opus, but claude-sonnet-5-5 ran/,
      );
    });
  });

  describe('a stop at the turn limit an agent reports in words of its own', () => {
    const resumable = { ...limits, resumable: true };
    const spent = {
      exit: { kind: 'exited', code: 1 },
      outDoc: undefined,
      streamError: 'turn budget spent',
      outOfTurns: true,
      sessionStarted: true,
    } as const;

    it('is marked by the fact, whatever the words', () => {
      const ending = settleAttempt(facts(spent), resumable);
      assert.ok(ending.kind === 'failed', JSON.stringify(ending));
      assert.equal(ending.retryable, true);
      assert.equal(ending.overran, 'turns');
    });

    it('is not read from claude’s words without the fact', () => {
      const words = { ...spent, outOfTurns: undefined, streamError: 'max_turns: Reached' };
      const ending = settleAttempt(facts(words), resumable);
      assert.ok(ending.kind === 'failed', JSON.stringify(ending));
      assert.equal(ending.retryable, true);
      assert.equal(ending.overran, undefined);
    });
  });

  it('names every denied tool once, in the order first denied', () => {
    const denied = { denials: 6, deniedTools: ['Bash(npm test)', 'WebFetch', 'Edit'] };
    const ending = settleAttempt(facts({ exit: { kind: 'stopped' }, ...denied }), limits);
    assert.deepStrictEqual(ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: '6 permission denials, maxDenials is 5; denied: Bash(npm test), WebFetch, Edit',
    });
  });

  it('quotes a long denied tool name of several lines cut and on one line', () => {
    const name = `mcp__db__read\r\nstatus: done\u2028${'n'.repeat(500)}`;
    const denied = { denials: 6, deniedTools: [name, 'Edit'] };
    const ending = settleAttempt(facts({ exit: { kind: 'stopped' }, ...denied }), limits);
    // 200 characters of the name on one line, 27 of them before its run of n.
    const quoted = `mcp__db__read status: done ${'n'.repeat(173)}…`;
    assert.deepStrictEqual(ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: `6 permission denials, maxDenials is 5; denied: ${quoted}, Edit`,
    });
  });

  it('leaves a secret in a denied tool name out of the summary', () => {
    const made = ['ghp', 'a1B2'.repeat(9)].join('_');
    const denied = { denials: 6, deniedTools: [`Bash(echo ${made})`, 'Edit'] };
    const ending = settleAttempt(facts({ exit: { kind: 'stopped' }, ...denied }), limits);
    assert.equal(ending.kind, 'blocked');
    if (ending.kind !== 'blocked') return;
    assert.ok(!ending.summary.includes(made), 'the summary holds the secret');
    assert.match(ending.summary, /denied: .*looks like a secret.*, Edit$/);
  });

  it('applies no turn or denial limit the brewer does not set', () => {
    const unlimited = { outDoc: limits.outDoc };
    assert.deepStrictEqual(settleAttempt(facts({ turns: 900, denials: 90 }), unlimited), succeeded);
  });

  it('keeps a garbage line short in the reason', () => {
    const ending = settleAttempt(facts({ garbage: 'x'.repeat(10_000) }), limits);
    assert.equal(ending.kind, 'failed');
    assert.ok(ending.kind === 'failed' && ending.reason.length < 300, 'short reason');
  });

  it('quotes the first 120 characters of a garbage line as JSON', () => {
    const line = `\u001b[31m${'x'.repeat(200)}`;
    assert.deepStrictEqual(settleAttempt(facts({ garbage: line }), limits), {
      kind: 'failed',
      retryable: true,
      reason: `the event stream is not stream-json: "\\u001b[31m${'x'.repeat(115)}"`,
    });
  });

  it('routes a blocked out doc by its blocker kind', () => {
    const blocked = outDoc({
      status: 'blocked',
      summary: 'A test is wrong',
      blockerKind: 'findings',
    });
    assert.deepStrictEqual(settleAttempt(facts({ outDoc: blocked }), limits), {
      kind: 'blocked',
      blockerKind: 'findings',
      summary: 'A test is wrong',
    });
  });

  it("reads the out doc with the brewer's own schema", () => {
    const schema = outDocFrontmatter({ verdict: z.enum(['approve', 'changes']) });
    const review = outDoc({ status: 'done', summary: 'Looks right', verdict: 'approve' });
    const own = { ...limits, outDoc: { file: 'review.md', schema } };
    assert.deepStrictEqual(settleAttempt(facts({ outDoc: review }), own), {
      kind: 'succeeded',
      output: { status: 'done', summary: 'Looks right', assumptions: [], verdict: 'approve' },
    });
    assert.equal(settleAttempt(facts({ outDoc: review }), limits).kind, 'failed');
  });
});

describe("settleAttempt: a Taster's riskLeft past its limit (#889, ADR 0337)", () => {
  const schema = tastingOutDocOf(['diff/correctness']);
  const finding = {
    file: 'src/wait.ts',
    line: 13,
    severity: 'major',
    why: 'it never ends',
    introduced: true,
    confidence: 0.9,
  };
  const tasted = (verdict: string, findings: readonly unknown[]) =>
    outDoc({
      status: 'done',
      summary: 'Tasted',
      verdict,
      findings,
      riskLeft: ['r'.repeat(MAX_RISK_LEFT + 1)],
    });

  it("a riskLeft line over its limit leaves the review's findings standing", () => {
    const minor = { ...finding, severity: 'minor' };
    const ending = settleAttempt(facts({ outDoc: tasted('approve', [minor]) }), {
      outDoc: { file: 'taste.md', schema },
    });
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
    const report = ending.kind === 'succeeded' ? tastingOf(ending.output) : undefined;
    assert.deepEqual(report?.findings, [minor]);
    assert.equal(report?.riskLeft?.[0]?.length, MAX_RISK_LEFT);
  });

  it('a routed Taster whose findings the change introduced are all minor succeeds, with its findings kept and no round (#1414, ADR 0354)', () => {
    const minor = { ...finding, severity: 'minor' };
    const other = { ...minor, line: 40, why: 'the name is long' };
    const approved = outDoc({
      status: 'done',
      summary: 'Two nits',
      verdict: 'approve',
      findings: [minor, other],
    });
    const ending = settleAttempt(facts({ outDoc: approved }), {
      outDoc: { file: 'taste.md', schema },
      blocking: true,
    });
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
    const report = ending.kind === 'succeeded' ? tastingOf(ending.output) : undefined;
    assert.deepEqual(report?.findings, [minor, other]);
  });

  it('a routed Taster with one major and two minor findings is blocked, all three sent back (#1414, ADR 0354): regression test', () => {
    const major = finding;
    const minor = { ...finding, severity: 'minor', line: 20, why: 'the name is long' };
    const more = { ...minor, line: 40, why: 'the comment is stale' };
    const asked = outDoc({
      status: 'done',
      summary: 'One defect',
      verdict: 'changes',
      findings: [minor, major, more],
    });
    const ending = settleAttempt(facts({ outDoc: asked }), {
      outDoc: { file: 'taste.md', schema },
      blocking: true,
    });
    assert.deepEqual(ending, {
      kind: 'blocked',
      blockerKind: 'findings',
      summary: 'the Taster asks for changes: One defect',
      findings: [minor, major, more],
    });
  });

  it('a routed Taster that approves with only a minor finding that was there before the change succeeds, with the finding kept and no round (#1434)', () => {
    const before = { ...finding, severity: 'minor', introduced: false, confidence: 0.5 };
    const approved = outDoc({
      status: 'done',
      summary: 'One old nit',
      verdict: 'approve',
      findings: [before],
    });
    const ending = settleAttempt(facts({ outDoc: approved }), {
      outDoc: { file: 'taste.md', schema },
      blocking: true,
    });
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
    const report = ending.kind === 'succeeded' ? tastingOf(ending.output) : undefined;
    assert.deepEqual(report?.findings, [before]);
  });

  it('a routed Taster that approves with a minor finding the change introduced and one that was there before succeeds, with both kept and no round (#1434)', () => {
    const made = { ...finding, severity: 'minor', line: 20, why: 'the name is long' };
    const before = { ...finding, severity: 'minor', introduced: false, confidence: 0.5 };
    const approved = outDoc({
      status: 'done',
      summary: 'Two nits',
      verdict: 'approve',
      findings: [made, before],
    });
    const ending = settleAttempt(facts({ outDoc: approved }), {
      outDoc: { file: 'taste.md', schema },
      blocking: true,
    });
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
    const report = ending.kind === 'succeeded' ? tastingOf(ending.output) : undefined;
    assert.deepEqual(report?.findings, [made, before]);
  });

  it('a routed Taster that asks for changes with a finding that was there before the change is blocked, every finding sent back, the old one too (#1434): regression test', () => {
    const major = finding;
    const before = { ...finding, severity: 'minor', line: 20, introduced: false, confidence: 0.5 };
    const asked = outDoc({
      status: 'done',
      summary: 'One defect and an old nit',
      verdict: 'changes',
      findings: [major, before],
    });
    const ending = settleAttempt(facts({ outDoc: asked }), {
      outDoc: { file: 'taste.md', schema },
      blocking: true,
    });
    assert.deepEqual(ending, {
      kind: 'blocked',
      blockerKind: 'findings',
      summary: 'the Taster asks for changes: One defect and an old nit',
      findings: [major, before],
    });
  });

  it("a riskLeft line over its limit leaves a blocking step's findings holding it up", () => {
    const ending = settleAttempt(facts({ outDoc: tasted('changes', [finding]) }), {
      outDoc: { file: 'taste.md', schema },
      blocking: true,
    });
    assert.deepEqual(ending, {
      kind: 'blocked',
      blockerKind: 'findings',
      summary: 'the Taster asks for changes: Tasted',
      findings: [finding],
    });
  });
});

describe('settleAttempt: a brewer that produces commits (ADR 0074)', () => {
  const start = 'c0ffee0'.padEnd(40, '1');
  const committing: AttemptLimits = { ...limits, commitsSince: start };
  const counted = (count: number): CommitsSeen => ({ kind: 'counted', count });

  it('succeeds on a done out doc with a commit after the start', () => {
    assert.deepStrictEqual(settleAttempt(facts({ commits: counted(2) }), committing), succeeded);
  });

  it('blocks on a divergence when the out doc says done but nothing was committed (#196)', () => {
    assert.deepStrictEqual(settleAttempt(facts({ commits: counted(0) }), committing), {
      kind: 'blocked',
      blockerKind: 'divergence',
      summary: 'the out doc says done, but the brewer made no commit since c0ffee0: Planned',
    });
  });

  it('fails, retryably, when the brewer rewrote the commit its worktree started at', () => {
    assert.deepStrictEqual(settleAttempt(facts({ commits: { kind: 'rewritten' } }), committing), {
      kind: 'failed',
      retryable: true,
      reason: 'the brewer rewrote c0ffee0, the commit its worktree started at',
    });
  });

  it('blocks on the environment when git could not count the commits, or nothing counted them', () => {
    const uncounted = { kind: 'uncounted', reason: 'git exited with 128' } as const;
    assert.deepStrictEqual(settleAttempt(facts({ commits: uncounted }), committing), {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: 'the commits since c0ffee0 were not counted: git exited with 128',
    });
    assert.deepStrictEqual(settleAttempt(facts(), committing), {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: 'the commits since c0ffee0 were not counted: the runner did not count them',
    });
  });

  it('reads an out doc that is not done as before, with or without commits', () => {
    const failedDoc = outDoc({ status: 'failed', summary: 'No way through' });
    for (const commits of [counted(0), counted(1), undefined]) {
      const seen = commits === undefined ? {} : { commits };
      assert.deepStrictEqual(settleAttempt(facts({ outDoc: failedDoc, ...seen }), committing), {
        kind: 'failed',
        retryable: true,
        reason: 'the brewer failed: No way through',
      });
    }
  });

  it('puts every earlier rule first: a crash fails as a crash, whatever was committed', () => {
    const crashed = facts({ exit: { kind: 'exited', code: 3 }, commits: counted(0) });
    assert.deepStrictEqual(settleAttempt(crashed, committing), {
      kind: 'failed',
      retryable: true,
      reason: 'the brewer process exited with code 3',
    });
  });

  it('counts no commit for a brewer that does not produce them', () => {
    assert.deepStrictEqual(settleAttempt(facts({ commits: counted(0) }), limits), succeeded);
  });
});

describe('settleAttempt: a done with no commit after a findings route (#1181, ADR 0074)', () => {
  const start = 'c0ffee0'.padEnd(40, '1');
  const noCommit = (more: Partial<AttemptLimits> = {}): AttemptLimits => ({
    ...limits,
    commitsSince: start,
    ...more,
  });
  const nothing = { kind: 'counted', count: 0 } as const;
  const diverged = {
    kind: 'blocked',
    blockerKind: 'divergence',
    summary: 'the out doc says done, but the brewer made no commit since c0ffee0: Dismissed',
  };
  const route = (...findings: { step?: string; file?: string; line?: number }[]) => ({
    findingsRoute: { from: 'security', findings },
  });
  const dismissal = (more: Record<string, unknown> = {}) => ({
    disposition: 'dismissed',
    why: 'src/wait.ts:12 is the order’s own cap',
    ...more,
  });
  const dismissing = (...dispositions: Record<string, unknown>[]) =>
    outDoc({ status: 'done', summary: 'Dismissed', dispositions });
  const settle = (doc: string, more: Partial<AttemptLimits>, commits: CommitsSeen = nothing) =>
    settleAttempt(facts({ outDoc: doc, commits }), noCommit(more));

  it('succeeds when its out doc dismisses the one finding of its route input, with the out doc as its output', () => {
    const doc = dismissing(dismissal({ file: 'src/wait.ts', line: 12 }));
    const ending = settle(doc, route({ file: 'src/wait.ts', line: 12 }));
    assert.deepEqual(ending, {
      kind: 'succeeded',
      output: {
        status: 'done',
        summary: 'Dismissed',
        assumptions: [],
        dispositions: [dismissal({ file: 'src/wait.ts', line: 12 })],
      },
    });
  });

  it('succeeds when it marks a finding pre-existing, and when it dismisses one and marks another', () => {
    const doc = dismissing(dismissal({ file: 'src/a.ts', line: 1 }), {
      disposition: 'pre-existing',
      why: 'src/b.ts:2 reads so on main',
      file: 'src/b.ts',
      line: 2,
    });
    const findings = [
      { file: 'src/a.ts', line: 1 },
      { file: 'src/b.ts', line: 2 },
    ];
    assert.equal(settle(doc, route(...findings)).kind, 'succeeded');
    const marked = dismissing({
      disposition: 'pre-existing',
      why: 'src/b.ts:2 reads so on main',
      file: 'src/b.ts',
      line: 2,
    });
    assert.equal(settle(marked, route({ file: 'src/b.ts', line: 2 })).kind, 'succeeded');
  });

  it('succeeds for a finding about the change as a whole, which has no file, when its disposition has none', () => {
    const ending = settle(dismissing(dismissal()), route({}));
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });

  it('succeeds with no commit for a failing check its brewer judged not this change’s, which is no divergence (#1177)', () => {
    const judged = {
      disposition: 'not-this-changes',
      why: 'test/unit/mash.test.ts used 5.15 s of CPU, over its 5 s budget',
    };
    const ending = settle(dismissing(judged), route({}));
    assert.deepEqual(ending, {
      kind: 'succeeded',
      output: { status: 'done', summary: 'Dismissed', assumptions: [], dispositions: [judged] },
    });
  });

  it('is still a divergence when its not-this-changes disposition has no finding at its place (#1177)', () => {
    const judged = {
      disposition: 'not-this-changes',
      why: 'test/unit/mash.test.ts used 5.15 s of CPU, over its 5 s budget',
    };
    assert.deepEqual(settle(dismissing(judged), route({ file: 'src/a.ts', line: 1 })), diverged);
  });

  it('succeeds for a finding another step of the group found, when its disposition names that step', () => {
    const doc = dismissing(
      dismissal({ file: 'src/a.ts', line: 1 }),
      dismissal({ step: 'acceptance', file: 'src/b.ts', line: 2 }),
    );
    const ending = settle(
      doc,
      route({ file: 'src/a.ts', line: 1 }, { step: 'acceptance', file: 'src/b.ts', line: 2 }),
    );
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });

  describe('a route with more findings than an out doc holds dispositions (#1755)', () => {
    /** `count` findings of the route, each at a place of its own. */
    const placed = (count: number) =>
      Array.from({ length: count }, (_, at) => ({ file: `src/f${at + 1}.ts`, line: at + 1 }));

    it('succeeds for a route of 101 findings when its out doc dismisses 100 of them, the most it holds', () => {
      const found = placed(101);
      const doc = dismissing(...found.slice(0, 100).map((place) => dismissal(place)));
      const ending = settle(doc, route(...found));
      assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
    });

    it('regression test: succeeds for a route of 100 findings dismissed by 100 dispositions', () => {
      const found = placed(100);
      const doc = dismissing(...found.map((place) => dismissal(place)));
      assert.equal(settle(doc, route(...found)).kind, 'succeeded');
    });

    it('regression test: stays blocked on a divergence when one of the first 100 findings of a route of 101 has no disposition', () => {
      const found = placed(101);
      const doc = dismissing(...found.slice(0, 99).map((place) => dismissal(place)));
      assert.deepEqual(settle(doc, route(...found)), diverged);
    });
  });

  it('counts a disposition that names the routing step as one of its own findings', () => {
    const doc = dismissing(dismissal({ step: 'security', file: 'src/a.ts', line: 1 }));
    assert.equal(settle(doc, route({ file: 'src/a.ts', line: 1 })).kind, 'succeeded');
  });

  it('regression test: succeeds with a dismissal and a commit, as it does for any done with one', () => {
    const doc = dismissing(dismissal({ file: 'src/a.ts', line: 1 }));
    const ending = settle(doc, route({ file: 'src/a.ts', line: 1 }), { kind: 'counted', count: 1 });
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });

  it('regression test: stays blocked on a divergence when one finding has no disposition', () => {
    const doc = dismissing(dismissal({ file: 'src/a.ts', line: 1 }));
    const ending = settle(doc, route({ file: 'src/a.ts', line: 1 }, { file: 'src/b.ts', line: 2 }));
    assert.deepEqual(ending, diverged);
  });

  it('regression test: stays blocked on a divergence when a finding is marked fixed, since nothing was committed', () => {
    const doc = dismissing({ disposition: 'fixed', file: 'src/a.ts', line: 1 });
    assert.deepEqual(settle(doc, route({ file: 'src/a.ts', line: 1 })), diverged);
  });

  it('regression test: stays blocked on a divergence when one of two findings is fixed and the other dismissed', () => {
    const doc = dismissing(
      { disposition: 'fixed', file: 'src/a.ts', line: 1 },
      dismissal({ file: 'src/b.ts', line: 2 }),
    );
    const ending = settle(doc, route({ file: 'src/a.ts', line: 1 }, { file: 'src/b.ts', line: 2 }));
    assert.deepEqual(ending, diverged);
  });

  it('answers each finding with one disposition: two findings at one place need two', () => {
    const findings = [
      { file: 'src/a.ts', line: 1 },
      { file: 'src/a.ts', line: 1 },
    ];
    const once = dismissing(dismissal({ file: 'src/a.ts', line: 1 }));
    assert.deepEqual(settle(once, route(...findings)), diverged);
    const twice = dismissing(
      dismissal({ file: 'src/a.ts', line: 1 }),
      dismissal({ file: 'src/a.ts', line: 1, why: 'src/a.ts:1 is covered by test/a.test.ts' }),
    );
    assert.equal(settle(twice, route(...findings)).kind, 'succeeded');
  });

  it('regression test: stays blocked on a divergence when the disposition is at another place than the finding', () => {
    const elsewhere = dismissing(dismissal({ file: 'src/a.ts', line: 2 }));
    assert.deepEqual(settle(elsewhere, route({ file: 'src/a.ts', line: 1 })), diverged);
    const otherFile = dismissing(dismissal({ file: 'src/b.ts', line: 1 }));
    assert.deepEqual(settle(otherFile, route({ file: 'src/a.ts', line: 1 })), diverged);
  });

  it('regression test: stays blocked on a divergence when the disposition names another step than the one that found it', () => {
    const doc = dismissing(dismissal({ step: 'acceptance', file: 'src/a.ts', line: 1 }));
    assert.deepEqual(settle(doc, route({ file: 'src/a.ts', line: 1 })), diverged);
    const named = dismissing(dismissal({ file: 'src/a.ts', line: 1 }));
    const group = route({ step: 'acceptance', file: 'src/a.ts', line: 1 });
    assert.deepEqual(settle(named, group), diverged);
  });

  it('regression test: stays blocked on a divergence when a done with no commit lists no disposition', () => {
    const doc = outDoc({ status: 'done', summary: 'Dismissed' });
    assert.deepEqual(settle(doc, route({ file: 'src/a.ts', line: 1 })), diverged);
  });

  it('regression test: stays blocked on a divergence when its route input holds no finding, whatever it dismisses', () => {
    const doc = dismissing(dismissal({ file: 'src/a.ts', line: 1 }));
    assert.deepEqual(settle(doc, route()), diverged);
  });

  it('regression test: stays blocked on a divergence when no findings route brought it back, whatever it dismisses', () => {
    const doc = dismissing(dismissal({ file: 'src/a.ts', line: 1 }));
    assert.deepEqual(settle(doc, {}), diverged);
  });

  it('regression test: blocks on the environment when the commits were not counted, though every finding is dismissed', () => {
    const doc = dismissing(dismissal({ file: 'src/a.ts', line: 1 }));
    const uncounted = { kind: 'uncounted', reason: 'git exited with 128' } as const;
    assert.deepEqual(settle(doc, route({ file: 'src/a.ts', line: 1 }), uncounted), {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: 'the commits since c0ffee0 were not counted: git exited with 128',
    });
  });

  it('regression test: fails retryably when the brewer rewrote its start, though every finding is dismissed', () => {
    const doc = dismissing(dismissal({ file: 'src/a.ts', line: 1 }));
    const rewritten = { kind: 'rewritten' } as const;
    assert.deepEqual(settle(doc, route({ file: 'src/a.ts', line: 1 }), rewritten), {
      kind: 'failed',
      retryable: true,
      reason: 'the brewer rewrote c0ffee0, the commit its worktree started at',
    });
  });

  it('regression test: still ends a blocked out doc as blocked, with every finding dismissed', () => {
    const doc = outDoc({
      status: 'blocked',
      summary: 'Cannot say',
      blockerKind: 'findings',
      dispositions: [dismissal({ file: 'src/a.ts', line: 1 })],
    });
    assert.deepEqual(settle(doc, route({ file: 'src/a.ts', line: 1 })), {
      kind: 'blocked',
      blockerKind: 'findings',
      summary: 'Cannot say',
    });
  });
});

describe('scannedEnding: the secret scan of a done attempt with commits (ADR 0187)', () => {
  const success: Ending = { kind: 'succeeded', output: succeeded.output };
  const start = 'c0ffee0'.padEnd(40, '1');
  const commit = (n: number) => String(n).repeat(40);
  const finding = (n: number, place = `test/keys${n}.test.ts`, kind = 'GitHub token') => ({
    commit: commit(n),
    place,
    kind,
  });
  const scanned = (...findings: ReturnType<typeof finding>[]) =>
    ({ kind: 'scanned', findings }) as const;

  it('keeps the success when the scan found nothing', () => {
    assert.deepStrictEqual(scannedEnding(success, scanned(), start), success);
  });

  it('fails retryably on a finding, naming its commit by 12 characters, its kind and its place, and marks it for the retry', () => {
    assert.deepStrictEqual(scannedEnding(success, scanned(finding(1)), start), {
      kind: 'failed',
      retryable: true,
      reason:
        "the attempt's commits hold what looks like a secret, or what the scan cannot read: commit 111111111111, GitHub token in test/keys1.test.ts",
      secrets: true,
    });
  });

  it('names the first three findings and counts the rest', () => {
    const ending = scannedEnding(
      success,
      scanned(
        finding(1),
        finding(2, 'message', 'AWS access key id'),
        finding(3),
        finding(4),
        finding(5),
      ),
      start,
    );
    assert.equal(
      ending.kind === 'failed' ? ending.reason : '',
      "the attempt's commits hold what looks like a secret, or what the scan cannot read: commit 111111111111, GitHub token in test/keys1.test.ts; commit 222222222222, AWS access key id in message; commit 333333333333, GitHub token in test/keys3.test.ts; and 2 more",
    );
  });

  it('counts a single finding past the three it names, and names three without a count', () => {
    const reasonOf = (count: number) => {
      const findings = Array.from({ length: count }, (_, n) => finding(n + 1));
      const ending = scannedEnding(success, scanned(...findings), start);
      return ending.kind === 'failed' ? ending.reason : '';
    };
    assert.match(reasonOf(4), /GitHub token in test\/keys3\.test\.ts; and 1 more$/);
    assert.match(reasonOf(3), /GitHub token in test\/keys3\.test\.ts$/);
  });

  it('gives a reason that does not itself look like a secret, so the status comment and the retry show it (ADR 0088)', () => {
    const kinds = [
      'GitHub token',
      'credential assignment',
      'long hexadecimal string',
      'binary file',
    ];
    const ending = scannedEnding(
      success,
      scanned(...kinds.map((kind, n) => finding(n + 1, `src/f${n}.ts`, kind))),
      start,
    );
    assert.equal(ending.kind, 'failed');
    assert.deepStrictEqual(
      findSecrets(ending.kind === 'failed' ? ending.reason : '', () => false),
      [],
    );
  });

  it('blocks on the environment when git could not scan the commits', () => {
    const unscanned = { kind: 'unscanned', reason: 'git log failed: fatal: bad object' } as const;
    assert.deepStrictEqual(scannedEnding(success, unscanned, start), {
      kind: 'blocked',
      blockerKind: 'environment',
      summary:
        'the commits since c0ffee0 were not scanned for secrets: git log failed: fatal: bad object',
    });
  });

  it('leaves an ending that is no success as it is', () => {
    const failed = { kind: 'failed', retryable: true, reason: 'the brewer failed: x' } as const;
    assert.deepStrictEqual(scannedEnding(failed, scanned(finding(1)), start), failed);
  });
});
