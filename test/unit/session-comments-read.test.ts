// What a prove attempt reads again of its source's session (ADR 1797c): the comment marks of the
// attempts of the session up to the source, the highest id per issue, and the attempt that started the
// session, by its worktree or, for a Brewery order, its checkouts. Folded events only; no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { commentsReadBy, highestHeard, startedBy } from '../../src/engine/session-resume.ts';
import type { Event, HeardComments } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

const session = ['3c4d5e6f', 'd9cb', '469f', 'a165', '70867728953b'].join('-');
const other = ['4d5e6f70', 'd9cb', '469f', 'a165', '70867728954c'].join('-');
const mark = (id: number, issue = 12, repo = 'acme/brewery'): HeardComments => ({
  repo,
  issue,
  id,
});

interface Run {
  attempt: number;
  session: string;
  resumes?: boolean;
  /** It ran in a folder of checkouts, as a Brewery order's attempt does, and made no worktree. */
  checkouts?: boolean;
  heard?: HeardComments[];
  /** It started and did not finish. */
  open?: boolean;
}

/** Batch 12-1 whose step `note` ran each of `runs`, in the order given. */
const batchOf = (runs: Run[]) => {
  const events: Event[] = [
    eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 } }),
    recipeChosenBy.label({ batchId: '12-1', recipe: 'amber', reason: 'label' }),
    ...runs.flatMap((run): Event[] => {
      const ref = { batchId: '12-1', stepId: 'note', attempt: run.attempt };
      const folder = join('/work', `note-${run.attempt}`);
      const where =
        run.checkouts === true
          ? { checkouts: [{ repo: 'acme/api', path: folder, commit: 'e'.repeat(40) }] }
          : {
              worktree: {
                repo: 'acme/api',
                path: folder,
                branch: `foedrum/12-1/note/${run.attempt}`,
                commit: 'e'.repeat(40),
              },
            };
      return [
        eventBuilders['step.scheduled']({
          ...ref,
          ...(run.resumes === true ? { retry: true } : {}),
        }),
        eventBuilders['step.started']({
          ...ref,
          session: {
            id: run.session,
            agent: 'claude_sub',
            worktree: folder,
            ...(run.resumes === true ? { resumes: run.session } : {}),
          },
          ...(run.resumes === true ? {} : where),
        }),
        ...(run.open === true
          ? []
          : [
              eventBuilders['step.finished']({
                ...ref,
                ...(run.heard === undefined ? {} : { commentsHeard: run.heard }),
              }),
            ]),
      ];
    }),
  ];
  const batch = fold(events).batches.get('12-1');
  assert.ok(batch);
  return batch;
};

const ref = (attempt: number, stepId = 'note') => ({ batchId: '12-1', stepId, attempt });

describe('commentsReadBy: the marks a prove attempt reads of its source (ADR 1797c)', () => {
  it('gives an attempt that is not resumed its own marks, not those of a later attempt of its session', () => {
    const batch = batchOf([
      { attempt: 1, session, heard: [mark(5)] },
      { attempt: 2, session, resumes: true, heard: [mark(9)] },
    ]);
    assert.deepEqual(commentsReadBy(batch, ref(1)), [mark(5)]);
  });

  it('gives an attempt that is not resumed and recorded none no marks', () => {
    const batch = batchOf([{ attempt: 1, session }]);
    assert.deepEqual(commentsReadBy(batch, ref(1)), []);
  });

  it('gives a resumed attempt the marks of the attempts of its session up to it, of no other session', () => {
    const batch = batchOf([
      { attempt: 1, session: other, heard: [mark(40)] },
      { attempt: 2, session, heard: [mark(5)] },
      { attempt: 3, session, resumes: true, heard: [mark(7)] },
      { attempt: 4, session, resumes: true, heard: [mark(11)] },
    ]);
    assert.deepEqual(commentsReadBy(batch, ref(3)), [mark(5), mark(7)]);
  });

  it('gives an attempt that did not finish, and one the batch does not hold, no marks', () => {
    const batch = batchOf([
      { attempt: 1, session, heard: [mark(5)] },
      { attempt: 2, session, resumes: true, open: true },
    ]);
    assert.deepEqual(commentsReadBy(batch, ref(2)), []);
    assert.deepEqual(commentsReadBy(batch, ref(3)), []);
    assert.deepEqual(commentsReadBy(batch, ref(1, 'other')), []);
  });
});

describe('highestHeard: the highest comment id per issue', () => {
  it('keeps the highest of the marks of one issue, whatever their order, and one entry per issue', () => {
    const heard = highestHeard([
      mark(7),
      mark(3, 13),
      mark(9),
      mark(5),
      mark(2, 13),
      mark(4, 12, 'ACME/Brewery'),
    ]);
    assert.deepEqual(
      [...heard],
      [
        ['acme/brewery#12', 9],
        ['acme/brewery#13', 3],
      ],
    );
  });
});

describe('startedBy: the attempt that started the session a source resumes (ADR 1797c)', () => {
  it('gives a resumed attempt the attempt that made the worktree of its session, not one of another session', () => {
    const batch = batchOf([
      { attempt: 1, session: other },
      { attempt: 2, session },
      { attempt: 3, session, resumes: true },
      { attempt: 4, session, resumes: true },
    ]);
    assert.deepEqual(startedBy(batch, ref(4)), ref(2));
  });

  it('gives a resumed attempt of a Brewery order the attempt that made the checkouts of its session', () => {
    const batch = batchOf([
      { attempt: 1, session, checkouts: true },
      { attempt: 2, session, resumes: true },
      { attempt: 3, session, resumes: true },
    ]);
    assert.deepEqual(startedBy(batch, ref(3)), ref(1));
  });

  it('gives an attempt that is not resumed itself, and one that did not finish', () => {
    const batch = batchOf([
      { attempt: 1, session },
      { attempt: 2, session, resumes: true, open: true },
    ]);
    assert.deepEqual(startedBy(batch, ref(1)), ref(1));
    assert.deepEqual(startedBy(batch, ref(2)), ref(2));
  });

  it('gives an attempt the batch does not hold, and no batch, itself', () => {
    const batch = batchOf([{ attempt: 1, session }]);
    assert.deepEqual(startedBy(batch, ref(1, 'other')), ref(1, 'other'));
    assert.deepEqual(startedBy(undefined, ref(1)), ref(1));
  });
});
