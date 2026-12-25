// A stop in the first tick of a brew that came to apply what an ended batch leaves due: none of it
// is applied, so brew claims none of it. runBrew over an in-memory store and a fake GitHub; no
// process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runBrew } from '../../src/cli/brew.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { brewFixture, request, t0 } from '../helpers/brew-fixture.ts';
import { eventBuilders } from '../helpers/events.ts';
import { behave } from '../helpers/fake-brewer-runner.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';

describe('runBrew stopped before it applies what an ended batch leaves due', () => {
  const f = brewFixture();

  /** Brews `issue`, stopped as its first tick flushes the state branch: the exit code. */
  const brewStopped = (issue: number): Promise<number> => {
    const stop = new AbortController();
    const shell = f.shell(behave.succeed(), {
      signal: stop.signal,
      stateBranch: () => ({
        start: async () => ({ decision: 'ready' }),
        flush: async () => {
          stop.abort();
          return { kind: 'unchanged' };
        },
      }),
    });
    return runBrew(f.setup, shell, { ...request, target: { issue } });
  };

  it('says it stopped, not that it closed the Brewery issue of a merged batch: exit 1', async () => {
    const pull = 'https://github.com/acme/brewery/pull/101';
    f.api = fakeGitHubApi({
      login: 'ann',
      issues: {},
      instead: (method, { pathname }) =>
        method === 'GET' && pathname === '/repos/acme/brewery/pulls/101'
          ? { status: 200, body: { state: 'closed', merged: true } }
          : undefined,
    });
    const order = { issue: 12 };
    const routeBy = new Date(t0.getTime() + 3_600_000).toISOString();
    f.store.withTransaction((tx) => {
      tx.append(eventBuilders['batch.ordered']({ batchId: '12-1', order, routeBy }));
      tx.append(eventBuilders['batch.on_tap']({ batchId: '12-1', pullRequests: [pull] }));
    });
    assert.equal(await brewStopped(12), 1, f.lines.join('\n'));
    assert.match(f.lines.at(-1) ?? '', /^foedrum brew: stopped; #12 on tap/);
    assert.ok(!f.lines.some((line) => line.includes('closed')), f.lines.join('\n'));
  });

  it('says it stopped, not that it released the claim of a cancelled batch: exit 1', async () => {
    f.api = fakeGitHubApi({ login: 'ann', issues: {} });
    const issue = (command: Parameters<ReturnType<typeof f.log>['issue']>[0]) =>
      assert.equal(f.log().issue(command, t0).kind, 'accepted', JSON.stringify(command));
    issue({ kind: 'order', batchId: 'web-7', order: { issue: 7, repo: 'acme/web' } });
    const key = effectKey.encode({ batchId: 'web-7', effect: 'order.issue' });
    issue({ kind: 'record', event: eventBuilders['effect.applied']({ key, result: 40 }) });
    issue({ kind: 'cancel', batchId: 'web-7', by: 'ann', via: 'terminal' });
    assert.equal(await brewStopped(40), 1, f.lines.join('\n'));
    assert.match(f.lines.at(-1) ?? '', /^foedrum brew: stopped; #40 cancelled/);
    assert.ok(!f.lines.some((line) => line.includes('released')), f.lines.join('\n'));
  });
});
