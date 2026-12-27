// How many reads of held tickets' blockers run at once: each is a `gh` process. A fake tracker;
// nothing reaches GitHub.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { readHeldTickets } from '../../src/cli/overview.ts';
import type { TargetTracker } from '../../src/engine/intake.ts';
import type { TargetIssue } from '../../src/engine/issue-claims.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import { breweryConfig } from '../helpers/brewery-config.ts';

describe("the read of the held tickets' blockers", () => {
  it('runs ten at once, then the rest, and lists the tickets in their order', async () => {
    const numbers = Array.from({ length: 12 }, (_, at) => at + 1);
    const issue = (number: number): TargetIssue => ({
      number,
      state: 'open',
      pullRequest: false,
      labels: ['needs-refinement'],
      milestone: undefined,
      assignees: [],
      author: 'ann',
      created: '2026-10-01T09:00:00Z',
      blockedBy: 1,
    });
    const waiting: (() => void)[] = [];
    const tracker: TargetTracker = {
      issues: async () => numbers.map(issue),
      pullRequest: async (url) => assert.fail(`no read of ${url}`),
      labelsAdded: async () => assert.fail('no read of labels'),
      blockers: () => {
        const answer = Promise.withResolvers<[]>();
        waiting.push(() => answer.resolve([]));
        return answer.promise;
      },
    };
    const config = () =>
      BreweryConfig.parse(breweryConfig({ brewery: 'acme/brewery', users: ['ann'] }));
    const read = readHeldTickets({ config, queue: () => ({ tracker }) });
    const answerAll = async (): Promise<number> => {
      await setImmediate();
      const asked = waiting.splice(0);
      for (const answer of asked) answer();
      return asked.length;
    };

    assert.equal(await answerAll(), 10);
    assert.equal(await answerAll(), 2);
    const { held, unread } = await read;
    assert.deepEqual(
      held.map(({ number }) => number),
      numbers,
    );
    assert.deepEqual(unread, []);
  });
});
