// What claude's agent object answers when asked whether it can serve a model, from facts alone, and
// what it says it cannot do.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Remembered, ServeFacts } from '../../src/brewers/agent.ts';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import { OPUS_LIMIT, WEEKLY_LIMIT } from '../helpers/agent-checks.ts';

const facts = (over: Partial<ServeFacts> = {}): ServeFacts => ({
  version: { exitCode: 0, output: '2.1.310 (Claude Code)\n' },
  login: { exitCode: 0, output: '' },
  remembered: [],
  ...over,
});
const opusLimit: Remembered = { at: '2026-12-08T10:15:00.000Z', outOfTokens: OPUS_LIMIT };

describe("claude's canServe", () => {
  it('says yes when the login could not be checked and no remembered reason holds for the model', () => {
    for (const exitCode of [null, 2]) {
      const login = { exitCode, output: 'no answer\n' };
      assert.deepEqual(
        claudeAgent.canServe('sonnet', facts({ login, remembered: [opusLimit] })),
        { serves: true },
        String(exitCode),
      );
    }
  });

  it('says yes for an agent with a login of its own when no remembered reason holds for the model', () => {
    const known = facts({ login: undefined, remembered: [opusLimit] });
    assert.deepEqual(claudeAgent.canServe('sonnet', known), { serves: true });
  });

  it('after an Opus limit says no for opus, with the reset, and yes for sonnet', () => {
    const known = facts({ remembered: [opusLimit] });
    for (const model of ['opus', 'claude-opus-5-6']) {
      const answer = claudeAgent.canServe(model, known);
      assert.equal(answer.serves, false, model);
      assert.match(answer.serves ? '' : answer.why, /Mon 12:00am/);
    }
    assert.deepEqual(claudeAgent.canServe('sonnet', known), { serves: true });
  });

  it('says no for every model after a refused key', () => {
    const known = facts({ remembered: [{ at: opusLimit.at, refusedKey: true }] });
    for (const model of ['opus', 'sonnet']) {
      const answer = claudeAgent.canServe(model, known);
      assert.equal(answer.serves, false, model);
      assert.match(answer.serves ? '' : answer.why, /\bkey\b/i);
    }
  });

  it('says no for every model after a limit on every model, with the reset', () => {
    const known = facts({ remembered: [{ at: opusLimit.at, outOfTokens: WEEKLY_LIMIT }] });
    for (const model of ['opus', 'sonnet']) {
      const answer = claudeAgent.canServe(model, known);
      assert.equal(answer.serves, false, model);
      assert.match(answer.serves ? '' : answer.why, /Mon 12:00am/);
    }
  });

  it('says no when claude auth status exits 1', () => {
    const known = facts({ login: { exitCode: 1, output: '' } });
    assert.equal(claudeAgent.canServe('sonnet', known).serves, false);
  });

  it('says no when claude is not installed', () => {
    const known = facts({ version: undefined, login: undefined });
    assert.equal(claudeAgent.canServe('sonnet', known).serves, false);
  });
});

/** Whether one entry of claude's cannot holds every one of `words`. */
const saysCannot = (...words: RegExp[]): void => {
  const entries = claudeAgent.cannot().map(({ what }) => what);
  assert.ok(
    entries.some((entry) => words.every((word) => word.test(entry))),
    `${words.join(' ')} in ${JSON.stringify(entries)}`,
  );
};

describe("claude's cannot", () => {
  it("says it cannot list a login's models or tell the tokens left, and not that a message cannot wake it", () => {
    saysCannot(/\blist\b/, /\bmodels\b/, /\blogin\b/);
    saysCannot(/\btokens\b/, /\bleft\b/);
    const entries = claudeAgent.cannot().map(({ what }) => what);
    assert.deepEqual(
      entries.filter((entry) => /\b(woken|wake)\b|next turn/.test(entry)),
      [],
    );
  });

  it("says a 5-hour limit is not seen, so doctor and serve's start may say it can serve while that limit holds", () => {
    saysCannot(/5-hour/, /\bdoctor\b/, /\bserve\b/);
  });

  it('says the model is not checked in a session with the engineer, nor for a helper agent on another model than its step', () => {
    saysCannot(/\bmodel\b/, /session with the engineer/);
    saysCannot(/\bmodel\b/, /\bhelper\b/);
  });
});
