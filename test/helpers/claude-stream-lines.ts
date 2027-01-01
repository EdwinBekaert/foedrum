// Synthetic lines of claude's stream-json output, in the shape of the captured streams under
// test/fixtures/claude-stream/: the tests of the stream reader build a run from them.

/** The id of the `n`th session a test names. */
export const streamSession = (n: number): string =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/**
 * The init line of session `sessionId`, with `tools` available, on the login `apiKeySource` names
 * (the subscription's, `none`, by default).
 */
export const initLine = (
  tools: string[] = ['Read', 'Write', 'Bash'],
  sessionId: string = streamSession(1),
  apiKeySource: string = 'none',
): string =>
  JSON.stringify({
    type: 'system',
    subtype: 'init',
    session_id: sessionId,
    tools,
    mcp_servers: [],
    model: 'claude-haiku-5-5',
    permissionMode: 'dontAsk',
    slash_commands: [],
    skills: [],
    claude_code_version: '2.1.301',
    apiKeySource,
  });

/** A message of the main thread, by its message id, with `content`; `more` adds to the line. */
export const assistantLine = (
  id: string,
  content: unknown[],
  more: Record<string, unknown> = {},
): string =>
  JSON.stringify({
    type: 'assistant',
    message: { id, role: 'assistant', content },
    parent_tool_use_id: null,
    session_id: streamSession(1),
    ...more,
  });

/** A message that names `model` as the one that wrote it; `more` adds to the line. */
export const modelLine = (id: string, model: string, more: Record<string, unknown> = {}): string =>
  assistantLine(id, [], {
    message: { id, role: 'assistant', model, content: [{ type: 'text', text: 'working' }] },
    ...more,
  });

/** A tool call, as the content of a message. */
export const toolUse = (id: string, name: string, input: Record<string, unknown>) => ({
  type: 'tool_use',
  id,
  name,
  input,
});

/** The answer to the tool call `id`, a failed one when `isError`. */
export const toolResultLine = (id: string, isError = false): string =>
  JSON.stringify({
    type: 'user',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: id, content: 'ok', is_error: isError }],
    },
    parent_tool_use_id: null,
    session_id: streamSession(1),
  });

/** A tool call and its answer, a failed one when `isError`. */
export const calls = (
  id: string,
  name: string,
  input: Record<string, unknown>,
  isError = false,
): string[] => [assistantLine(`m-${id}`, [toolUse(id, name, input)]), toolResultLine(id, isError)];

/** A shell command and its answer. */
export const ran = (id: string, command: string, isError = false): string[] =>
  calls(id, 'Bash', { command }, isError);

/** The result line that ends a run, one turn by default; `more` adds to it or replaces a field. */
export const resultLine = (more: Record<string, unknown> = {}): string =>
  JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: false,
    num_turns: 1,
    session_id: streamSession(1),
    usage: {
      input_tokens: 3,
      output_tokens: 4,
      cache_read_input_tokens: 5,
      cache_creation_input_tokens: 6,
    },
    ...more,
  });
