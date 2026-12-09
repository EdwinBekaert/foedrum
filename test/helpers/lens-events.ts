// The events of a batch's lens steps and a Taster's outcomes, for tests of `foedrum lenses`.

import type { Event, RecordedFindings, Usage } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from './events.ts';
import { stored } from './stored-finding.ts';

const deadlineAt = '2026-10-26T10:00:00.000Z';

export const usage = (input: number, output: number, read: number, write: number): Usage => ({
  inputTokens: input,
  outputTokens: output,
  cacheReadTokens: read,
  cacheWriteTokens: write,
});

/** A finding at a file and line, as an out doc holds it; `lens` when a Taster of several lenses found it. */
export type Found = {
  file: string;
  line: number;
  severity: 'blocker' | 'major' | 'minor';
  why: string;
  introduced: boolean;
  confidence: number;
  lens?: string;
};

export const finding = (file: string, line: number, lens?: string): Found => ({
  file,
  line,
  severity: 'major',
  why: `why ${file}:${line}`,
  introduced: true,
  confidence: 0.8,
  ...(lens === undefined ? {} : { lens }),
});

/** Batch `batchId` ordered for `issue`, with the recipe `recipe` chosen. */
export const ordered = (batchId: string, issue: number, recipe: string): Event[] => [
  eventBuilders['batch.ordered']({ batchId, order: { issue }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId, recipe, reason: 'label' }),
];

type Outcome = Extract<Event, { type: 'step.finished' }>['outcome'];

/** A Taster's success that approves, with `findings`. */
export const approved = (findings: Found[] = []): Outcome => ({
  kind: 'succeeded',
  output: { status: 'done', summary: 'tasted', assumptions: [], verdict: 'approve', findings },
});

/** A blocking Taster's `changes`, as the engine records it. */
export const blocked: Outcome = {
  kind: 'failed',
  retryable: false,
  reason: 'blocked (findings): the Taster asks for changes: fix it',
};

/** An attempt that failed before it reviewed. */
export const failed: Outcome = {
  kind: 'failed',
  retryable: true,
  reason: 'the out doc is missing',
};

/** The findings a blocked round recorded, without their confidence, and how many more it did not keep. */
export const kept = (more: number, ...findings: Found[]): RecordedFindings => ({
  kept: findings.map(stored),
  more,
});

/** The events of attempt `n` of `stepId`, as it was scheduled, started and finished. */
export const attempt = (
  batchId: string,
  stepId: string,
  n: number,
  outcome: Outcome,
  ran: { usage?: Usage; findings?: RecordedFindings; model?: string } = {},
): Event[] => [
  eventBuilders['step.scheduled']({ batchId, stepId, attempt: n, deadlineAt }),
  eventBuilders['step.started']({ batchId, stepId, attempt: n }),
  eventBuilders['step.finished']({
    batchId,
    stepId,
    attempt: n,
    outcome,
    ...(ran.usage === undefined ? {} : { usage: ran.usage }),
    ...(ran.findings === undefined ? {} : { findings: ran.findings }),
    ...(ran.model === undefined
      ? {}
      : { claude: { version: '2.1.0', model: ran.model, apiKeySource: 'none' } }),
  }),
];
