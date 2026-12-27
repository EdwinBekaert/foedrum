// Whether claude can serve a model, by what Foedrum knows of it, and what it cannot do. The rules
// are docs/design/recipes/how-a-brewer-runs.md's and docs/design/engine/usage-window.md's.

import { utcMinute } from '../../engine/wall-clock.ts';
import { printedVersion } from '../../platform/tool-versions.ts';
import type { Cannot, Remembered, ServeAnswer, ServeFacts } from '../agent.ts';
import { usesFamily } from './model.ts';

const CANNOT: readonly Cannot[] = [
  { what: 'list the models a login may use' },
  { what: 'tell how many tokens are left before a limit' },
  { what: 'be woken by a message: a session reads one only at its next turn' },
  {
    what: "see a 5-hour limit, so doctor and serve's start may say it can serve while that limit holds",
  },
  { what: 'check the model in a session with the engineer' },
  { what: 'check the model of a helper agent that runs on another model than its step' },
];

export const claudeCannot = (): readonly Cannot[] => CANNOT;

/** The fix for a claude that is not installed. */
export const CLAUDE_INSTALL = 'install Claude Code, https://code.claude.com/docs/en/setup';
const LOGIN = 'run claude auth login';

const reasonOf = (remembered: Remembered): string => {
  const when = utcMinute(remembered.at);
  if ('refusedKey' in remembered) return `its login key was refused on ${when}`;
  const { outOfTokens } = remembered;
  switch (outOfTokens.kind) {
    case 'window':
      return `it ran out of ${outOfTokens.limit} tokens on ${when}, and the limit resets ${outOfTokens.resets}`;
    case 'spend':
      return `it hit its ${outOfTokens.limit} on ${when}`;
    case 'credit':
      return `it ran out of credit on ${when}`;
  }
};

/** Whether a remembered reason holds for `model`: a limit of one model family holds for it alone. */
const holdsFor = (model: string, remembered: Remembered): boolean =>
  'refusedKey' in remembered ||
  remembered.outOfTokens.models === undefined ||
  usesFamily(model, remembered.outOfTokens.models);

/**
 * A login that could not be checked is no reason: only claude's own "no" (exit 1) is, since a wrong
 * "no" stops every batch.
 */
export const claudeCanServe = (
  model: string,
  { version, login, remembered }: ServeFacts,
): ServeAnswer => {
  if (version === undefined) {
    return { serves: false, why: 'claude is not installed', fix: CLAUDE_INSTALL };
  }
  if (printedVersion(version) === undefined) {
    return { serves: false, why: 'claude did not report a version' };
  }
  if (login?.exitCode === 1) return { serves: false, why: 'claude is not logged in', fix: LOGIN };
  const reasons = remembered.filter((reason) => holdsFor(model, reason)).map(reasonOf);
  return reasons.length === 0 ? { serves: true } : { serves: false, why: reasons.join('; ') };
};

/** A Fable model under `claude -p` may be billed to usage credits with no question. */
export const claudeModelNote = (model: string): string | undefined =>
  usesFamily(model, 'fable')
    ? 'may be billed to usage credits without a question when claude -p runs it'
    : undefined;
