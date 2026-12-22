// The docs step's skip when a code round left it docs findings: an attempt no route scheduled runs
// though nothing described changed since the step last ran, so the findings are read. It is skipped
// as before when the findings round named no doc, or when no code round answered that round.
// Folded from events; git is a fake.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createDocsSkip, type DocsPart } from '../../src/engine/docs-step.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { roundRef, scheduledAttempt } from '../helpers/commit-round-events.ts';
import { docsMapOf } from '../helpers/docs-map.ts';
import { findingsRecorded, head, ran, running } from '../helpers/docs-round.ts';

const part: DocsPart = { pages: [{ paths: ['README.md'], describes: ['src/cli/**'] }] };
const ROUTE = { from: 'taste', why: 'findings' } as const;

const blockedTaste = (ofDocs: readonly number[]): Event =>
  findingsRecorded(
    roundRef('taste', 1),
    [{ file: 'README.md', severity: 'minor', why: 'out of date', introduced: true }],
    ofDocs,
  );

/** The batch whose docs step ran once, then its Taster ended on a finding; `after` follows. */
const events = (ofDocs: readonly number[], after: readonly Event[]): Event[] => [
  ...head('pint'),
  ...ran('implement', 1),
  ...ran('docs', 1),
  ...running('taste'),
  blockedTaste(ofDocs),
  ...after,
  scheduledAttempt('docs', 2),
];

/** How the second docs attempt is skipped, when nothing changed since the first. */
const skipOf = async (log: readonly Event[]) =>
  createDocsSkip({
    state: () => fold([...log]),
    docsStep: ({ stepId }) => stepId === 'docs',
    repository: () => 'acme/api',
    keptIn: () => 'repo',
    mapAt: async () => docsMapOf(part),
    git: async () => ({ code: 0, stdout: '', stderr: '' }),
    clone: () => join('/work', 'clone.git'),
  })(roundRef('docs', 2));

describe('the docs step with docs findings left to it', () => {
  it('runs though nothing described changed since it last ran', async () => {
    assert.equal(await skipOf(events([0], ran('implement', 2, ROUTE))), undefined);
  });

  it('runs when the later child of a group’s round named a doc and the child before it none', async () => {
    const fromCorrectness = { from: 'correctness', why: 'findings' } as const;
    const log: Event[] = [
      ...head('pint'),
      ...ran('implement', 1),
      ...ran('docs', 1),
      ...running('correctness'),
      ...running('security'),
      findingsRecorded(
        roundRef('correctness', 1),
        [{ file: 'src/poll.ts', severity: 'minor', why: 'no deadline', introduced: true }],
        [],
      ),
      findingsRecorded(
        roundRef('security', 1),
        [{ file: 'README.md', severity: 'minor', why: 'out of date', introduced: true }],
        [0],
      ),
      ...ran('implement', 2, fromCorrectness),
      scheduledAttempt('docs', 2),
    ];
    assert.equal(await skipOf(log), undefined);
  });

  it('is skipped as before when the findings round named no doc', async () => {
    assert.deepEqual(await skipOf(events([], ran('implement', 2, ROUTE))), {
      when: 'no doc describes the change',
    });
  });

  it('is skipped as before when no code round answered the findings round', async () => {
    assert.deepEqual(await skipOf(events([0], [])), { when: 'no doc describes the change' });
  });
});
