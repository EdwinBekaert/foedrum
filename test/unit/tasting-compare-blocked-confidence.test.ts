// A Taster blocked by its findings keeps the confidence its out doc gave each finding (#817, ADR 0817):
// the engine's record of it holds none, so the comparison reads it from the doc in the transcript.

import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { type DocOf, recordOf } from '../../scripts/tasting-compare/core.ts';
import { docsOf, realRecordOf, seededRecordOf } from '../../scripts/tasting-compare/real.ts';
import type { Event, RecordedFindings } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { finding as found, kept as recordedFindings } from '../helpers/lens-events.ts';
import { stored as withoutConfidence } from '../helpers/stored-finding.ts';

const WORKTREE = resolve('scratch', 'attempts', 'taste', '1');
const AT = '2026-10-15T12:00:00.000Z';

/** An event as a run's store holds it. */
const stored = (event: Event) => ({ event });

/** The finding the engine recorded: its text on one line, as `cutFindingText` leaves it. */
const KEPT = { ...found('src/a.ts', 3), why: 'the wrong condition' };

/** A Taster's out doc with `findings`. */
const docOf = (...findings: object[]): string =>
  `---\n${JSON.stringify({ status: 'done', summary: 'x', assumptions: [], verdict: 'changes', findings })}\n---\nI read the diff.\n`;

/** A blocked Taster's events: its step started in `session`, and finished with `recorded`, `KEPT` by default. */
const blockedEvents = (
  stepId: string,
  attempt: number,
  session: string,
  recorded: RecordedFindings = recordedFindings(0, KEPT),
) => [
  stored(
    eventBuilders['step.started']({
      at: AT,
      batchId: '1-1',
      stepId,
      attempt,
      session: { id: session, agent: 'claude_sub', worktree: WORKTREE },
    }),
  ),
  stored(
    eventBuilders['step.finished']({
      at: AT,
      batchId: '1-1',
      stepId,
      attempt,
      outcome: {
        kind: 'failed',
        retryable: false,
        reason: 'blocked (findings): it asks for changes',
      },
      findings: recorded,
    }),
  ),
];

const confidenceOf = (docOfAttempt: DocOf | undefined): number | undefined =>
  recordOf(blockedEvents('taste', 1, 's1'), 'together-7', docOfAttempt).attempts[0]?.findings[0]
    ?.confidence;

describe('a Taster blocked by its findings, read with its out doc', () => {
  it('takes each finding its confidence from the doc finding that has its line, severity, text and file', () => {
    // Each other finding differs from `KEPT` in one field only, and comes first.
    const doc = docOf(
      { ...KEPT, line: 4, confidence: 0.1 },
      { ...KEPT, severity: 'minor', confidence: 0.2 },
      { ...KEPT, why: 'another reason', confidence: 0.3 },
      { ...KEPT, file: 'src/b.ts', confidence: 0.4 },
      { ...KEPT, why: 'the wrong\n  condition', confidence: 0.9 },
    );
    assert.equal(
      confidenceOf(() => doc),
      0.9,
    );
  });

  it('matches a finding about the change as a whole, which has no file', () => {
    const { file: _file, ...whole } = KEPT;
    const events = blockedEvents('taste', 1, 's1', { kept: [withoutConfidence(whole)], more: 0 });
    const doc = docOf({ ...KEPT, confidence: 0.2 }, { ...whole, confidence: 0.7 });
    const [attempt] = recordOf(events, 'together-7', () => doc).attempts;
    assert.equal(attempt?.findings[0]?.confidence, 0.7);
  });

  it('leaves a finding the doc does not hold without a confidence', () => {
    assert.equal(
      confidenceOf(() => docOf({ ...KEPT, line: 9, confidence: 0.5 })),
      undefined,
    );
  });

  it('leaves a finding the schema refuses in the doc, one with no confidence, unmatched', () => {
    const { confidence: _confidence, ...without } = KEPT;
    assert.equal(
      confidenceOf(() => docOf(without)),
      undefined,
    );
  });

  it('leaves its findings without one when the doc has no frontmatter, or there is none', () => {
    assert.equal(
      confidenceOf(() => 'no frontmatter here'),
      undefined,
    );
    assert.equal(
      confidenceOf(() => undefined),
      undefined,
    );
    assert.equal(confidenceOf(undefined), undefined);
  });

  it('asks the doc of the attempt the finished event names', () => {
    const asked: [string, number][] = [];
    recordOf(blockedEvents('taste', 2, 's2'), 'together-7', (stepId, attempt) => {
      asked.push([stepId, attempt]);
      return undefined;
    });
    assert.deepEqual(asked, [['taste', 2]]);
  });
});

/** A transcript of a session that wrote `doc` to its out doc with one call. */
const transcriptOf = (doc: string): string =>
  [
    JSON.stringify({
      type: 'assistant',
      message: {
        model: 'claude-sonnet-5-5',
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_1',
            name: 'Write',
            input: { file_path: 'taste.md', content: doc },
          },
        ],
      },
    }),
    JSON.stringify({
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'written' }],
      },
    }),
    '',
  ].join('\n');

describe('the out docs of a run, from its sessions’ transcripts', () => {
  const events = [
    ...blockedEvents('correctness', 1, 's1'),
    ...blockedEvents('correctness', 2, 's2'),
  ];
  const first = docOf({ ...KEPT, confidence: 0.3 });
  const second = docOf({ ...KEPT, confidence: 0.6 });
  const transcripts = new Map([
    ['s1', transcriptOf(first)],
    ['s2', transcriptOf(second)],
  ]);

  it('gives each attempt of a step the doc of its own session', () => {
    const docOfAttempt = docsOf(events, (id) => transcripts.get(id));
    assert.equal(docOfAttempt('correctness', 1), first);
    assert.equal(docOfAttempt('correctness', 2), second);
  });

  it('gives none for an attempt with no session, with no transcript, or that wrote no doc', () => {
    const docOfAttempt = docsOf(events, (id) => (id === 's1' ? 'not a transcript' : undefined));
    assert.equal(docOfAttempt('correctness', 3), undefined);
    assert.equal(docOfAttempt('correctness', 2), undefined);
    assert.equal(docOfAttempt('correctness', 1), undefined);
  });

  it('puts the confidence on the findings of a real run’s blocked Taster', () => {
    const { attempts } = realRecordOf(events.slice(0, 2), (id) => transcripts.get(id));
    assert.equal(attempts[0]?.findings[0]?.confidence, 0.3);
  });

  it('puts the confidence on the findings of a seeded run’s blocked Taster', () => {
    const taste = new Map([['s3', transcriptOf(docOf({ ...KEPT, confidence: 0.45 }))]]);
    const { attempts } = seededRecordOf(blockedEvents('taste', 1, 's3'), 'together-7', (id) =>
      taste.get(id),
    );
    assert.equal(attempts[0]?.findings[0]?.confidence, 0.45);
  });
});
