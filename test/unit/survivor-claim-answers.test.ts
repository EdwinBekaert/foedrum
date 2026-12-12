// What a survivor finding's answer by a named test file changes outside the engine's check of it
// (#1810): the out doc's `fixed` disposition may name the test file, and a round sent back along
// Brett's survivors may end with no commit when every survivor is answered that way.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { noCommitAnswersOf } from '../../src/brewers/attempt-plan.ts';
import {
  type AttemptFacts,
  type AttemptLimits,
  settleAttempt,
} from '../../src/engine/brewer-runner.ts';
import { type Batch, fold } from '../../src/engine/fold.ts';
import type { Event, MutantRecord } from '../../src/schemas/events.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { BASE, BRETT, HEAD, T0 } from '../helpers/brett-mutated.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';

const TEST = 'test/unit/add.test.ts';
const place = { file: 'src/add.mjs', line: 1 };

const frontmatter = (disposition: Record<string, unknown>) => ({
  status: 'done',
  summary: 'Answered',
  dispositions: [{ ...place, ...disposition }],
});

describe('a fixed disposition names the test file that catches the survivor', () => {
  it('reads the test file the disposition names', () => {
    const read = OutDocFrontmatter.safeParse(frontmatter({ disposition: 'fixed', test: TEST }));
    assert.equal(read.success, true, read.error?.message);
    const [first] =
      read.success && read.data.status === 'done' ? (read.data.dispositions ?? []) : [];
    assert.deepStrictEqual(first, { ...place, disposition: 'fixed', test: TEST });
  });

  it('a test belongs to a fixed disposition only: a dismissed one that names a test is refused (regression test)', () => {
    const dismissed = { disposition: 'dismissed', why: 'a test catches it' };
    const read = OutDocFrontmatter.safeParse(frontmatter({ ...dismissed, test: TEST }));
    assert.equal(read.success, false);
    // The refusal is for the `test` key: an unknown key's issue lists it, a refined one's path ends in it.
    assert.deepStrictEqual(
      read.error?.issues.map(
        (issue) => issue.path.at(-1) === 'test' || ('keys' in issue && issue.keys.includes('test')),
      ),
      [true],
      read.error?.message,
    );
    const without = OutDocFrontmatter.safeParse(frontmatter(dismissed));
    assert.equal(without.success, true, without.error?.message);
  });
});

describe('settleAttempt, a round that answers survivors by a named test file', () => {
  const limits: AttemptLimits = {
    outDoc: { file: 'out.md', schema: OutDocFrontmatter },
    commitsSince: 'c0ffee0',
    findingsRoute: { from: 'brett', findings: [place] },
    answers: ['fixed'],
  };
  const facts = (disposition: Record<string, unknown>): AttemptFacts => ({
    exit: { kind: 'exited', code: 0 },
    outDoc: outDoc(frontmatter(disposition)),
    commits: { kind: 'counted', count: 0 },
    denials: 0,
    deniedTools: [],
    turns: 3,
  });

  it('ends done with no commit when a fixed disposition names the test file', () => {
    const ending = settleAttempt(facts({ disposition: 'fixed', test: TEST }), limits);
    assert.equal(ending.kind, 'succeeded');
  });

  it('is blocked, as a done without a commit is, when a fixed disposition names no test file', () => {
    const ending = settleAttempt(facts({ disposition: 'fixed' }), limits);
    assert.equal(ending.kind, 'blocked');
    assert.equal(ending.kind === 'blocked' ? ending.blockerKind : undefined, 'divergence');
  });
});

const worktree = (stepId: string, commit: string) => ({
  repo: 'acme/api',
  path: join('/work', 'acme.api', 'attempts', '12-1', stepId, '1'),
  branch: `foedrum/12-1/${stepId}/1`,
  commit,
});

const deadlineAt = '2026-11-03T12:20:00.000Z';

/** A batch whose step `from` was blocked with findings, and the Gauger's round sent back along them. */
const roundFrom = (from: string, mutants: readonly MutantRecord[]): Batch => {
  const ref = { ...BRETT, stepId: from };
  const events: Event[] = [
    eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
    recipeChosenBy.label({ batchId: '12-1', recipe: 'taste', reason: 'l' }),
    eventBuilders['step.scheduled']({ batchId: '12-1', stepId: 'implement', deadlineAt }),
    eventBuilders['step.started']({
      batchId: '12-1',
      stepId: 'implement',
      at: T0,
      worktree: worktree('implement', BASE),
    }),
    eventBuilders['step.finished']({
      batchId: '12-1',
      stepId: 'implement',
      at: T0,
      outcome: { kind: 'succeeded', output: null },
    }),
    eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
    eventBuilders['step.started']({ ...ref, at: T0, worktree: worktree(from, HEAD) }),
    eventBuilders['step.finished']({
      ...ref,
      at: T0,
      outcome: {
        kind: 'failed',
        retryable: false,
        reason: 'blocked (findings): the change has gaps',
      },
      ...(mutants.length === 0 ? {} : { mutants: [...mutants] }),
    }),
    eventBuilders['step.scheduled']({
      batchId: '12-1',
      stepId: 'gauge',
      deadlineAt,
      route: { from, why: 'findings' },
    }),
  ];
  const found = fold(events).batches.get('12-1');
  assert.ok(found, 'the events fold to no batch 12-1');
  return found;
};

const survivor: MutantRecord = {
  ...place,
  description: 'add subtracts',
  original: 'export const add = (a, b) => a + b;',
  replacement: 'export const add = (a, b) => a - b;',
  verdict: { kind: 'survived' },
  durationMs: 0,
};

describe('noCommitAnswersOf, a round sent back along Brett’s survivors', () => {
  const round = { batchId: '12-1', stepId: 'gauge', attempt: 1 };

  it('lets a fixed disposition answer a finding with no commit, beside dismissed and pre-existing', () => {
    const answers = noCommitAnswersOf(roundFrom('brett', [survivor]), round);
    assert.deepStrictEqual([...answers].sort(), ['dismissed', 'fixed', 'pre-existing']);
  });

  it('names dismissed and pre-existing alone for a round sent back along a Taster’s findings (regression test)', () => {
    const answers = noCommitAnswersOf(roundFrom('taste', []), round);
    assert.deepStrictEqual([...answers].sort(), ['dismissed', 'pre-existing']);
  });
});
