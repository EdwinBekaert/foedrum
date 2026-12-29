// What an agent's stream reader shares with the brewer runner: how an agent's text is quoted and
// how its denials are counted. A module apart, since the brewer runner reads the plan schema, which
// reads every agent's object: an object that imported the runner would be read before it is made.

import type { AttemptFacts } from './brewer-runner.ts';
import { withoutSecrets } from './out-doc-text.ts';

/** How much of an agent's text a reason or a record quotes. */
export const AGENT_TEXT = 200;

const LINE_BREAKS = /[\r\n\v\f\u0085\u2028\u2029]+/g;

/** What an agent wrote is untrusted and may be huge: what a reason quotes of it is cut short. */
export const cut = (text: string): string =>
  text.length > AGENT_TEXT ? `${text.slice(0, AGENT_TEXT)}…` : text;

/**
 * What an agent wrote, as a reason or a record may quote it: on one line and short. It is read for
 * a secret before it is cut, since a cut would leave a part of one that no later reading knows.
 */
export const agentText = (text: string): string => {
  // A secret that starts within the cut is known from far less than what is read here.
  const read = text.replace(LINE_BREAKS, ' ').slice(0, 4 * AGENT_TEXT);
  return cut(withoutSecrets(read, '', () => false));
};

/** The permission denials of an attempt so far. */
export type Denials = Pick<AttemptFacts, 'denials' | 'deniedTools'>;

/** The denials after one more of `tool`: counted always, its name kept once. */
export function noteDenial(seen: Denials, tool: string): Denials {
  // Each name once, so a storm of the same denial cannot grow the list.
  const deniedTools = seen.deniedTools.includes(tool)
    ? seen.deniedTools
    : [...seen.deniedTools, tool];
  return { denials: seen.denials + 1, deniedTools };
}
