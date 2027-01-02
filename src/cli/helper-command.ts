// `foedrum helper`: runs the helper the surface gives (helper-main.ts) and records what it took.

import type { HelperCommand } from '../schemas/commands.ts';
import { done, failed, writeBrewery } from './command-parts.ts';
import type { CliContext, CliResult } from './run.ts';

export const runHelper = async (input: HelperCommand, context: CliContext): Promise<CliResult> => {
  const answered = await context.helper?.(input);
  if (answered === undefined) return failed('helper', 'no helper can run here');
  const { reply, usage } = answered;
  if (usage === undefined) return reply;
  const recorded = await writeBrewery('helper', context, async (log) => {
    const event = {
      type: 'helper.ran' as const,
      usage,
      by: context.user(),
      via: context.surface,
      at: context.now().toISOString(),
    };
    log.issue({ kind: 'record', event }, context.now());
    return done('');
  });
  // The answer was paid for: it is given though its record was not.
  return { ...reply, stderr: `${reply.stderr}${recorded.stderr}` };
};
