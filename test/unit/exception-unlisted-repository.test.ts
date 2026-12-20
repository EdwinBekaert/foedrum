// A do-not-apply-when proposal for a repository the Brewery does not list is left out and named,
// whatever the rule file its layer holds. Pure: plain data in, a plan out; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { planLearningChanges } from '../../src/engine/learning-changes.ts';
import type { Lesson } from '../../src/schemas/lesson.ts';
import { cite, storeOf } from '../helpers/learning-store.ts';

describe('an accepted do-not-apply-when proposal of an unlisted repository (#2061)', () => {
  const exception = (repo: string): Lesson =>
    ({
      id: 'poll-not-for-a-fake',
      kind: 'exception',
      text: 'a fake stands in for the clock',
      repo,
      rule: 'poll-rule',
      case: 'batches 1-1 and 2-1',
      sources: [cite('1-1'), cite('2-1')],
    }) as unknown as Lesson;

  const planOf = (lesson: Lesson) =>
    planLearningChanges({
      lessons: [lesson],
      accepted: [1],
      state: storeOf([
        { batch: '1-1', handover: [] },
        { batch: '2-1', handover: [] },
      ]),
      today: '2026-12-10',
      brewery: {},
      repositories: [{ repo: 'acme/web', houseYeast: 'repo', files: {} }],
    });

  it('leaves it out, naming the repository, and writes nothing', () => {
    const planned = planOf(exception('other/site'));
    assert.deepEqual(planned.changes, []);
    assert.equal(planned.leftOut[0]?.id, 'poll-not-for-a-fake');
    assert.match(
      planned.leftOut[0]?.why ?? '',
      /repository other\/site is not one the Brewery lists/,
    );
  });

  it('reaches the rule of a listed repository instead, which the folder lacks here', () => {
    const planned = planOf(exception('acme/web'));
    assert.match(
      planned.leftOut[0]?.why ?? '',
      /rule poll-rule is not in \.foedrum\/house-yeast\//,
    );
  });
});
