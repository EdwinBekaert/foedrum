// What the `claude` of a helper printed with `--output-format json`: one result.

import { parseJson } from '../../formats/json.ts';
import { ClaudeResult, ClaudeResultReceipt } from '../../schemas/claude-stream.ts';
import type { Usage } from '../../schemas/events.ts';
import { sessionUsage } from './stream.ts';

export interface HelperResult {
  /** Whether the result says the session failed. */
  failed: boolean;
  /** Its answer, or what it said of the failure. */
  text: string;
  /** What the session took, when the result says so. */
  usage?: Usage;
}

/** The result `stdout` holds; undefined when it holds none. */
export const helperResult = (stdout: string): HelperResult | undefined => {
  const result = ClaudeResult.safeParse(parseJson(stdout));
  if (!result.success) return undefined;
  const { is_error, errors, result: said } = result.data;
  const { modelUsage } = ClaudeResultReceipt.parse(result.data);
  return {
    failed: is_error,
    text: (said ?? errors?.[0] ?? '').trim(),
    ...(modelUsage === undefined ? {} : { usage: sessionUsage(modelUsage) }),
  };
};
