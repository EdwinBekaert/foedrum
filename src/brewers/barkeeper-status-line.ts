// The status line of the Barkeeper's session (docs/design/humans/barkeeper.md): from claude's status
// line input alone, with no network call and no tool.

import { basename } from 'node:path';
import { z } from '../schemas/zod.ts';

/** What the line shows; a field claude gives no value for is absent. */
export interface StatusLineFields {
  model?: string;
  effort?: string;
  /** Percent of the context window used. */
  contextUsed?: number;
  /** Percent of the latest call's input tokens read from the prompt cache. */
  cacheHit?: number;
  cacheLeftMs?: number;
  /** Percent of the 7-day window used. */
  weekUsed?: number;
  weekLeftMs?: number;
  folder?: string;
  added?: number;
  removed?: number;
  version?: string;
  newerVersion?: string;
}

const timeLeft = (ms: number): string => {
  const minutes = Math.ceil(ms / 60_000);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  const parts: [number, string][] =
    days > 0
      ? [
          [days, 'd'],
          [hours % 24, 'h'],
        ]
      : [
          [hours, 'h'],
          [minutes % 60, 'min'],
        ];
  return parts.flatMap(([count, unit]) => (count > 0 ? [`${count} ${unit}`] : [])).join(' ');
};

const present = (parts: readonly (string | undefined)[], between: string): string =>
  parts.filter(Boolean).join(between);

const percent = (name: string, used: number | undefined, leftMs?: number): string | undefined => {
  if (used === undefined) return undefined;
  const left = leftMs === undefined ? '' : ` (${timeLeft(leftMs)})`;
  return `${name} ${Math.round(used)}%${left}`;
};

export const statusLineText = ({
  model,
  effort,
  contextUsed,
  cacheHit,
  cacheLeftMs,
  weekUsed,
  weekLeftMs,
  folder,
  added,
  removed,
  version,
  newerVersion,
}: StatusLineFields): string => {
  const running = present([model, effort], ' ');
  const first = present(
    [
      running === '' ? 'barkeeper session' : `barkeeper session + ${running}`,
      percent('ctx', contextUsed),
      percent('cache', cacheHit, cacheLeftMs),
      percent('7d', weekUsed, weekLeftMs),
    ],
    ' | ',
  );
  const tree = present(
    [
      folder,
      added === undefined ? undefined : `+${added}`,
      removed === undefined ? undefined : `-${removed}`,
    ],
    ' ',
  );
  const newer = newerVersion === undefined ? '' : ` -> ${newerVersion}`;
  const second = present([tree, version === undefined ? undefined : `v${version}${newer}`], ' | ');
  return second === '' ? `${first}\n` : `${first}\n  ${second}\n`;
};

const Count = z.number().nullish();

// The parts of claude's input the line reads; claude writes null where it has no value yet.
const Input = z.object({
  model: z.object({ display_name: z.string().nullish() }).nullish(),
  effort: z.object({ level: z.string().nullish() }).nullish(),
  workspace: z.object({ current_dir: z.string().nullish() }).nullish(),
  version: z.string().nullish(),
  cost: z.object({ total_lines_added: Count, total_lines_removed: Count }).nullish(),
  context_window: z
    .object({
      used_percentage: Count,
      current_usage: z
        .object({
          input_tokens: z.number(),
          cache_creation_input_tokens: z.number(),
          cache_read_input_tokens: z.number(),
        })
        .nullish(),
    })
    .nullish(),
  rate_limits: z
    .object({ seven_day: z.object({ used_percentage: Count, resets_at: Count }).nullish() })
    .nullish(),
});

const parsed = (input: string): z.output<typeof Input> => {
  try {
    return Input.safeParse(JSON.parse(input)).data ?? {};
  } catch {
    return {};
  }
};

/** The lines for `input`, the JSON claude writes to the status line command, as of `now`. */
export const statusLine = (input: string, now: Date): string => {
  const { model, effort, workspace, version, cost, context_window, rate_limits } = parsed(input);
  const usage = context_window?.current_usage;
  const counted = usage
    ? usage.input_tokens + usage.cache_creation_input_tokens + usage.cache_read_input_tokens
    : 0;
  const week = rate_limits?.seven_day;
  // In seconds since the epoch.
  const weekLeftMs = (week?.resets_at ?? 0) * 1000 - now.getTime();
  const folder = workspace?.current_dir;
  const fields = {
    model: model?.display_name,
    effort: effort?.level,
    contextUsed: context_window?.used_percentage,
    cacheHit: usage && counted > 0 ? (usage.cache_read_input_tokens / counted) * 100 : undefined,
    weekUsed: week?.used_percentage,
    weekLeftMs: weekLeftMs > 0 ? weekLeftMs : undefined,
    folder: folder ? basename(folder) : undefined,
    added: cost?.total_lines_added,
    removed: cost?.total_lines_removed,
    version,
  };
  return statusLineText(
    Object.fromEntries(Object.entries(fields).filter(([, value]) => value != null)),
  );
};
