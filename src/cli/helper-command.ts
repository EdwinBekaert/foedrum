// `foedrum helper`: runs the helper the surface gives (helper-main.ts) and records what it took.

import { messageOf } from '../platform/errors.ts';
import type { HelperCommand } from '../schemas/commands.ts';
import { done, failed, writeBrewery } from './command-parts.ts';
import type { CliContext, CliResult } from './run.ts';

export const runHelper = async (input: HelperCommand, context: CliContext): Promise<CliResult> => {
  const answered = await context.helper?.(input);
  if (answered === undefined) return failed('helper', 'no helper can run here');
  const { reply, usage } = answered;
  if (usage === undefined) return reply;
  // The answer was paid for: it is given though its record was not.
  const noting = (line: string): CliResult => ({ ...reply, stderr: `${reply.stderr}${line}` });
  try {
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
    return noting(recorded.stderr);
  } catch (error) {
    // A store serve keeps busy, for one: writeBrewery throws what is no refusal of the log.
    return noting(failed('helper', `its tokens were not recorded: ${messageOf(error)}`).stderr);
  }
};
