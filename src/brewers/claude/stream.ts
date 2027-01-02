// Reading claude's stream-json: one stdout line at a time, the init check first, then the facts
// settleAttempt decides on and the progress the stall watchdog reads. Pure: the runner hands it each
// line with the time it came. The rules are docs/design/recipes/how-a-brewer-runs.md's.

import { isAbsolute, relative, resolve, sep } from 'node:path';
import { AGENT_TEXT, agentText, cut, type Denials, noteDenial } from '../../engine/agent-facts.ts';
import type { AttemptFacts } from '../../engine/brewer-runner.ts';
import type { AttemptProgress } from '../../engine/supervisor.ts';
import { addUsage, minusUsage, NO_USAGE } from '../../engine/usage.ts';
import { findSecrets } from '../../formats/secrets.ts';
import {
  ClaudeAssistant,
  ClaudeDenial,
  ClaudeEvent,
  ClaudeRateLimit,
  ClaudeResult,
  ClaudeResultReceipt,
  ClaudeToolResult,
  ClaudeToolUse,
  ClaudeUser,
} from '../../schemas/claude-stream.ts';
import {
  MOST_REFUSED,
  type OutOfTokens,
  type Receipt,
  type RunRecord,
  type Usage,
} from '../../schemas/events.ts';
import { runRecorder } from '../run-record.ts';
import { type AskedSession, checkInit, type SessionFacts } from './init.ts';
import { isAskedModel } from './model.ts';

/** What the runner asked for, and when it stops the attempt itself. */
export interface StreamAsk extends AskedSession {
  /** Stops the attempt at the denial that reaches it. */
  maxDenials?: number | undefined;
  /** Whether claude resumes the session rather than start it. */
  resumes?: boolean | undefined;
  /**
   * For a run that resumes: the tokens the earlier runs of its session recorded, which the
   * result's `modelUsage` covers too.
   */
  earlier?: Usage | undefined;
  /** The attempt's worktree, which a file path shown for display is made relative to. */
  worktree?: string | undefined;
  /** The model the run asked for, which each main-thread message's is held to. */
  model?: string | undefined;
  /** The run's variables, which can name what a model alias stands for. */
  env?: Readonly<Record<string, string | undefined>> | undefined;
}

/** What the stream showed, for settleAttempt. Its turns are the main thread's messages. */
export type StreamFacts = Pick<
  AttemptFacts,
  | 'environment'
  | 'unresumed'
  | 'streamError'
  | 'outOfTokens'
  | 'refusedKey'
  | 'refusedModel'
  | 'switchedModel'
  | 'outOfTurns'
  | 'garbage'
  | 'denials'
  | 'deniedTools'
  | 'turns'
> & {
  /** The session claude set up, once its init matched what was asked. */
  session?: SessionFacts;
  /** The result's tokens. */
  usage?: Usage;
  /** Whether the API refused the prompt before the model replied, for being too long. */
  promptRefusedAsTooLong?: true;
  /** How many lines came, empty ones included. */
  lines: number;
};

export interface StreamReader {
  /** Reads one stdout line that came at `now`; `stop` when the runner must stop the attempt. */
  read(line: string, now: Date): 'go' | 'stop';
  facts(): StreamFacts;
  /** What the attempt took so far: complete once the result was read. */
  receipt(): Receipt;
  /** What the run did so far; left out by a reader that keeps none. */
  record?(): RunRecord | undefined;
  /** For the stall watchdog: when the last line of the stream came, and the live line's fields. */
  progress(): AttemptProgress;
}

/** The tools that write a file. */
const WRITERS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const SHELLS = new Set(['Bash', 'PowerShell']);
/** The most models a receipt names: a run uses one or two. */
const MOST_MODELS = 10;
/** A word of a command's prefix: plain, and short. */
const PLAIN_WORD = /^[A-Za-z0-9._-]{1,32}$/;

/**
 * The first one or two words of a shell command, as far as they are plain words, without any that
 * looks like a secret; none when its first word is not plain. The command is
 * model output: only its start is read, and nothing else of it is kept.
 */
const prefixOf = (command: string): string | undefined => {
  const words: string[] = [];
  for (const word of command.trimStart().slice(0, 80).split(/\s+/, 2)) {
    if (!PLAIN_WORD.test(word)) break;
    words.push(word);
  }
  for (; words.length > 0; words.pop()) {
    const prefix = words.join(' ');
    if (findSecrets(prefix, () => false).length === 0) return prefix;
  }
  return undefined;
};

/** A tool family with its count and, under `key`, the command prefixes seen of it. */
export type Family<K extends string> = { tool: string; count: number } & Record<K, string[]>;

/** One more call of the family `name` names, in the order first seen, with its prefix kept once. */
const tally = <K extends string>(
  list: Family<K>[],
  key: K,
  name: string,
  prefix: string | undefined,
): void => {
  const tool = name.trim() === '' ? 'unnamed' : cut(name);
  const family = list.find((each) => each.tool === tool);
  if (family === undefined) {
    list.push({ tool, count: 1, [key]: prefix === undefined ? [] : [prefix] } as Family<K>);
    return;
  }
  family.count += 1;
  const prefixes = family[key];
  if (prefix !== undefined && !prefixes.includes(prefix) && prefixes.length < MOST_REFUSED) {
    prefixes.push(prefix);
  }
};

/** The input key that holds the path a file tool works on. */
const PATH_KEYS = new Map([
  ['Read', 'file_path'],
  ['Edit', 'file_path'],
  ['Write', 'file_path'],
  ['MultiEdit', 'file_path'],
  ['NotebookEdit', 'notebook_path'],
]);

/**
 * A file tool's path relative to the worktree with `/` separators; none when it leaves it (a lexical
 * test, no file is read).
 */
const inTree = (file: string, worktree: string): string | undefined => {
  const shown = relative(worktree, resolve(worktree, file));
  const segments = shown.split(sep);
  if (segments[0] === '..' || isAbsolute(shown)) return undefined;
  return segments.join('/') || '.';
};

/**
 * The one word the live line shows of a file tool's path: the path in the worktree, `outside` when
 * it leaves it, or `(left out)` when it holds a secret.
 */
const pathWord = (file: string, worktree: string): string => {
  const word = inTree(file, worktree);
  if (word === undefined) return 'outside';
  return findSecrets(word, () => false).length === 0 ? word : '(left out)';
};

/** The latest tool call as the live line shows it: its name and, for some tools, one safe word. */
const shownCall = (
  name: string,
  input: Record<string, unknown>,
  prefix: string | undefined,
  worktree: string | undefined,
): { name: string; word?: string } => {
  const key = PATH_KEYS.get(name);
  const file = key === undefined ? undefined : input[key];
  const word =
    typeof file === 'string' && worktree !== undefined ? pathWord(file, worktree) : prefix;
  return word === undefined ? { name } : { name, word };
};

/**
 * Errors of a failed call before the first reply that the next attempt would meet again: the
 * environment. A rate limit, an overloaded or failing server, or an unknown error may pass.
 */
const LASTING = new Set([
  'authentication_failed',
  'billing_error',
  'invalid_request',
  'model_not_found',
]);

/** What the API says when it refuses a prompt for its size, at the start of its text. */
const TOO_LONG = /^prompt is too long/i;

/**
 * A run-out weekly window, only in the forms Claude Code's error reference gives: the whole text,
 * one line, such as `You've hit your weekly limit · resets Mon 12:00am`. The 5-hour window is not
 * read: it is an ordinary error.
 */
const USAGE_LIMIT = /^You've hit your (weekly|Opus|Sonnet) limit · resets (\S.*)$/;

/** The names a `rate_limit_event` gives the window of each limit. */
const WINDOWS = new Map([
  ['weekly', ['seven_day', 'seven_day_overage_included']],
  ['Opus', ['seven_day_opus']],
  ['Sonnet', ['seven_day_sonnet']],
]);

/** `seconds` since the epoch as a timestamp; none for one no date can hold. */
const momentOf = (seconds: number): string | undefined => {
  const moment = new Date(seconds * 1000);
  // A year past 9999 is written in a form the events do not take.
  const year = moment.getUTCFullYear();
  return year >= 1970 && year <= 9999 ? moment.toISOString() : undefined;
};

/** `rejected` holds the reset of each window that refused a call, by the name its event gave it. */
const usageLimitIn = (
  text: string,
  rejected: ReadonlyMap<string | undefined, string>,
): OutOfTokens | undefined => {
  const found = USAGE_LIMIT.exec(text.trim());
  if (found === null) return undefined;
  // The pattern only matches one of the three limits and a reset.
  const [, limit = '', resets = ''] = found;
  // An Opus or a Sonnet limit holds for that model family only.
  const holds = limit === 'weekly' ? {} : { models: limit.toLowerCase() };
  // An event that names no window goes with the limit the text names.
  const resetsAt = [...(WINDOWS.get(limit) ?? []), undefined]
    .map((name) => rejected.get(name))
    .find((each) => each !== undefined);
  return {
    kind: 'window',
    limit,
    resets: agentText(resets),
    ...(resetsAt === undefined ? {} : { resetsAt }),
    ...holds,
  };
};

/**
 * A login key the provider refused, as an error result starts with it. What follows may quote a
 * part of the key, so the reader keeps none of the text.
 */
const REFUSED_KEY = /^invalid api key\b/i;

/** What `read` finds first in an error result's `result` or one of its `errors`. */
const foundIn = <T>(result: ClaudeResult, read: (text: string) => T | undefined): T | undefined =>
  [result.result ?? '', ...(result.errors ?? [])].map(read).find((it) => it !== undefined);

/**
 * A spend limit, only in the forms the error reference gives: the whole text, one line,
 * one of the documented limits, then nothing or ` · ` and how to raise it, which varies with the
 * plan. A rest that names a reset is a plan window, which comes back by itself: not this.
 */
const SPEND_LIMIT =
  /^You've hit your (monthly spend limit|individual spend limit|org's monthly spend limit|channel's monthly spend limit|team's shared budget|individual usage limit)(?: · (\S.*))?$/;
const CREDIT = 'Credit balance is too low';

const spendLimitIn = (text: string): OutOfTokens | undefined => {
  const trimmed = text.trim();
  if (trimmed === CREDIT) return { kind: 'credit' };
  const found = SPEND_LIMIT.exec(trimmed);
  if (found === null || found[2]?.includes('resets')) return undefined;
  // The pattern only matches one of the documented limits.
  const [, limit = ''] = found;
  return { kind: 'spend', limit };
};

/** The tokens of every model in what a result says a session used. */
export const sessionUsage = (models: NonNullable<ClaudeResultReceipt['modelUsage']>): Usage =>
  Object.values(models).reduce(
    (sum, used) =>
      addUsage(sum, {
        inputTokens: used.inputTokens,
        outputTokens: used.outputTokens,
        cacheReadTokens: used.cacheReadInputTokens,
        cacheWriteTokens: used.cacheCreationInputTokens,
      }),
    NO_USAGE,
  );

/** A result's terminal reason, or its subtype when it has none. */
const whyOf = (result: ClaudeResult): string => result.terminal_reason ?? result.subtype;

/** Why a result reported an error: its terminal reason, then what it said. */
const errorOf = (result: ClaudeResult): string => {
  const why = whyOf(result);
  const said = result.errors?.[0] ?? result.result;
  return agentText(said === undefined || said === '' ? why : `${why}: ${said}`);
};

/** The text of a message claude made up for a failed call. */
const textOf = (content: readonly { type: string; text?: unknown }[]): string =>
  content
    .map((block) => (block.type === 'text' && typeof block.text === 'string' ? block.text : ''))
    .join(' ')
    .trim();

/** A reader for one attempt's stream, which started at `startedAt`. */
export function readClaudeStream(asked: StreamAsk, startedAt: Date): StreamReader {
  let session: SessionFacts | undefined;
  let environment: string | undefined;
  let unresumed: string | undefined;
  let streamError: string | undefined;
  let outOfTokens: OutOfTokens | undefined;
  const rejected = new Map<string | undefined, string>();
  let refusedKey = false;
  let refusedModel = false;
  let switchedModel: { ran: string } | undefined;
  let outOfTurns = false;
  let promptRefusedAsTooLong = false;
  let garbage: string | undefined;
  let usage: Usage | undefined;
  let denials: Denials = { denials: 0, deniedTools: [] };
  let lines = 0;
  let stopped = false;
  // Whether the model has replied: an error before that is the environment's.
  let replied = false;
  // Turns: the main thread's messages by id, before and after the result; the result's num_turns is
  // claude's own count for its --max-turns and adds none here.
  const messages = new Set<string>();
  // The receipt: each call's tool and a shell's command prefix, the calls denied, and
  // what the result says the run took.
  // A call also keeps what the run record needs of its answer.
  const calls = new Map<
    string,
    { name: string; prefix?: string; path?: string; ran?: RunRecord['commands'][number] }
  >();
  const recorded = runRecorder();
  const deniedCalls = new Set<string>();
  const families: Receipt['denied'] = [];
  let edits = 0;
  const errorFamilies: Receipt['toolErrors'] = [];
  let lastLineAt = startedAt;
  let took: ClaudeResultReceipt | undefined;
  // For the live line: the main thread's latest call, and whether a denial came after it.
  let lastTool: { name: string; word?: string } | undefined;
  let denied = false;

  const failBeforeReply = (why: string): void => {
    if (!replied && environment === undefined) {
      environment = `claude failed before the model replied: ${agentText(why)}`;
    }
  };

  /** A failed call the run got past does not decide how it ends. */
  const recovered = (): void => {
    refusedKey = false;
    refusedModel = false;
    outOfTokens = undefined;
  };

  const readResult = (result: ClaudeResult): void => {
    took = ClaudeResultReceipt.parse(result);
    // `usage` is the main session alone; `modelUsage` holds every model the run used, subagents
    // included, and the whole session when the run resumes one.
    if (took.modelUsage !== undefined) {
      usage = minusUsage(sessionUsage(took.modelUsage), asked.earlier ?? NO_USAGE);
    } else if (result.usage !== undefined) {
      usage = {
        inputTokens: result.usage.input_tokens,
        outputTokens: result.usage.output_tokens,
        cacheReadTokens: result.usage.cache_read_input_tokens,
        cacheWriteTokens: result.usage.cache_creation_input_tokens,
      };
    }
    if (!result.is_error) {
      recovered();
      return;
    }
    streamError = errorOf(result);
    // claude's stop at its --max-turns.
    const why = whyOf(result);
    outOfTurns = why === 'max_turns' || why === 'error_max_turns';
    // A window before a spend limit: a result that names both waits for the window.
    outOfTokens =
      foundIn(result, (text) => usageLimitIn(text, rejected)) ??
      foundIn(result, spendLimitIn) ??
      outOfTokens;
    if (foundIn(result, (text) => REFUSED_KEY.test(text.trimStart()) || undefined)) {
      refusedKey = true;
    }
  };

  const beforeInit = (event: unknown, type: string, subtype: unknown): 'go' | 'stop' => {
    // Other system events can come first (ui_invalidate, with an API key).
    if (type === 'system' && subtype !== 'init') return 'go';
    // A run that ends before its session starts: a missing session to resume, no sandbox.
    const result = ClaudeResult.safeParse(event);
    if (result.success) {
      readResult(result.data);
      // What it said of the key is not kept, as an environment or as a lost session.
      if (refusedKey) return 'go';
      const said = result.data.errors?.[0] ?? result.data.result ?? errorOf(result.data);
      // A session it resumes may be gone, which a fresh attempt gets past.
      if (asked.resumes === true) unresumed = agentText(said);
      else environment = `claude ended before the session started: ${agentText(said)}`;
      return 'go';
    }
    const check = checkInit(event, asked);
    if (check.kind === 'mismatch') {
      environment = check.reason;
      stopped = true;
      return 'stop';
    }
    session = check.session;
    return 'go';
  };

  /** Reads the message claude made up for a call that failed for `error`. */
  const readFailedCall = (event: ClaudeAssistant, error: string, mainThread: boolean): void => {
    if (!LASTING.has(error)) return;
    // Facts of their own: what claude says of a refused key quotes a part of it.
    if (error === 'authentication_failed') {
      // A helper's failed call does not end the run, and a refused key fails the main thread's too.
      if (mainThread) refusedKey = true;
      return;
    }
    // A helper agent's model is not the one the run asked for.
    if (error === 'model_not_found' && mainThread) {
      refusedModel = true;
      return;
    }
    const text = textOf(event.message.content);
    // A balance or a limit is that fact: as an environment it would end the attempt unrecorded.
    const spent = spendLimitIn(text);
    if (spent !== undefined) {
      if (mainThread) outOfTokens = spent;
      return;
    }
    // The same prompt is refused again: settleAttempt names its size instead of an environment.
    if (!replied && error === 'invalid_request' && TOO_LONG.test(text)) {
      promptRefusedAsTooLong = true;
      return;
    }
    failBeforeReply(text === '' ? error : `${error}: ${text}`);
  };

  const readAssistant = (event: ClaudeAssistant): 'go' | 'stop' => {
    const mainThread = event.parent_tool_use_id === null || event.parent_tool_use_id === undefined;
    if (event.error !== undefined) {
      readFailedCall(event, event.error, mainThread);
      return 'go';
    }
    replied = true;
    if (mainThread) {
      messages.add(event.message.id);
      const { model } = event.message;
      // claude writes messages of its own as `<synthetic>`: no reply of the model.
      if (model !== '<synthetic>') {
        recovered();
        if (
          model !== undefined &&
          asked.model !== undefined &&
          !isAskedModel(asked.model, asked.env ?? {}, model)
        ) {
          switchedModel = { ran: model };
          stopped = true;
          return 'stop';
        }
      }
    }
    // A helper's messages and claude's own are not what the run said last.
    const said = mainThread && event.message.model !== '<synthetic>';
    for (const block of event.message.content) {
      if (said && block.type === 'text' && typeof block.text === 'string') {
        recorded.message(block.text);
      }
      const use = ClaudeToolUse.safeParse(block);
      if (!use.success) continue;
      const { id, name, input } = use.data;
      const command =
        SHELLS.has(name) && typeof input.command === 'string' ? input.command : undefined;
      const prefix = command === undefined ? undefined : prefixOf(command);
      const ran = command === undefined ? undefined : recorded.command(command);
      const key = PATH_KEYS.get(name);
      const file = key === undefined ? undefined : input[key];
      const path =
        typeof file === 'string' && asked.worktree !== undefined
          ? inTree(file, asked.worktree)
          : undefined;
      calls.set(id, {
        name,
        ...(prefix === undefined ? {} : { prefix }),
        ...(path === undefined ? {} : { path }),
        ...(ran === undefined ? {} : { ran }),
      });
      if (mainThread) {
        lastTool = shownCall(name, input, prefix, asked.worktree);
        denied = false;
      }
    }
    return 'go';
  };

  const readUser = (event: ClaudeUser): void => {
    if (typeof event.message.content === 'string') return;
    for (const block of event.message.content) {
      const result = ClaudeToolResult.safeParse(block);
      if (!result.success) continue;
      const id = result.data.tool_use_id;
      const failed = result.data.is_error === true;
      const call = calls.get(id);
      if (call?.ran !== undefined) call.ran.ended = failed ? 'failed' : 'succeeded';
      if (!failed && call?.path !== undefined) {
        recorded.file(WRITERS.has(call.name) ? 'changed' : 'read', call.path);
      }
      // A denied call comes back as an error too: it is counted as a denial.
      if (failed && !deniedCalls.has(id)) {
        tally(errorFamilies, 'prefixes', call?.name ?? '', call?.prefix);
      }
      if (!failed && WRITERS.has(call?.name ?? '')) edits += 1;
    }
  };

  /** One more denial of `tool`'s family, with the prefix its call was refused, each once. */
  const noteFamily = (name: string, id: string | undefined): void => {
    if (id !== undefined) deniedCalls.add(id);
    tally(families, 'refused', name, id === undefined ? undefined : calls.get(id)?.prefix);
  };

  const receipt = (): Receipt => {
    const models = Object.entries(took?.modelUsage ?? {})
      .slice(0, MOST_MODELS)
      .map(([model, used]) => ({
        model: cut(model),
        inputTokens: used.inputTokens,
        outputTokens: used.outputTokens,
        cacheReadTokens: used.cacheReadInputTokens,
        cacheWriteTokens: used.cacheCreationInputTokens,
      }));
    // Without a result, what was seen: until the last line read.
    const durationMs =
      took === undefined ? lastLineAt.getTime() - startedAt.getTime() : took.duration_ms;
    return {
      complete: took !== undefined,
      // Its API duration and tokens per model are then the session's.
      ...(asked.resumes === true ? { resumed: true as const } : {}),
      ...(durationMs === undefined ? {} : { durationMs: Math.max(0, durationMs) }),
      ...(took?.duration_api_ms === undefined ? {} : { apiDurationMs: took.duration_api_ms }),
      turns: messages.size,
      ...(models.length === 0 ? {} : { models }),
      edits,
      toolErrors: errorFamilies.map((family) => ({ ...family, prefixes: [...family.prefixes] })),
      denied: families.map((family) => ({ ...family, refused: [...family.refused] })),
    };
  };

  const readEvent = (parsed: unknown, type: string): 'go' | 'stop' => {
    switch (type) {
      case 'assistant': {
        const assistant = ClaudeAssistant.safeParse(parsed);
        return assistant.success ? readAssistant(assistant.data) : 'go';
      }
      case 'user': {
        const user = ClaudeUser.safeParse(parsed);
        if (user.success) readUser(user.data);
        return 'go';
      }
      case 'rate_limit_event': {
        const event = ClaudeRateLimit.safeParse(parsed);
        if (!event.success) return 'go';
        const { status, resetsAt, rateLimitType } = event.data.rate_limit_info;
        const moment = resetsAt === undefined ? undefined : momentOf(resetsAt);
        if (status === 'rejected' && moment !== undefined) rejected.set(rateLimitType, moment);
        return 'go';
      }
      case 'result': {
        const result = ClaudeResult.safeParse(parsed);
        if (result.success) readResult(result.data);
        else streamError ??= 'the result event could not be read';
        return 'go';
      }
      case 'system': {
        const denial = ClaudeDenial.safeParse(parsed);
        if (!denial.success) return 'go';
        denials = noteDenial(denials, denial.data.tool_name);
        noteFamily(denial.data.tool_name, denial.data.tool_use_id);
        denied = true;
        const { maxDenials } = asked;
        if (maxDenials === undefined || denials.denials < maxDenials) return 'go';
        stopped = true;
        return 'stop';
      }
      default:
        // Every other type, including those claude adds later.
        return 'go';
    }
  };

  const read = (line: string, now: Date): 'go' | 'stop' => {
    if (stopped) return 'stop';
    lines += 1;
    lastLineAt = now;
    if (line === '') return 'go';
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      parsed = undefined;
    }
    const event = ClaudeEvent.safeParse(parsed);
    if (!event.success) {
      garbage ??= line.slice(0, AGENT_TEXT);
      return 'go';
    }
    const { type, subtype } = event.data;
    if (session === undefined) return beforeInit(parsed, type, subtype);
    return readEvent(parsed, type);
  };

  return {
    read,
    facts: () => ({
      ...(session === undefined ? {} : { session }),
      ...(environment === undefined ? {} : { environment }),
      ...(unresumed === undefined ? {} : { unresumed }),
      ...(streamError === undefined ? {} : { streamError }),
      ...(outOfTokens === undefined ? {} : { outOfTokens }),
      ...(refusedKey ? { refusedKey } : {}),
      ...(refusedModel ? { refusedModel } : {}),
      ...(switchedModel === undefined ? {} : { switchedModel }),
      ...(outOfTurns ? { outOfTurns } : {}),
      ...(promptRefusedAsTooLong ? { promptRefusedAsTooLong } : {}),
      ...(garbage === undefined ? {} : { garbage }),
      ...denials,
      turns: messages.size,
      ...(usage === undefined ? {} : { usage }),
      lines,
    }),
    receipt,
    record: recorded.record,
    // The stall's sign of life is the last line of any kind, and it judges no turns.
    progress: () => ({
      lastProgressAt: lastLineAt,
      turnsWithoutProgress: 0,
      turn: messages.size,
      ...(lastTool === undefined ? {} : { lastTool }),
      denied,
    }),
  };
}
