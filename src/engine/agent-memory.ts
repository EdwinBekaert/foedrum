// What the event log says each named agent cannot do for now: the limits and refused keys its
// attempts recorded that no later answer has shown to be over. The rules are
// docs/design/engine/usage-window.md's.

import type { Remembered } from '../brewers/agent.ts';
import { usesFamily } from '../brewers/claude/model.ts';
import type { Event } from '../schemas/events.ts';
import { attemptKey } from './attempt-key.ts';

interface Held {
  key?: Remembered;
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

/** By agent name, in the log's order: an agent with nothing remembered may be left out or empty. */
export const rememberedByAgent = (
  events: readonly Event[],
): ReadonlyMap<string, readonly Remembered[]> => {
  const agents = new Map<string, string>();
  const byAgent = new Map<string, Held>();
  for (const event of events) {
    if (event.type === 'step.started' && event.session !== undefined) {
      agents.set(attemptKey.encode(event), event.session.agent);
    }
    if (event.type !== 'step.finished') continue;
    const agent = agents.get(attemptKey.encode(event));
    if (agent === undefined) continue;
    const held: Held = byAgent.get(agent) ?? { limits: new Map() };
    byAgent.set(agent, held);
    // Only output tokens show a reply: the version and model are recorded before any.
    if ((event.usage?.outputTokens ?? 0) > 0) answered(held, event.program?.model);
    const { at, outOfTokens, refusedKey } = event;
    if (outOfTokens !== undefined) held.limits.set(outOfTokens.models, { at, outOfTokens });
    if (refusedKey === true) held.key = { at, refusedKey };
  }
  return new Map(
    [...byAgent].map(([agent, { key, limits }]) => [
      agent,
      [...(key === undefined ? [] : [key]), ...limits.values()],
    ]),
  );
};
