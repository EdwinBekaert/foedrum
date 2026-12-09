// The schemas of the events of `claude --output-format stream-json`: a regression test of
// what each accepts and refuses, parsed from synthetic events. They are loose objects, so a field
// claude adds passes; the near misses are the literals and the fields the runner reads.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ClaudeAssistant,
  ClaudeDenial,
  ClaudeEvent,
  ClaudeInit,
  ClaudeResult,
  ClaudeResultReceipt,
  ClaudeToolResult,
  ClaudeToolUse,
  ClaudeUser,
} from '../../src/schemas/claude-stream.ts';
import { type Refused, refusesAt } from '../helpers/schema-refusals.ts';

/** The event without `key`, for the near miss of a field gone missing. */
const without = (event: Record<string, unknown>, key: string): Record<string, unknown> => {
  const { [key]: _gone, ...rest } = event;
  return rest;
};

const init = {
  type: 'system',
  subtype: 'init',
  session_id: 's1',
  model: 'claude-sonnet-5-5',
  permissionMode: 'default',
  tools: ['Read', 'Edit'],
  mcp_servers: [{ name: 'files', status: 'connected' }],
  skills: [],
  slash_commands: ['compact'],
  claude_code_version: '2.1.0',
};

describe('ClaudeInit', () => {
  it('accepts an init event, and keeps a field claude added', () => {
    assert.deepEqual(ClaudeInit.parse({ ...init, cwd: '/work' }), { ...init, cwd: '/work' });
  });

  // claude still names its login in the init; nothing reads it, so it is neither required nor checked.
  it('keeps an apiKeySource claude sent, of any kind, as a field it added', () => {
    for (const apiKeySource of ['none', 'apiKeyHelper', 7]) {
      assert.deepEqual(ClaudeInit.parse({ ...init, apiKeySource }), { ...init, apiKeySource });
    }
  });

  it('accepts skills and slash commands of any kind', () => {
    const parsed = ClaudeInit.parse({ ...init, skills: ['a', { name: 'b' }], slash_commands: [1] });
    assert.deepEqual(parsed.skills, ['a', { name: 'b' }]);
  });

  refusesAt(ClaudeInit, [
    ['a type that is not system', { ...init, type: 'assistant' }, ['type']],
    ['a subtype that is not init', { ...init, subtype: 'permission_denied' }, ['subtype']],
    ['a tool list holding a non-string', { ...init, tools: ['Read', 7] }, ['tools', 1]],
    [
      'an mcp server without a name',
      { ...init, mcp_servers: [{ status: 'connected' }] },
      ['mcp_servers', 0, 'name'],
    ],
    ['a session id that is no string', { ...init, session_id: 7 }, ['session_id']],
    ...(
      [
        'session_id',
        'model',
        'permissionMode',
        'tools',
        'mcp_servers',
        'skills',
        'slash_commands',
        'claude_code_version',
      ] as const
    ).map((key): Refused => [`a missing ${key}`, without(init, key), [key]]),
  ]);
});

describe('ClaudeEvent', () => {
  it('accepts any object with a type, and keeps its other fields', () => {
    assert.deepEqual(ClaudeEvent.parse({ type: 'rate_limit_event', info: { x: 1 } }), {
      type: 'rate_limit_event',
      info: { x: 1 },
    });
  });

  refusesAt(ClaudeEvent, [
    ['an object without a type', { subtype: 'init' }, ['type']],
    ['a type that is no string', { type: 7 }, ['type']],
    ['a list', ['assistant'], []],
    ['null', null, []],
  ]);
});

describe('ClaudeToolUse', () => {
  const toolUse = { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls' } };

  it('accepts a tool call', () => {
    assert.deepEqual(ClaudeToolUse.parse(toolUse), toolUse);
  });

  it('accepts a call with an empty input', () => {
    assert.deepEqual(ClaudeToolUse.parse({ ...toolUse, input: {} }).input, {});
  });

  refusesAt(ClaudeToolUse, [
    ['a block that is no tool call', { ...toolUse, type: 'text' }, ['type']],
    ['a missing id', without(toolUse, 'id'), ['id']],
    ['a missing name', without(toolUse, 'name'), ['name']],
    ['a missing input', without(toolUse, 'input'), ['input']],
    ['an input that is a string', { ...toolUse, input: 'ls' }, ['input']],
    ['an input that is a list', { ...toolUse, input: ['ls'] }, ['input']],
  ]);
});

describe('ClaudeToolResult', () => {
  const result = { type: 'tool_result', tool_use_id: 'toolu_1' };

  it('accepts a result without is_error', () => {
    assert.deepEqual(ClaudeToolResult.parse(result), result);
  });

  it('accepts a result with is_error true', () => {
    assert.equal(ClaudeToolResult.parse({ ...result, is_error: true }).is_error, true);
  });

  refusesAt(ClaudeToolResult, [
    ['a block that is no tool result', { ...result, type: 'tool_use' }, ['type']],
    ['a missing tool_use_id', { type: 'tool_result' }, ['tool_use_id']],
    ['an is_error that is a string', { ...result, is_error: 'true' }, ['is_error']],
  ]);
});

describe('ClaudeAssistant', () => {
  const assistant = {
    type: 'assistant',
    message: { id: 'msg_1', content: [{ type: 'text', text: 'hi' }], role: 'assistant' },
  };

  it('accepts a message, and keeps the fields claude added', () => {
    assert.deepEqual(ClaudeAssistant.parse(assistant), assistant);
  });

  it('accepts a subagent message, with the id of the call that started it', () => {
    assert.equal(
      ClaudeAssistant.parse({ ...assistant, parent_tool_use_id: 'toolu_1' }).parent_tool_use_id,
      'toolu_1',
    );
  });

  it('accepts a null parent_tool_use_id', () => {
    assert.equal(
      ClaudeAssistant.parse({ ...assistant, parent_tool_use_id: null }).error,
      undefined,
    );
  });

  it('accepts a message claude made up for a failed call, with its error', () => {
    assert.equal(ClaudeAssistant.parse({ ...assistant, error: 'rate_limit' }).error, 'rate_limit');
  });

  it('accepts a message without content blocks', () => {
    const empty = { ...assistant, message: { id: 'msg_1', content: [] } };
    assert.deepEqual(ClaudeAssistant.parse(empty).message.content, []);
  });

  refusesAt(ClaudeAssistant, [
    ['a type that is not assistant', { ...assistant, type: 'user' }, ['type']],
    ['a missing message', without(assistant, 'message'), ['message']],
    ['a message without an id', { ...assistant, message: { content: [] } }, ['message', 'id']],
    [
      'a message without content',
      { ...assistant, message: { id: 'msg_1' } },
      ['message', 'content'],
    ],
    [
      'content that is a string',
      { ...assistant, message: { id: 'msg_1', content: 'hi' } },
      ['message', 'content'],
    ],
    [
      'a block without a type',
      { ...assistant, message: { id: 'msg_1', content: [{ text: 'hi' }] } },
      ['message', 'content', 0, 'type'],
    ],
    ['an error that is a number', { ...assistant, error: 429 }, ['error']],
    [
      'a parent_tool_use_id that is a number',
      { ...assistant, parent_tool_use_id: 7 },
      ['parent_tool_use_id'],
    ],
  ]);
});

describe('ClaudeUser', () => {
  const user = {
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1' }] },
  };

  it('accepts a message of blocks', () => {
    assert.deepEqual(ClaudeUser.parse(user), user);
  });

  it('accepts a message of plain text', () => {
    const text = { type: 'user', message: { content: 'hello' } };
    assert.deepEqual(ClaudeUser.parse(text), text);
  });

  // Content is a list of blocks or a string, so a bad block or kind fails the union as a whole.
  refusesAt(ClaudeUser, [
    ['a type that is not user', { ...user, type: 'assistant' }, ['type']],
    ['a missing message', without(user, 'message'), ['message']],
    ['a message without content', { ...user, message: {} }, ['message', 'content']],
    ['content that is a number', { ...user, message: { content: 7 } }, ['message', 'content']],
    [
      'a block without a type',
      { ...user, message: { content: [{ tool_use_id: 'x' }] } },
      ['message', 'content'],
    ],
  ]);
});

describe('ClaudeDenial', () => {
  const denial = {
    type: 'system',
    subtype: 'permission_denied',
    tool_name: 'Bash',
    tool_use_id: 'toolu_1',
  };

  it('accepts a denial with the id of the denied call', () => {
    assert.deepEqual(ClaudeDenial.parse(denial), denial);
  });

  it('accepts a denial without a tool_use_id, and leaves it out', () => {
    assert.equal(ClaudeDenial.parse(without(denial, 'tool_use_id')).tool_use_id, undefined);
  });

  it('accepts a denial whose tool_use_id cannot be read, and leaves it out, so it still counts', () => {
    const parsed = ClaudeDenial.parse({ ...denial, tool_use_id: 7 });
    assert.equal(parsed.tool_use_id, undefined);
    assert.equal(parsed.tool_name, 'Bash');
  });

  refusesAt(ClaudeDenial, [
    ['a subtype that is not permission_denied', { ...denial, subtype: 'init' }, ['subtype']],
    ['a type that is not system', { ...denial, type: 'result' }, ['type']],
    ['a missing tool_name', without(denial, 'tool_name'), ['tool_name']],
    ['a tool_name that is no string', { ...denial, tool_name: 7 }, ['tool_name']],
  ]);
});

describe('ClaudeResult', () => {
  const result = { type: 'result', subtype: 'success', is_error: false };
  const usage = {
    input_tokens: 10,
    output_tokens: 20,
    cache_read_input_tokens: 30,
    cache_creation_input_tokens: 40,
  };

  it('accepts a result of its required fields, and keeps the fields claude added', () => {
    assert.deepEqual(ClaudeResult.parse({ ...result, session_id: 's1' }), {
      ...result,
      session_id: 's1',
    });
  });

  it('accepts a result with every optional field', () => {
    const full = {
      ...result,
      is_error: true,
      subtype: 'error_max_turns',
      num_turns: 3,
      terminal_reason: 'max_turns',
      errors: ['one', 'two'],
      result: 'done',
      usage,
    };
    assert.deepEqual(ClaudeResult.parse(full), full);
  });

  it('accepts usage with a field claude added', () => {
    const parsed = ClaudeResult.parse({ ...result, usage: { ...usage, service_tier: 'standard' } });
    assert.equal(parsed.usage?.output_tokens, 20);
  });

  it('accepts zero turns and zero tokens', () => {
    const zero = { ...result, num_turns: 0, usage: { ...usage, input_tokens: 0 } };
    assert.equal(ClaudeResult.parse(zero).num_turns, 0);
  });

  refusesAt(ClaudeResult, [
    ['a type that is not result', { ...result, type: 'assistant' }, ['type']],
    ['a missing subtype', without(result, 'subtype'), ['subtype']],
    ['a missing is_error', without(result, 'is_error'), ['is_error']],
    ['an is_error that is a string', { ...result, is_error: 'false' }, ['is_error']],
    ['negative turns', { ...result, num_turns: -1 }, ['num_turns']],
    ['fractional turns', { ...result, num_turns: 1.5 }, ['num_turns']],
    ['errors holding a non-string', { ...result, errors: ['one', 2] }, ['errors', 1]],
    ['a result that is a number', { ...result, result: 7 }, ['result']],
    [
      'usage with negative tokens',
      { ...result, usage: { ...usage, output_tokens: -1 } },
      ['usage', 'output_tokens'],
    ],
    [
      'usage with fractional tokens',
      { ...result, usage: { ...usage, input_tokens: 0.5 } },
      ['usage', 'input_tokens'],
    ],
    [
      'usage without cache_read_input_tokens',
      { ...result, usage: without(usage, 'cache_read_input_tokens') },
      ['usage', 'cache_read_input_tokens'],
    ],
    [
      'usage without cache_creation_input_tokens',
      { ...result, usage: without(usage, 'cache_creation_input_tokens') },
      ['usage', 'cache_creation_input_tokens'],
    ],
  ]);
});

describe('ClaudeResultReceipt', () => {
  const modelUsage = {
    'claude-sonnet-5-5': {
      inputTokens: 1,
      outputTokens: 2,
      cacheReadInputTokens: 3,
      cacheCreationInputTokens: 4,
    },
  };
  const receipt = { duration_ms: 1500, duration_api_ms: 1200, modelUsage };

  it('accepts a receipt, and keeps the fields claude added', () => {
    assert.deepEqual(ClaudeResultReceipt.parse({ ...receipt, total_cost_usd: 1.5 }), {
      ...receipt,
      total_cost_usd: 1.5,
    });
  });

  it('accepts a result with none of its fields', () => {
    const parsed = ClaudeResultReceipt.parse({});
    assert.equal(parsed.duration_ms, undefined);
    assert.equal(parsed.duration_api_ms, undefined);
    assert.equal(parsed.modelUsage, undefined);
  });

  it('accepts zero milliseconds', () => {
    assert.equal(ClaudeResultReceipt.parse({ duration_ms: 0 }).duration_ms, 0);
  });

  // A field that cannot be read is left out, never an error: the receipt never fails the result.
  const unreadable: [
    string,
    Record<string, unknown>,
    'duration_ms' | 'duration_api_ms' | 'modelUsage',
  ][] = [
    ['negative milliseconds', { ...receipt, duration_ms: -1 }, 'duration_ms'],
    ['fractional milliseconds', { ...receipt, duration_ms: 1.5 }, 'duration_ms'],
    ['milliseconds as a string', { ...receipt, duration_ms: '1500' }, 'duration_ms'],
    ['negative api milliseconds', { ...receipt, duration_api_ms: -1 }, 'duration_api_ms'],
    ['api milliseconds as a string', { ...receipt, duration_api_ms: 'x' }, 'duration_api_ms'],
    ['model usage that is a list', { ...receipt, modelUsage: [] }, 'modelUsage'],
    [
      'a model whose name is blank',
      { ...receipt, modelUsage: { ' ': modelUsage['claude-sonnet-5-5'] } },
      'modelUsage',
    ],
    [
      'a model with negative tokens',
      {
        ...receipt,
        modelUsage: { m: { ...modelUsage['claude-sonnet-5-5'], inputTokens: -1 } },
      },
      'modelUsage',
    ],
    [
      'a model without cache tokens',
      {
        ...receipt,
        modelUsage: {
          m: { inputTokens: 1, outputTokens: 2, cacheReadInputTokens: 3 },
        },
      },
      'modelUsage',
    ],
  ];
  for (const [name, value, field] of unreadable) {
    it(`leaves a field out for ${name}, and keeps the others`, () => {
      const parsed = ClaudeResultReceipt.parse(value);
      assert.equal(parsed[field], undefined);
      const others = (['duration_ms', 'duration_api_ms', 'modelUsage'] as const).filter(
        (key) => key !== field,
      );
      for (const key of others) {
        assert.deepEqual(parsed[key], (receipt as Record<string, unknown>)[key]);
      }
    });
  }

  refusesAt(ClaudeResultReceipt, [
    ['a list', [receipt], []],
    ['null', null, []],
    ['a string', 'result', []],
  ]);
});
