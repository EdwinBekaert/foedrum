// The corners of the facts an agent's reader types: the names a model goes by, a refused key
// claude names in a result, a helper agent's refused model, and what settleAttempt says of a fact
// that comes with less than a plan's.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isAskedModel } from '../../src/brewers/claude/model.ts';
import { readClaudeStream, type StreamAsk } from '../../src/brewers/claude-stream.ts';
import { type AttemptFacts, settleAttempt } from '../../src/engine/brewer-runner.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { StepOutcome } from '../../src/schemas/step-outcome.ts';
import {
  assistantLine,
  initLine,
  modelLine,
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
      'anthropic.claude-opus-4-1-20250805-v1',
      'claude-opus-4-1@20250805',
    ]) {
      assert.equal(isAskedModel('claude-opus-4-1', {}, ran), true, ran);
      assert.equal(isAskedModel('claude-opus-4', {}, ran), false, ran);
    }
    assert.equal(isAskedModel('claude-3-5-haiku-latest', {}, 'claude-3-5-haiku-20241022'), true);
  });

  it('reads every dot of a gateway’s dotted version as a dash', () => {
    assert.equal(isAskedModel('claude-opus-4-1-2', {}, 'gateway/claude-opus-4.1.2'), true);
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

  it('is the fact when whitespace leads the result', () => {
    const facts = factsOf([resultLine({ is_error: true, result: `\n  ${said}` })]);
    assert.equal(facts.refusedKey, true);
    assert.equal(facts.environment, undefined);
  });

  it('is not read from a result that only mentions it', () => {
    const result = resultLine({ is_error: true, result: `It printed: ${said}` });
    assert.equal(factsOf([initLine(['Read']), result]).refusedKey, undefined);
  });
});

describe('a failed login call that did not end the run', () => {
  const reply = assistantLine('msg_1', [{ type: 'text', text: 'working' }]);
  const failedCall = (parent: string | null) =>
    assistantLine('msg_2', [{ type: 'text', text: 'API Error: 401' }], {
      error: 'authentication_failed',
      parent_tool_use_id: parent,
    });

  it('is no refused key of the run, and no environment, when a helper agent’s call failed', () => {
    const overloaded = resultLine({ is_error: true, terminal_reason: 'api_error' });
    for (const lines of [
      [initLine(['Read']), reply, failedCall('t1'), overloaded],
      [initLine(['Read']), failedCall('t1')],
    ]) {
      const facts = factsOf(lines);
      assert.equal(facts.refusedKey, undefined);
      assert.equal(facts.environment, undefined);
    }
  });

  it('is no refused key when the run’s result is a success after it', () => {
    const lines = [initLine(['Read']), reply, failedCall(null), reply, resultLine()];
    assert.equal(factsOf(lines).refusedKey, undefined);
  });
});

describe('a failed call the run got past', () => {
  const working = [{ type: 'text', text: 'working' }];
  const reply = assistantLine('msg_2', working);
  const failedCall = (error: string, text = 'API Error', more: Record<string, unknown> = {}) =>
    assistantLine('msg_1', [{ type: 'text', text }], { error, ...more });
  const credit = 'Credit balance is too low';
  const failed = {
    refusedKey: failedCall('authentication_failed'),
    refusedModel: failedCall('model_not_found'),
    outOfTokens: failedCall('billing_error', credit),
  };
  const facts = ['refusedKey', 'refusedModel', 'outOfTokens'] as const;
  const maxTurns = resultLine({ is_error: true, terminal_reason: 'max_turns' });

  it('decides nothing once the model replied again, whatever ends the run', () => {
    const weekly = resultLine({
      is_error: true,
      result: "You've hit your weekly limit · resets Mon 12:00am",
    });
    for (const fact of facts) {
      const seen = factsOf([initLine(['Read']), failed[fact], reply, maxTurns]);
      assert.equal(seen[fact], undefined, fact);
      assert.equal(seen.outOfTurns, true, fact);
      const limited = factsOf([initLine(['Read']), failed[fact], reply, weekly]);
      assert.equal(limited.outOfTokens?.kind, 'window', fact);
    }
  });

  it('decides nothing once the run’s result is a success', () => {
    for (const fact of facts) {
      const seen = factsOf([initLine(['Read']), failed[fact], resultLine()]);
      assert.equal(seen[fact], undefined, fact);
    }
  });

  it('still decides after a helper agent’s reply or a message claude made up', () => {
    const helper = assistantLine('msg_2', working, { parent_tool_use_id: 't1' });
    const madeUp = modelLine('msg_2', '<synthetic>');
    for (const fact of facts) {
      for (const other of [helper, madeUp]) {
        const seen = factsOf([initLine(['Read']), failed[fact], other]);
        assert.notEqual(seen[fact], undefined, fact);
      }
    }
  });

  it('leaves a run on another model after a refused one to say which ran', () => {
    const other = modelLine('msg_2', 'claude-sonnet-5-5');
    const seen = factsOf([initLine(['Read']), failed.refusedModel, other], { model: 'opus' });
    assert.equal(seen.refusedModel, undefined);
    assert.deepEqual(seen.switchedModel, { ran: 'claude-sonnet-5-5' });
  });
});

describe('a low credit balance claude reports before the model replied', () => {
  const credit = 'Credit balance is too low';
  const call = (more: Record<string, unknown> = {}) =>
    assistantLine('msg_1', [{ type: 'text', text: credit }], { error: 'billing_error', ...more });

  it('is out of tokens, recorded on the end, and no environment', () => {
    for (const said of [credit, 'API Error']) {
      const result = resultLine({ is_error: true, terminal_reason: 'api_error', result: said });
      const facts = factsOf([initLine(['Read']), call(), result]);
      assert.equal(facts.environment, undefined, said);
      const ending = settled(facts);
      assert.ok(ending.kind === 'blocked', JSON.stringify(ending));
      assert.deepEqual(ending.outOfTokens, { kind: 'credit' }, said);
      assert.match(ending.summary, /credit balance is too low/, said);
    }
  });

  it('is not read from a helper agent’s failed call', () => {
    const facts = factsOf([initLine(['Read']), call({ parent_tool_use_id: 't1' })]);
    assert.equal(facts.outOfTokens, undefined);
    assert.equal(facts.environment, undefined);
  });
});

describe('a default model named by a cloud resource or a gateway', () => {
  const names = [
    'arn:aws:bedrock:us-east-2:1:inference-profile/us.anthropic.claude-opus-4-1-20250805-v1:0',
    'anthropic/claude-opus-4.1',
  ];

  it('is the model id inside it, however claude reports it', () => {
    for (const named of names) {
      const env = { ANTHROPIC_DEFAULT_OPUS_MODEL: named };
      for (const ran of ['claude-opus-4-1', 'claude-opus-4-1-20250805', named]) {
        assert.equal(isAskedModel('opus', env, ran), true, `${named}: ${ran}`);
      }
      assert.equal(isAskedModel('opus', env, 'claude-opus-4-5'), false, named);
    }
  });
});

describe('a secret that starts just before the cut of claude’s text', () => {
  const key = ['ghp', 'A1b2'.repeat(9)].join('_');
  const said = (before: number) => `${'x'.repeat(before)} ${key}`;
  const leftOut = '[left out: a text that looks like a secret]';

  it('is read whole in the error of a result', () => {
    const result = resultLine({ is_error: true, terminal_reason: 'api_error', result: said(180) });
    assert.equal(factsOf([initLine(['Read']), result]).streamError, leftOut);
  });

  it('is read whole in what is said before the session, lost or not', () => {
    const result = resultLine({ is_error: true, result: said(190) });
    assert.equal(factsOf([result], { resumes: true }).unresumed, leftOut);
    assert.equal(
      factsOf([result]).environment,
      `claude ended before the session started: ${leftOut}`,
    );
  });

  it('is read whole in a failure before the model replied', () => {
    const failed = assistantLine('msg_1', [{ type: 'text', text: said(137) }], {
      error: 'billing_error',
    });
    assert.equal(
      factsOf([initLine(['Read']), failed]).environment,
      `claude failed before the model replied: ${leftOut}`,
    );
  });
});

describe('the mark of a lost session', () => {
  it('is true or left out', () => {
    const failed = { kind: 'failed', retryable: true, reason: 'gone' };
    assert.equal(StepOutcome.safeParse({ ...failed, lostSession: true }).success, true);
    const refused = StepOutcome.safeParse({ ...failed, lostSession: false });
    assert.deepEqual(
      refused.error?.issues.map(({ path }) => path),
      [['lostSession']],
    );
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
