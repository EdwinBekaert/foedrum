// What of a review's session is claude's: the flag that sets the shape of its answer, and what its
// stream shows it did. Pure.

import {
  ClaudeAssistant,
  ClaudeDenial,
  ClaudeToolResult,
  ClaudeToolUse,
  ClaudeUser,
} from '../../schemas/claude-stream.ts';
import { z } from '../../schemas/zod.ts';
import { type ClaudeCall, claudeArgs } from './command.ts';

/** The arguments of a review's `claude`, whose answer has the shape of the JSON schema `answer`. */
export const claudeReviewArgs = (call: ClaudeCall, answer: string): string[] => [
  ...claudeArgs(call),
  '--json-schema',
  answer,
];

const Init = z.looseObject({
  type: z.literal('system'),
  subtype: z.literal('init'),
  cwd: z.string(),
});
/** A denial, whether or not it names its tool: only the call it refused is read. */
const Denied = ClaudeDenial.omit({ tool_name: true });
const Ended = z.looseObject({
  type: z.literal('result'),
  permission_denials: z.array(z.looseObject({ tool_use_id: z.string() })),
});

/** The events of a stream, a line each; a line that is no JSON is passed over. */
export const eventsOf = (stream: string): unknown[] =>
  stream.split('\n').flatMap((line) => {
    try {
      return [JSON.parse(line) as unknown];
    } catch {
      return [];
    }
  });

/**
 * What a session's `stream-json` shows it did: the files it read, relative to the working copy its
 * `init` line names, and the commands it ran. A read that failed read nothing; a command that was
 * refused did not run, and one that failed did.
 */
export const shownBy = (stream: string): { read: Set<string>; ran: Set<string> } => {
  let cwd = '';
  const uses: z.infer<typeof ClaudeToolUse>[] = [];
  const answered = new Set<string>();
  const failed = new Set<string>();
  const denied = new Set<string>();
  for (const event of eventsOf(stream)) {
    const init = Init.safeParse(event);
    if (init.success) cwd = init.data.cwd;
    for (const block of ClaudeAssistant.safeParse(event).data?.message.content ?? []) {
      const use = ClaudeToolUse.safeParse(block);
      if (use.success) uses.push(use.data);
    }
    const content = ClaudeUser.safeParse(event).data?.message.content;
    for (const block of Array.isArray(content) ? content : []) {
      const result = ClaudeToolResult.safeParse(block);
      if (!result.success) continue;
      answered.add(result.data.tool_use_id);
      if (result.data.is_error === true) failed.add(result.data.tool_use_id);
    }
    const refused = Denied.safeParse(event).data?.tool_use_id;
    if (refused !== undefined) denied.add(refused);
    for (const each of Ended.safeParse(event).data?.permission_denials ?? []) {
      denied.add(each.tool_use_id);
    }
  }
  const read = new Set<string>();
  const ran = new Set<string>();
  for (const { id, name, input } of uses) {
    if (!answered.has(id) || denied.has(id)) continue;
    const { file_path: path, command } = input;
    if (name === 'Bash' && typeof command === 'string') ran.add(command.trim());
    if (name === 'Read' && typeof path === 'string' && !failed.has(id)) {
      // A Windows path never gets here: a review runs only where there is an OS sandbox.
      if (path.startsWith(`${cwd}/`)) read.add(path.slice(cwd.length + 1));
    }
  }
  return { read, ran };
};
