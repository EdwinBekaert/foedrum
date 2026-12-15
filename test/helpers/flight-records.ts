// The records of a Flight's runs, as scripts/flight/report.ts reads them.

import type { FlightRecord } from '../../scripts/flight/core.ts';

/** A run's step that used `tokens` tokens in `seconds` seconds. */
export const flightStep = (tokens: number, seconds: number) => ({
  stepId: 'implement',
  attempts: 1,
  usage: { inputTokens: tokens - 3, outputTokens: 1, cacheReadTokens: 1, cacheWriteTokens: 1 },
  turns: 4,
  durationMs: seconds * 1000,
});

/** Run `run` of `setup`, which passed its hidden tests, on pint as it ships unless `flight` says. */
export const flightRecord = (
  setup: string,
  run: number,
  flight: Partial<FlightRecord['flight']> = {},
): FlightRecord => ({
  setup,
  run,
  ended: 'on_tap',
  wallMs: 60_000,
  attempts: [],
  flight: {
    recipe: 'pint',
    head: 'a'.repeat(40),
    headFrom: 'pull request',
    hidden: 'passed',
    changed: ['src/posts.mjs'],
    outside: [],
    steps: [flightStep(100, 20)],
    models: { implement: ['claude-sonnet-5-5'] },
    ...flight,
  },
});
