// Waking a claude session with a message, through the session's own inbox. The rules are
// docs/design/recipes/interactive-steps.md's.

import type { TellAnswer, TellMachine } from '../agent.ts';

/** What of this machine a message is sent with. */
export const claudeTellMachine = (): TellMachine => {
  throw new Error('not implemented');
};

export const claudeTell = async (
  _sessionId: string,
  _text: string,
  _machine?: TellMachine,
): Promise<TellAnswer> => {
  throw new Error('not implemented');
};
