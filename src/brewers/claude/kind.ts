// What models.jsonc takes of claude, which of an agent's settings give it a login of its own and how
// claude is asked for its own login. The rules are docs/design/recipes/configuration.md's.
// models.jsonc's schema reads this module, so it imports schemas only.

import { AgentSettings, agentEnv } from '../../schemas/attempt-settings.ts';
import type { AgentKind } from '../../schemas/models.ts';
import { z } from '../../schemas/zod.ts';

/** Claude Code's effort words, which models.jsonc translates Foedrum's into (`claude --effort`). */
export const ClaudeEffort = z.enum(['low', 'medium', 'high', 'xhigh', 'max']);
export type ClaudeEffort = z.infer<typeof ClaudeEffort>;

export const CLAUDE_KIND = {
  kind: 'claude' as const,
  efforts: ClaudeEffort,
  settings: AgentSettings,
} satisfies AgentKind;

/** Exits 0 when claude is logged in and 1 when not. What it prints names the account. */
export const LOGIN_CHECK_ARGS = ['auth', 'status'] as const;

// An address with no user, password, path, query or fragment. Judged as written: a parser drops
// or rewrites parts of an address, and claude's environment holds the text as it is.
const ORIGIN_ONLY = /^https?:\/\/[^/\\?#@]+\/?$/i;

/**
 * The names of an agent's `env` that may put a login in claude's environment, which its commands
 * inherit. A name Foedrum does not know may hold a key, so only a default model and an address
 * that is only an origin are left out.
 */
export const loginNames = (settings: Readonly<Record<string, unknown>> | undefined): string[] =>
  Object.entries(agentEnv(settings)).flatMap(([name, value]) =>
    /^ANTHROPIC_DEFAULT_[A-Z0-9_]+_MODEL$/.test(name) ||
    (name === 'ANTHROPIC_BASE_URL' && ORIGIN_ONLY.test(value) && URL.canParse(value))
      ? []
      : [name],
  );

/**
 * Whether the agent's settings log claude in themselves, so that claude's own login says nothing of
 * it. Any name that may hold a login counts: a wrong "not logged in" would stop every batch.
 */
export const hasOwnLogin = (settings: Readonly<Record<string, unknown>> | undefined): boolean =>
  AgentSettings.parse(settings ?? {}).apiKeyHelper !== undefined || loginNames(settings).length > 0;
