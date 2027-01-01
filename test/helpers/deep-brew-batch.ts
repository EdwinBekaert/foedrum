// One batch on the default deep-brew recipe, driven by hand through the real command log on a store
// in memory, for tests of where a round goes next. No process starts.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { baseMergeKey } from '../../src/engine/base-merge.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Command, Ending } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { type BreweryFiles, loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event, MutantRecord, ScheduleRoute } from '../../src/schemas/events.ts';
import { eventBuilders } from './events.ts';
import { done } from './follow-on-endings.ts';
import { mutantRecord } from './readings.ts';

const batchId = '12-1';
const now = new Date('2026-12-22T09:00:00.000Z');
/** The commit the batch's first attempt starts at. */
export const FIRST_COMMIT = 'c'.repeat(40);
/** The tip of the base that an attempt with a `merged` merges. */
const MOVED_BASE = 'b'.repeat(40);

export const survivor: MutantRecord = mutantRecord({
  file: 'src/clamp.ts',
  line: 7,
  original: 'if (n > 10) return 10;',
  replacement: 'if (n >= 10) return 10;',
  description: 'clamp at ten',
});

/** An end blocked by one finding, `why` at `file` and `line`, with whose it is. */
export const foundAt = (
  file: string,
  line: number,
  why: string,
  whose: { ofGauger?: readonly number[]; ofDocs?: readonly number[] } = {},
): Ending => ({
  kind: 'blocked',
  blockerKind: 'findings',
  summary: why,
  findings: [{ file, line, severity: 'major', why, introduced: true, confidence: 0.9 }],
  ...whose,
});

/** Brett's end on `survivor`. */
export const survivorsLived: Ending = foundAt(
  survivor.file,
  survivor.line,
  'the tests let a mutant survive: clamp at ten',
);

type Order = Extract<Command, { kind: 'order' }>;

/** What `run` gives an attempt beside its ending. */
interface Ran {
  mutants?: readonly MutantRecord[];
  /** The commit the attempt ended at, when it is not the one it started at. */
  tip?: string;
  /** The merge of a moved base the attempt made at its start: its commit, where the attempt ends. */
  merged?: string;
}

/** `files` with `rounds` as the `maxRounds` of deep-brew's Brett step. */
function withBrettRounds(files: BreweryFiles, rounds: number): BreweryFiles {
  const route = '"onBlocked": { "findings": { "goto": "gauge", "maxRounds": 1 } }';
  const recipes = (files.defaults?.recipes ?? []).map((file) => {
    if (!('text' in file) || !file.path.endsWith('deep-brew.jsonc')) return file;
    assert.ok(file.text.includes(route), 'the Brett step of deep-brew has no route of one round');
    return { ...file, text: file.text.replace(route, route.replace('1', String(rounds))) };
  });
  return { ...files, defaults: { ...files.defaults, recipes } };
}

/**
 * A batch on deep-brew, not ordered yet, whose Brett step may send survivors back `brettRounds`
 * times. `close` closes its store.
 */
export function deepBrew(brettRounds = 1) {
  const files = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));
  const loaded = loadRecipes(brettRounds === 1 ? files : withBrettRounds(files, brettRounds));
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  const store = openSqliteEventStore(':memory:');
  const log = createCommandLog({ store, recipes: loaded.recipes });
  // The task tree: where the next attempt starts, and what an attempt with a tip of its own moves.
  let tree = FIRST_COMMIT;

  const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = log.issue(command, now);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  const batch = () => log.state().batches.get(batchId);
  /** The attempts that are scheduled and not yet started, as `step#attempt`. */
  const scheduled = (): string[] =>
    [...(batch()?.steps.values() ?? [])].flatMap((step) =>
      [...step.attempts.values()]
        .filter((each) => each.phase === 'scheduled' && each.abandoned !== true)
        .map(({ attempt }) => `${step.id}#${attempt}`),
    );
  /** The route that scheduled the latest attempt of `stepId`. */
  const routeOf = (stepId: string): ScheduleRoute | undefined => {
    const attempts = batch()?.steps.get(stepId)?.attempts;
    return attempts?.get(Math.max(...attempts.keys()))?.route;
  };
  /** Starts the scheduled attempt of `stepId` at the task tree, and ends it with `ending`. */
  const run = (
    stepId: string,
    ending: Ending,
    { mutants, merged, tip = merged }: Ran = {},
  ): void => {
    const next = scheduled().find((each) => each.startsWith(`${stepId}#`));
    assert.ok(next !== undefined, `${stepId} is scheduled, not ${scheduled().join(', ')}`);
    const ref = { batchId, stepId, attempt: Number(next.slice(stepId.length + 1)) };
    const path = join('/work', `${stepId}-${ref.attempt}`);
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({
        at: '2026-12-22T08:00:00.000Z',
        ...ref,
        session: { id: randomUUID(), agent: 'claude_sub', worktree: path },
        worktree: { repo: 'acme/api', path, branch: `foedrum/12-1/${stepId}`, commit: tree },
      }),
    });
    if (merged !== undefined) {
      const key = effectKey.encode(baseMergeKey(ref));
      const result = { base: MOVED_BASE, merged };
      accept({ kind: 'record', event: eventBuilders['effect.applied']({ key, result }) });
    }
    accept({
      kind: 'finish',
      ...ref,
      ending,
      tip: tip ?? tree,
      ...(mutants === undefined ? {} : { mutants }),
    });
    tree = tip ?? tree;
  };
  /** Runs each scheduled step to a success with no commit until `stepId` is among those scheduled. */
  const until = (stepId: string): void => {
    for (let ran = 0; ran < 20; ran++) {
      const waiting = scheduled();
      if (waiting.some((each) => each.startsWith(`${stepId}#`))) return;
      const [next = ''] = waiting;
      run(next.slice(0, next.indexOf('#')), done());
    }
    assert.fail(`the batch never reached ${stepId}: ${JSON.stringify(batch()?.lane)}`);
  };
  /** Orders the batch, as the sub-order `sub` names when given, and routes it to deep-brew. */
  const order = (sub: Pick<Order, 'parentBatchId' | 'plan'> = {}): void => {
    accept({ kind: 'order', batchId, order: { issue: 12 }, ...sub });
    accept({ kind: 'route', batchId, recipe: 'deep-brew', reason: 'label', source: 'label' });
  };
  return {
    batchId,
    recipe: loaded.recipes.find('deep-brew'),
    accept,
    batch,
    scheduled,
    routeOf,
    run,
    until,
    order,
    /** Records `events` as they are, before the batch is ordered. */
    append: (events: readonly Event[]) =>
      store.withTransaction((tx) => {
        for (const event of events) tx.append(event);
      }),
    events: () => store.eventsAfter(0).map(({ event }) => event),
    close: () => store.close(),
  };
}
