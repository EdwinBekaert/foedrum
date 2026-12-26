// The corners of the facts an agent's reader types: the names a model goes by, a refused key
// claude names in a result, a helper agent's refused model, and what settleAttempt says of a fact
// that comes with less than a plan's.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isAskedModel } from '../../src/brewers/claude/model.ts';
import { readClaudeStream, type StreamAsk } from '../../src/brewers/claude-stream.ts';
import { type AttemptFacts, settleAttempt } from '../../src/engine/brewer-runner.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import {
  assistantLine,
  initLine,
  resultLine,
  streamSession,
} from '../helpers/claude-stream-lines.ts';

const asked: StreamAsk = { sessionId: streamSession(1), tools: ['Read'] };

const factsOf = (lines: readonly string[], more: Partial<StreamAsk> = {}) => {
  const reader = readClaudeStream({ ...asked, ...more }, new Date(0));
  for (const line of lines) reader.read(line, new Date(0));
  return reader.facts();
};

const settled = (more: Partial<AttemptFacts>) =>
  settleAttempt(
    {
      exit: { kind: 'exited', code: 1 },
      outDoc: undefined,
      denials: 0,
      deniedTools: [],
      turns: 0,
      ...more,
    },
    { outDoc: { file: 'plan.md', schema: OutDocFrontmatter } },
  );

describe('the names a model goes by', () => {
  it('holds no model to the aliases that leave the family to claude', () => {
    for (const alias of ['default', 'best', 'best[1m]']) {
      assert.equal(isAskedModel(alias, {}, 'claude-haiku-5-5'), true, alias);
    }
  });

  it('takes opusplan as either of its two families, and no third', () => {
    assert.equal(isAskedModel('opusplan', {}, 'claude-opus-5-5'), true);
    assert.equal(isAskedModel('opusplan', {}, 'claude-sonnet-5-5'), true);
    assert.equal(isAskedModel('opusplan', {}, 'claude-haiku-5-5'), false);
  });

  it('reads a full id through a provider’s prefix and version, a date after @ and latest', () => {
    for (const ran of [
      'us.anthropic.claude-opus-4-1-20250805-v1:0',
      'anthropic.claude-opus-4-1-20250805-v1:0',
      'claude-opus-4-1@20250805',
    ]) {
      assert.equal(isAskedModel('claude-opus-4-1', {}, ran), true, ran);
      assert.equal(isAskedModel('claude-opus-4', {}, ran), false, ran);
    }
    assert.equal(isAskedModel('claude-3-5-haiku-latest', {}, 'claude-3-5-haiku-20241022'), true);
  });

  it('takes a named default that is no claude id as that name or any model of the family', () => {
    const env = { ANTHROPIC_DEFAULT_OPUS_MODEL: 'team-deployment' };
    assert.equal(isAskedModel('opus', env, 'team-deployment'), true);
    assert.equal(isAskedModel('opus', env, 'claude-opus-5-5'), true);
    assert.equal(isAskedModel('opus', env, 'claude-sonnet-5-5'), false);
  });
});

describe('a refused key claude names in its result', () => {
  const said = 'Invalid API key · Fix external API key';

  it('is the fact after the session started, and before it, with no text of it elsewhere', () => {
    const result = resultLine({ is_error: true, terminal_reason: 'api_error', result: said });
    assert.equal(factsOf([initLine(['Read']), result]).refusedKey, true);
    for (const resumes of [false, true]) {
      const facts = factsOf([result], { resumes });
      assert.equal(facts.refusedKey, true);
      assert.equal(facts.environment, undefined);
      assert.equal(facts.unresumed, undefined);
    }
  });

  it('is not read from a result that only mentions it', () => {
    const result = resultLine({ is_error: true, result: `It printed: ${said}` });
    assert.equal(factsOf([initLine(['Read']), result]).refusedKey, undefined);
  });
});

describe('a helper agent’s model_not_found', () => {
  it('is no refused model of the run', () => {
    const lines = [
      initLine(['Read']),
      assistantLine('msg_1', [{ type: 'text', text: 'working' }]),
      assistantLine('msg_sub', [], { error: 'model_not_found', parent_tool_use_id: 't1' }),
    ];
    assert.equal(factsOf(lines).refusedModel, undefined);
  });
});

describe('a switched model of a run whose plan names no level', () => {
  it('names the model that ran', () => {
    const ending = settled({ switchedModel: { ran: 'claude-sonnet-5-5' } });
    assert.ok(ending.kind === 'blocked', JSON.stringify(ending));
    assert.match(ending.summary, /asks for another model, but claude-sonnet-5-5 ran/);
  });
});

describe('which of two facts a blocked end says', () => {
  const summaryOf = (facts: Partial<AttemptFacts>): string => {
    const ending = settled(facts);
    assert.ok(ending.kind === 'blocked', JSON.stringify(ending));
    return ending.summary;
  };
  const environment = { environment: 'no init' };
  const promptTooLong = { promptTooLong: { step: 'crop', chars: 9, inputs: [] } };
  const refusedModel = { refusedModel: true } as const;
  const switchedModel = { switchedModel: { ran: 'claude-sonnet-5-5' } };
  const outOfTokens = { outOfTokens: { kind: 'credit' } } as const;

  it('puts a refused key before the session, the prompt, the model and the limit', () => {
    const all = [environment, promptTooLong, refusedModel, switchedModel, outOfTokens];
    for (const lower of all) {
      assert.match(summaryOf({ ...lower, refusedKey: true }), /login key was refused/);
    }
  });

  it('puts the session and the prompt before the model', () => {
    for (const model of [refusedModel, switchedModel]) {
      assert.match(summaryOf({ ...model, ...environment }), /did not set up the session/);
      assert.match(summaryOf({ ...model, ...promptTooLong }), /too long/);
    }
  });

  it('puts a refused model before a switched one, and either before a limit', () => {
    assert.match(summaryOf({ ...switchedModel, ...refusedModel }), /refused the model/);
    assert.match(summaryOf({ ...outOfTokens, ...refusedModel }), /refused the model/);
    assert.match(summaryOf({ ...outOfTokens, ...switchedModel }), /claude-sonnet-5-5 ran/);
  });
});

describe('a limit an agent says holds for some models', () => {
  it('has that name kept on one line', () => {
    const ending = settled({ outOfTokens: { kind: 'credit', models: 'big\nones' } });
    assert.ok(ending.kind === 'blocked', JSON.stringify(ending));
    assert.deepEqual(ending.outOfTokens, { kind: 'credit', models: 'big ones' });
  });
});
