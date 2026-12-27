// What an agent adds to an attempt's settings file, as the Brewery wrote it in models.jsonc, and
// which of it is a login.

import { isRunnerEnvName } from './brewer.ts';
import { isRunnerSetName } from './runner-env.ts';
import { z } from './zod.ts';

/**
 * The login an agent adds to an attempt's settings, as the Brewery wrote it. Its `env`
 * names no variable the runner forces or sets on a brewer or a push could carry, which claude would apply
 * over the brewer's minimal environment; the `ANTHROPIC_*` login variables pass, the model does not.
 */
export const AgentSettings = z.strictObject({
  apiKeyHelper: z.string().min(1).optional(),
  env: z
    .record(z.string(), z.string())
    .superRefine((env, context) => {
      for (const name of Object.keys(env)) {
        const login = /^anthropic_/i.test(name) && !/^anthropic_model$/i.test(name);
        if (login) continue;
        if (isRunnerSetName(name)) {
          context.addIssue({
            code: 'custom',
            path: [name],
            message: 'Reserved: the brewer runner sets this variable',
          });
        } else if (isRunnerEnvName(name)) {
          context.addIssue({
            code: 'custom',
            path: [name],
            message: 'Reserved: the brewer runner sets this variable, or it is a GitHub token',
          });
        }
      }
    })
    .optional(),
});
export type AgentSettings = z.infer<typeof AgentSettings>;

/** The `env` an agent's settings set; throws when they are not an agent's settings. */
export const agentEnv = (
  settings: Readonly<Record<string, unknown>> | undefined,
): Record<string, string> => AgentSettings.parse(settings ?? {}).env ?? {};
