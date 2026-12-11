// The issues serve says it holds are the ones the latest pass held (#1753, ADR 0456), through
// runServe: an issue that is closed or loses its label is no longer held, though no order was
// made for it. serve's shell of serve.test.ts over a fake GitHub and a clock that each wait moves by
// one pass.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { type FakeApiIssue, fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { config, local, serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

const OPEN = "1 order is open, the Brewery's openOrders";

describe('runServe: the issues the intake holds, as the latest pass held them (#1753)', () => {
  const f = serveFixture();

  /**
   * Serves three issues of the Brewery with one order open: #12 is ordered, #13 and #14 are held.
   * `change` runs once, after the second wait, on the issue of #13 and the fake GitHub it is in.
   */
  const served = async (change: (issue: FakeApiIssue) => void) => {
    f.store = { ...openSqliteEventStore(':memory:'), close: () => {} };
    const result = serveSetup(
      serveInputs({
        files: {
          ...serveInputs().files,
          config: config({ concurrency: 3, openOrders: 1 }, {}),
          local: local({ workRoot: f.dir.path }),
        },
      }),
    );
    f.setup = result.kind === 'ready' ? result.setup : assert.fail(JSON.stringify(result));
    // A recipe the Brewery lacks: the first batch stays Ordered, its order open, and holds the rest.
    const github = fakeGitHubApi({
      login: 'ann',
      issues: {
        'acme/brewery': [12, 13, 14].map((number) => ({
          number,
          labels: ['recipe:pint'],
          author: 'ann',
        })),
      },
    });
    let now = t0.getTime();
    let changed = false;
    const waits = () => f.calls.filter((call) => call === 'wait').length;
    const shell = f.shell({
      fetch: github.fetch,
      clock: () => new Date(now),
      // One tick is one default pollEvery (60 s), so each wait is followed by a pass.
      wait: async () => {
        f.calls.push('wait');
        now += 60_000;
        // Lets the pass underway go on between ticks, as the real wait does.
        await new Promise((resolve) => setTimeout(resolve, 1));
        if (waits() === 2 && !changed) {
          changed = true;
          const issue = github.issue('acme/brewery', 13);
          if (issue === undefined) assert.fail('issue 13');
          change(issue);
        }
        if (waits() >= 5) f.controller.abort();
      },
    });
    assert.equal(await runServe(f.setup, shell), 0, f.lines.join('\n'));
    return f.lines.filter((line) => /issues? waits?:/.test(line));
  };

  it('says the line again, without an issue that was closed, though no order was made for it', async () => {
    const lines = await served((issue) => {
      issue.state = 'closed';
    });
    assert.deepStrictEqual(lines, [
      `foedrum serve: 2 issues wait: ${OPEN} (Acme/Brewery#13, Acme/Brewery#14)`,
      `foedrum serve: 1 issue waits: ${OPEN} (Acme/Brewery#14)`,
    ]);
  });

  it('says the line again, without an issue that lost its label, though no order was made for it', async () => {
    const lines = await served((issue) => {
      issue.labels.length = 0;
    });
    assert.deepStrictEqual(lines, [
      `foedrum serve: 2 issues wait: ${OPEN} (Acme/Brewery#13, Acme/Brewery#14)`,
      `foedrum serve: 1 issue waits: ${OPEN} (Acme/Brewery#14)`,
    ]);
  });
});
