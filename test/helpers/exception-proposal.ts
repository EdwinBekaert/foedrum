// A do-not-apply-when proposal, as a cropper writes it and as the store keeps it, for the tests of
// the exception: the defaults are one the schemas accept, and a test names only the fields it cares about.

import type { LearningProposal } from '../../src/schemas/learning-list.ts';
import type { Lesson } from '../../src/schemas/lesson.ts';
import { cite } from './learning-store.ts';

type Exception = Extract<LearningProposal, { kind: 'exception' }>;
type StoredException = Extract<Lesson, { kind: 'exception' }>;

/** The proposal of an exception for the Brewery's rule `poll-rule`; `more` changes its fields. */
export const exceptionProposal = (more: Partial<Exception> = {}): Exception => ({
  id: 'poll-not-for-a-fake',
  kind: 'exception',
  text: 'a fake stands in for the clock',
  repo: 'brewery',
  rule: 'poll-rule',
  case: 'batches 1-1 and 2-1',
  sources: [cite('1-1'), cite('2-1')],
  ...more,
});

/** The same exception as the store keeps it. */
export const exceptionLesson = (more: Partial<StoredException> = {}): Lesson => ({
  ...exceptionProposal(),
  ...more,
});
