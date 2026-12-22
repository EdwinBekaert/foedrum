// The attempt plans a test of a docs round reads its route input and its limits from: the events
// folded, one repository, no file but a guide, and no process.

import { join } from 'node:path';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import type { AttemptPlansOptions } from '../../src/brewers/attempt-plans-options.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { claudeModels } from './models.ts';

/** The plans of the batch at `events` with `brewers`; `over` replaces the options a test sets. */
export const attemptPlansOf = (
  events: readonly Event[],
  brewers: AttemptPlansOptions['brewers'],
  over: Partial<AttemptPlansOptions> = {},
) =>
  createAttemptPlans({
    state: () => fold([...events]),
    brewers,
    models: claudeModels({ standard: 'claude-sonnet-5-5' }),
    repoTools: () => [],
    clone: (repo) => join('/clones', repo),
    sandbox: false,
    workRoot: join('/root'),
    env: { base: { PATH: '/usr/bin' }, forced: {} },
    platform: 'linux',
    orderText: async () => 'Add a --json flag.',
    orderComments: async () => [],
    files: { read: () => ({ kind: 'text', text: '# Guide' }), makeFolder: () => undefined },
    random: (size) => Buffer.alloc(size, 7),
    ...over,
  });
