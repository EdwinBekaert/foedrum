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

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
/** A reset as claude writes it, `3:45pm` or `Mon 12:00am`, in this machine's time zone. */
const RESET = /^(?:(sun|mon|tue|wed|thu|fri|sat) )?(1[0-2]|0?[1-9])(?::([0-5]\d))?\s?([ap])m$/i;

/**
 * The moment `resets` names, as a limit met at `at` says it: the next that matches, or the one just
 * past for up to an hour. None for a text of another form.
 */
const resetAt = (resets: string, at: number): number | undefined => {
  const found = RESET.exec(resets);
  if (found === null) return undefined;
  const [, day, hour = '', minute = '0', half = ''] = found;
  const floor = at - HOUR_MS;
  const moment = new Date(floor);
  moment.setHours(
    (Number(hour) % 12) + (half.toLowerCase() === 'p' ? 12 : 0),
    Number(minute),
    0,
    0,
  );
  const weekday = day === undefined ? undefined : DAYS.indexOf(day.toLowerCase());
  while (moment.getTime() < floor || (weekday !== undefined && moment.getDay() !== weekday)) {
    moment.setDate(moment.getDate() + 1);
  }
  return moment.getTime();
};

/** Until when `remembered` keeps its agent out of a backup chain, in milliseconds since the epoch. */
export const heldUntil = (remembered: Remembered): number => {
  const at = Date.parse(remembered.at);
  const reset =
    'outOfTokens' in remembered && remembered.outOfTokens.kind === 'window'
      ? resetAt(remembered.outOfTokens.resets, at)
      : undefined;
  // A reset already past as the limit was met says nothing of when it opens.
  return reset !== undefined && reset > at ? reset : at + RETRY_MS;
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
