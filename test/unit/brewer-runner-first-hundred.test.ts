import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type AttemptLimits, settleAttempt } from '../../src/engine/brewer-runner.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';

describe('settleAttempt: the findings of a route a no-commit round answers (#1755)', () => {
  const start = 'c0ffee0'.padEnd(40, '1');
  const placed = (count: number) =>
    Array.from({ length: count }, (_, at) => ({ file: `src/f${at + 1}.ts`, line: at + 1 }));
  const settle = (route: { file: string; line: number }[], answered: typeof route) => {
    const dispositions = answered.map((place) => ({
      disposition: 'dismissed',
      why: 'src/wait.ts:12 is the order’s own cap',
      ...place,
    }));
    const limits: AttemptLimits = {
      outDoc: { file: 'plan.md', schema: OutDocFrontmatter },
      maxTurns: 100,
      maxDenials: 5,
      commitsSince: start,
      findingsRoute: { from: 'security', findings: route },
    };
    return settleAttempt(
      {
        exit: { kind: 'exited', code: 0 },
        outDoc: outDoc({ status: 'done', summary: 'Dismissed', dispositions }),
        denials: 0,
        deniedTools: [],
        turns: 10,
        commits: { kind: 'counted', count: 0 },
      },
      limits,
    );
  };

  it('is a divergence when the 100 dispositions answer findings 2 to 101 and the first has none', () => {
    const found = placed(101);
    const ending = settle(found, found.slice(1));
    assert.equal(ending.kind, 'blocked', JSON.stringify(ending));
    if (ending.kind === 'blocked') assert.equal(ending.blockerKind, 'divergence');
  });

  it('succeeds when the 100 dispositions answer findings 1 to 100', () => {
    const found = placed(101);
    assert.equal(settle(found, found.slice(0, 100)).kind, 'succeeded');
  });
});
