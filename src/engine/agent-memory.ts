// What the event log says each named agent cannot do for now: the limits and refused keys its
// attempts recorded that no later answer has shown to be over, and how long each keeps the agent
// out of a backup chain. The rules are docs/design/engine/usage-window.md's.

import type { Remembered } from '../brewers/agent.ts';
import { usesFamily } from '../brewers/claude/model.ts';
import type { Event } from '../schemas/events.ts';
import { attemptKey } from './attempt-key.ts';

/** How long a refused key, or a limit with no known end, keeps an agent out of a backup chain. */
export const RETRY_MS = 15 * 60_000;

const HOUR_MS = 60 * 60_000;

/** The longest a reset is believed: a weekly window opens within 7 days, and a clock may be off. */
const LONGEST_MS = 8 * 24 * HOUR_MS;

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/**
 * A reset as claude writes it: a time, a weekday or a date before it, and the time zone after it in
 * parentheses, as in `3:45pm`, `Mon 12:00am`, `6pm (Europe/Paris)` and `Jul 31, 2am (UTC)`.
 */
const RESET = new RegExp(
  [
    `^(?:(?<day>${DAYS.join('|')}) |(?<month>${MONTHS.join('|')}) (?<date>\\d{1,2})(?:, (?<year>\\d{4}))?(?:,| at) )?`,
    '(?<hour>1[0-2]|0?[1-9])(?::(?<minute>[0-5]\\d))?\\s?(?<half>[ap])m',
    '(?: \\((?<zone>[^()]+)\\))?$',
  ].join(''),
  'i',
);

/** What the clocks of a time zone show at `ms`, as the UTC moment that would read the same. */
type WallClock = (ms: number) => number;

/** The clocks of `zone`, this machine's without one; none when `zone` names no time zone. */
const wallClockOf = (zone: string | undefined): WallClock | undefined => {
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
  } catch {
    return undefined;
  }
  return (ms) => {
    const shown = new Map(format.formatToParts(ms).map(({ type, value }) => [type, Number(value)]));
    const of = (type: Intl.DateTimeFormatPartTypes): number => shown.get(type) ?? 0;
    return Date.UTC(of('year'), of('month') - 1, of('day'), of('hour'), of('minute'), of('second'));
  };
};

/** The moment at which `wall` shows `shown`. */
const whenShown = (shown: number, wall: WallClock): number => {
  const near = shown - (wall(shown) - shown);
  // The offset may have changed between the two moments, as summer time starts or ends.
  return near - (wall(near) - shown);
};

/**
 * The moment `resets` names, as a limit met at `at` says it: the next that matches, or the one just
 * past for up to an hour. None for a text of another form.
 */
const resetAt = (resets: string, at: number): number | undefined => {
  const found = RESET.exec(resets)?.groups;
  if (found === undefined) return undefined;
  const wall = wallClockOf(found.zone);
  if (wall === undefined) return undefined;
  const floor = at - HOUR_MS;
  const from = new Date(wall(floor));
  const hour = (Number(found.hour) % 12) + (found.half?.toLowerCase() === 'p' ? 12 : 0);
  const shown = (year: number, month: number, date: number): number =>
    Date.UTC(year, month, date, hour, Number(found.minute ?? 0));
  const thisYear = from.getUTCFullYear();
  const month = MONTHS.indexOf(found.month?.toLowerCase() ?? '');
  const weekday = DAYS.indexOf(found.day?.toLowerCase() ?? '');
  const candidates =
    month === -1
      ? // Today up to the same weekday of next week.
        Array.from({ length: 8 }, (_, days) =>
          shown(thisYear, from.getUTCMonth(), from.getUTCDate() + days),
        ).filter((each) => weekday === -1 || new Date(each).getUTCDay() === weekday)
      : (found.year === undefined ? [thisYear, thisYear + 1] : [Number(found.year)])
          .map((year) => shown(year, month, Number(found.date)))
          // A day the month lacks would be one of the next month.
          .filter((each) => new Date(each).getUTCMonth() === month);
  return candidates.map((each) => whenShown(each, wall)).find((moment) => moment >= floor);
};

/** Until when `remembered` keeps its agent out of a backup chain, in milliseconds since the epoch. */
export const heldUntil = (remembered: Remembered): number => {
  const at = Date.parse(remembered.at);
  // A reset already past as the limit was met says nothing of when it opens, and one too far off
  // would hold the agent for as long as a misread text says.
  const believed = (reset: number | undefined): reset is number =>
    reset !== undefined && reset > at && reset - at <= LONGEST_MS;
  if ('outOfTokens' in remembered && remembered.outOfTokens.kind === 'window') {
    const { resets, resetsAt } = remembered.outOfTokens;
    const given = resetsAt === undefined ? undefined : Date.parse(resetsAt);
    if (believed(given)) return given;
    const read = resetAt(resets, at);
    if (believed(read)) return read;
  }
  return at + RETRY_MS;
};

interface Held {
  /** With the place of its event in the log, which dates it against a person's retry. */
  key?: Remembered & { place: number };
  /** Each limit by the model family it holds for, or `undefined` for every model. */
  limits: Map<string | undefined, Remembered>;
}

/** Drops what a model's reply shows to be over; `model` is the one that answered, when recorded. */
const answered = (held: Held, model: string | undefined): void => {
  delete held.key;
  for (const family of held.limits.keys()) {
    if (family === undefined || (model !== undefined && usesFamily(model, family))) {
      held.limits.delete(family);
    }
  }
};

const createMemory = () => {
  const agents = new Map<string, string>();
  const byAgent = new Map<string, Held>();
  /** The place in the log of the latest retry a person gave each batch. */
  const retried = new Map<string, number>();
  let place = 0;
  const add = (event: Event): void => {
    place += 1;
    if (event.type === 'batch.resumed' && event.action === 'retry') {
      retried.set(event.batchId, place);
    }
    if (event.type === 'step.started' && event.session !== undefined) {
      agents.set(attemptKey.encode(event), event.session.agent);
    }
    if (event.type !== 'step.finished') return;
    const agent = agents.get(attemptKey.encode(event));
    if (agent === undefined) return;
    const held: Held = byAgent.get(agent) ?? { limits: new Map() };
    byAgent.set(agent, held);
    // Only output tokens show a reply: the version and model are recorded before any.
    if ((event.usage?.outputTokens ?? 0) > 0) answered(held, event.program?.model);
    const { at, outOfTokens, refusedKey } = event;
    if (outOfTokens !== undefined) held.limits.set(outOfTokens.models, { at, outOfTokens });
    if (refusedKey === true) held.key = { at, refusedKey, place };
  };
  return { add, byAgent, retried };
};

const listed = ({ key, limits }: Held): Remembered[] => {
  if (key === undefined) return [...limits.values()];
  const { place: _, ...refused } = key;
  return [refused, ...limits.values()];
};

/** By agent name, in the log's order: an agent with nothing remembered may be left out or empty. */
export const rememberedByAgent = (
  events: readonly Event[],
): ReadonlyMap<string, readonly Remembered[]> => {
  const memory = createMemory();
  for (const event of events) memory.add(event);
  return new Map([...memory.byAgent].map(([agent, held]) => [agent, listed(held)]));
};

/**
 * What still keeps each agent out of a backup chain, over a log read as it grows: `read` gives the
 * events after an id, so each is read once. A refused key from before a person's retry of the batch
 * keeps nothing out of that batch's chains.
 */
export const createChainMemory = (
  read: (after: number) => readonly { id: number; event: Event }[],
) => {
  const memory = createMemory();
  let last = 0;
  return (now: Date, batchId?: string): ((agent: string) => Remembered[]) => {
    for (const { id, event } of read(last)) {
      memory.add(event);
      last = id;
    }
    const retry = batchId === undefined ? undefined : memory.retried.get(batchId);
    return (agent) => {
      const held = memory.byAgent.get(agent);
      if (held === undefined) return [];
      const { key, limits } = held;
      const tried = key !== undefined && retry !== undefined && key.place < retry;
      return listed(tried ? { limits } : held).filter((each) => heldUntil(each) > now.getTime());
    };
  };
};
