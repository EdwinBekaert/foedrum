// What a fix round that asks for main is told (#2124), and which blocked out docs carry findings to
// match a dismissal. Pure: the route input from a folded batch, and settleAttempt.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { routeOf } from '../../src/brewers/attempt-routes.ts';
import { attemptLimits } from '../../src/brewers/attempt-session.ts';
import { settleAttempt } from '../../src/engine/brewer-runner.ts';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import { readDoc } from '../../src/schemas/read.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';
import { attemptStartedAt } from '../helpers/gauge-attempts.ts';
import { attemptOf, batchOf } from '../helpers/rewind-events.ts';
import { stepLimits } from '../helpers/step-limits.ts';

const base = 'e'.repeat(40);
const merged = 'f'.repeat(40);

describe('routeOf a findings round that asks for main (#2124)', () => {
  const batch = batchOf([
    ...attemptOf(
      'implement',
      1,
      {},
      { kind: 'failed', retryable: false, reason: 'blocked (findings): the older test is wrong' },
    ),
    ...attemptStartedAt('gauge', 1, 'a'.repeat(40), {
      route: { from: 'implement', why: 'findings', needsBase: true },
    }),
  ]);
  const ref = { batchId: '12-1', stepId: 'gauge', attempt: 1 };
  const told = /At this step's start, the base at e{40} merged into this worktree/;

  it('says that the base is merged into its worktree', () => {
    const planned = routeOf(
      batch,
      ref,
      () => undefined,
      () => ({ base, merged }),
    );
    assert.match(planned?.text ?? '', told);
  });

  it('says nothing of the base when its start recorded no merge', () => {
    const planned = routeOf(batch, ref, () => undefined);
    assert.match(planned?.text ?? '', /Step implement ended/);
    assert.doesNotMatch(planned?.text ?? '', /the base/);
  });
});

describe('the rounds that start with a merge of the base, as the design lists them (#2148)', () => {
  it('names the findings round that asked for the base', () => {
    const doc = readFileSync(
      join(import.meta.dirname, '..', '..', 'docs', 'design', 'engine', 'worktrees.md'),
      'utf8',
    );
    const line = doc
      .split('\n')
      .find((each) => each.includes('merges the base after its worktree is made'));
    assert.ok(line !== undefined, 'no line lists the rounds that start with a merge');
    assert.match(line, /\bneedsBase\b/);
  });
});

describe('the plan of a findings round that asks for main (#2124)', () => {
  /** The limits of the Gauger's round the Cellarman's findings sent back, asking for main or not. */
  const limits = (asked: { needsBase?: true }) =>
    stepLimits(
      [
        eventBuilders['batch.ordered'](),
        recipeChosenBy.label({ recipe: 'pint' }),
        eventBuilders['step.scheduled']({ stepId: 'implement' }),
        eventBuilders['step.started']({ stepId: 'implement' }),
        eventBuilders['step.finished']({
          stepId: 'implement',
          outcome: { kind: 'failed', retryable: false, reason: 'blocked (findings): main' },
        }),
        eventBuilders['step.scheduled']({
          stepId: 'gauge',
          route: { from: 'implement', why: 'findings', ...asked },
        }),
      ],
      'gauge',
      1,
    );

  it('lets the round commit nothing, since the merge may be all it needed', () => {
    assert.equal(limits({ needsBase: true }).mayCommitNothing, true);
  });

  it('asks a commit of a findings round that did not ask for main', () => {
    assert.equal(limits({}).mayCommitNothing, undefined);
  });
});

describe('the findings of a blocked end (#2124)', () => {
  /** How the runner settles the out doc of an audit that holds `frontmatter`. */
  const audited = (frontmatter: Record<string, unknown>) => {
    const read = readDoc(
      `---\n${JSON.stringify({
        name: 'auditor',
        description: 'Audits.',
        version: 1,
        inputs: [],
        output: { doc: 'audit.md', schema: 'audit' },
        produces: 'report',
        tools: { allow: ['read'], deny: [] },
        access: 'read',
        tree: 'task',
        deadline: '20m',
        maxAttempts: 2,
      })}\n---\nAudit.\n`,
      BrewerFrontmatter,
    );
    assert.ok(read.valid, read.valid ? '' : read.reason);
    return settleAttempt(
      {
        exit: { kind: 'exited', code: 0 },
        outDoc: outDoc(frontmatter),
        denials: 0,
        deniedTools: [],
        turns: 1,
      },
      attemptLimits({ brewer: read.frontmatter }),
    );
  };
  const asks = { status: 'blocked', summary: 'The audit asks for changes' };

  for (const [what, listed] of [
    ['lists an empty list of them', { findings: [] }],
    ['has no list of them', {}],
  ] as const) {
    it(`refuses a blocked audit that ${what}, so the audit runs again`, () => {
      const ending = audited({ ...asks, blockerKind: 'findings', ...listed });
      assert.ok(ending.kind === 'failed', JSON.stringify(ending));
      assert.equal(ending.retryable, true);
      assert.match(ending.reason, /^the out doc audit\.md is invalid: .*findings/);
    });
  }

  it('takes an audit blocked on its environment that lists no findings', () => {
    assert.deepStrictEqual(audited({ ...asks, blockerKind: 'environment' }), {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: 'The audit asks for changes',
    });
  });

  it('takes an audit that is done and lists no findings', () => {
    const ending = audited({ status: 'done', summary: 'Nothing to change' });
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });
});
