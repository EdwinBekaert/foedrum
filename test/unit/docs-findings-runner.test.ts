// The runner that names the findings of a Taster's end which lie in the base's docs part: its end
// carries their numbers in `ofDocs`, so `decide` can send a round of docs findings to the docs step.
// The part is read from the test map where the batch started, as the docs step's skip reads it.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { docsPartReader, markDocsFindings } from '../../src/checks/docs-findings.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import type { AttemptRef } from '../../src/engine/attempt-key.ts';
import type { AttemptEnd, AttemptStart, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import type { DocsPart } from '../../src/engine/docs-step.ts';
import { fold } from '../../src/engine/fold.ts';
import type { AttemptProgress } from '../../src/engine/supervisor.ts';
import type { Event } from '../../src/schemas/events.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { scheduledAttempt, startedAttempt } from '../helpers/commit-round-events.ts';
import { docsMapOf } from '../helpers/docs-map.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

const ref: AttemptRef = { batchId: 'b1', stepId: 'taste', attempt: 1 };
const start: AttemptStart = { ref, limits: defaultLimits };
const BASE = 'a'.repeat(40);
const part: DocsPart = {
  decisions: 'docs/adr',
  pages: [{ paths: ['docs/design/**/*.md'], describes: ['src/**'] }],
};

const found = (file: string | undefined) => ({
  ...(file === undefined ? {} : { file }),
  severity: 'minor' as const,
  why: 'the page is out of date',
  introduced: true,
  confidence: 0.9,
});
const blocked: AttemptEnd = {
  ending: {
    kind: 'blocked',
    blockerKind: 'findings',
    summary: 'Changes asked for',
    findings: [found('src/poll.ts'), found('docs/design/recipes/tasting.md'), found(undefined)],
  },
};

const progress: AttemptProgress = { lastProgressAt: new Date(7_000), turnsWithoutProgress: 2 };
const runnerEnding = (end: AttemptEnd): BrewerRunner & { started: AttemptStart[] } => {
  const started: AttemptStart[] = [];
  return {
    started,
    start: (attempt) => {
      started.push(attempt);
      return { ended: Promise.resolve(end), stop: () => {} };
    },
    progress: (asked) => (asked.batchId === ref.batchId ? progress : undefined),
  };
};

const run = async (
  end: AttemptEnd,
  docs: DocsPart | undefined,
  platform: NodeJS.Platform = 'linux',
) => {
  const asked: AttemptRef[] = [];
  const runner = markDocsFindings({
    runner: runnerEnding(end),
    docsOf: async (attempt) => {
      asked.push(attempt);
      return docs;
    },
    platform,
  });
  return { ended: await runner.start(start).ended, asked };
};

describe('markDocsFindings', () => {
  it('names the findings of a Taster’s end that lie in the docs part', async () => {
    const { ended, asked } = await run(blocked, part);
    assert.deepEqual(ended.ending, { ...blocked.ending, ofDocs: [1] });
    assert.deepEqual(asked, [ref]);
  });

  it('names none when no finding lies in the docs part', async () => {
    const { ended } = await run(blocked, {
      pages: [{ paths: ['README.md'], describes: ['src/**'] }],
    });
    assert.deepEqual(ended.ending, { ...blocked.ending, ofDocs: [] });
  });

  it('does not take a file that climbs out of the decisions folder for a doc', async () => {
    const climbing: AttemptEnd = {
      ending: {
        kind: 'blocked',
        blockerKind: 'findings',
        summary: 'Changes asked for',
        findings: [found('docs/adr/../../src/poll.ts'), found('docs/adr/0001-poll.md')],
      },
    };
    const { ended } = await run(climbing, part);
    assert.deepEqual(ended.ending, { ...climbing.ending, ofDocs: [1] });
  });

  it('does not take a file that climbs out of a page’s paths for a doc: regression test', async () => {
    const climbing: AttemptEnd = {
      ending: {
        kind: 'blocked',
        blockerKind: 'findings',
        summary: 'Changes asked for',
        findings: [found('docs/design/../../src/notes.md'), found('docs/design/notes.md')],
      },
    };
    const { ended } = await run(climbing, part);
    assert.deepEqual(ended.ending, { ...climbing.ending, ofDocs: [1] });
  });

  it('compares a finding’s file with the docs part by the case rule of the platform', async () => {
    const otherCase: AttemptEnd = {
      ending: {
        kind: 'blocked',
        blockerKind: 'findings',
        summary: 'Changes asked for',
        findings: [found('Docs/Design/Recipes/Tasting.md')],
      },
    };
    const folded = await run(otherCase, part, 'darwin');
    assert.deepEqual(folded.ended.ending, { ...otherCase.ending, ofDocs: [0] });
    const exact = await run(otherCase, part, 'linux');
    assert.deepEqual(exact.ended.ending, { ...otherCase.ending, ofDocs: [] });
  });

  it('passes the end as it was when the batch has no docs part', async () => {
    const { ended, asked } = await run(blocked, undefined);
    assert.deepEqual(ended, blocked);
    assert.deepEqual(asked, [ref]);
  });

  it('passes a succeeded end with no output as it was, without reading the docs part', async () => {
    const done: AttemptEnd = { ending: { kind: 'succeeded', output: null } };
    const { ended, asked } = await run(done, part);
    assert.deepEqual(ended, done);
    assert.deepEqual(asked, []);
  });

  it('passes an end blocked on another kind as it was, without reading the docs part', async () => {
    const other: AttemptEnd = {
      ending: { kind: 'blocked', blockerKind: 'environment', summary: 'No network' },
    };
    const { ended, asked } = await run(other, part);
    assert.deepEqual(ended, other);
    assert.deepEqual(asked, []);
  });

  it('passes an end blocked on findings with none listed as it was', async () => {
    const bare: AttemptEnd = {
      ending: { kind: 'blocked', blockerKind: 'findings', summary: 'Changes asked for' },
    };
    const { ended, asked } = await run(bare, part);
    assert.deepEqual(ended, bare);
    assert.deepEqual(asked, []);
  });

  it('starts the attempt on the runner it wraps and reports that runner’s progress', () => {
    const inner = runnerEnding(blocked);
    const runner = markDocsFindings({ runner: inner, docsOf: async () => part });
    runner.start(start);
    assert.deepEqual(inner.started, [start]);
    assert.equal(runner.progress(ref), progress);
    assert.equal(runner.progress({ ...ref, batchId: 'b2' }), undefined);
  });

  it('stops the attempt on the runner it wraps', () => {
    let stopped = 0;
    const runner = markDocsFindings({
      runner: {
        start: () => ({ ended: Promise.resolve(blocked), stop: () => void stopped++ }),
        progress: () => undefined,
      },
      docsOf: async () => part,
    });
    runner.start(start).stop();
    assert.equal(stopped, 1);
  });
});

describe('docsPartReader', () => {
  const events: Event[] = [
    eventBuilders['batch.ordered']({
      batchId: 'b1',
      order: { issue: 100 },
      routeBy: '2026-12-31T00:00:00.000Z',
    }),
    recipeChosenBy.label({ batchId: 'b1', recipe: 'pint', reason: 'x' }),
    scheduledAttempt('implement', 1),
    startedAttempt('implement', 1, BASE),
  ];
  const readerOf = (at: MapRead, asked: string[] = []) =>
    docsPartReader({
      state: () => fold(events),
      repository: (batchId) => (batchId === 'b1' ? 'acme/api' : 'acme/other'),
      mapAt: async (repo, commit) => {
        asked.push(`${repo}@${commit}`);
        return at;
      },
    });

  it('reads the docs part of the map where the batch started, in the batch’s repository', async () => {
    const asked: string[] = [];
    assert.deepEqual(await readerOf(docsMapOf(part), asked)(ref), part);
    assert.deepEqual(asked, [`acme/api@${BASE}`]);
  });

  it('reads none when the map has no docs part', async () => {
    assert.equal(await readerOf(docsMapOf())(ref), undefined);
  });

  it('reads none for a batch the state does not know', async () => {
    const asked: string[] = [];
    assert.equal(await readerOf(docsMapOf(part), asked)({ ...ref, batchId: 'nope' }), undefined);
    assert.deepEqual(asked, []);
  });
});
