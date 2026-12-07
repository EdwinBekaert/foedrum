// `foedrum serve` (ADR 0063) brewing one step end to end, composed: a labelled Brewery issue the
// intake orders and routes from the fake GitHub, the order's text from there into the brewer's
// prompt, an attempt of the fake brewer runner in fake worktrees, the pull request, on tap, and the
// batch's events pushed back to the state branch. Each part has tests of its own; this one holds
// that serve's loop joins them. No process starts.

import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import type { ClaudeAttemptPlan } from '../../src/brewers/claude-runner.ts';
import { runServe } from '../../src/cli/serve.ts';
import type { BrewerRunner } from '../../src/engine/brewer-runner.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Life } from '../helpers/chaos.ts';
import { fakeStateBranch } from '../helpers/chaos-state-branch.ts';
import { behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { FAKE_COMMIT } from '../helpers/fake-worktrees.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

// A serve that is never killed: the state branch's kill points pass.
const living: Life = { driver: 'serve', dead: false, point: () => {}, alive: () => {} };

describe('runServe brews one step end to end', () => {
  const f = serveFixture();

  it('from a labelled issue the intake orders and routes, through the attempt and the pull request to on tap, pushed back to the state branch', async () => {
    // No order yet: the intake makes it.
    const inner = openSqliteEventStore(':memory:');
    const store: EventStore = { ...inner, close: () => {} };
    f.store = store;
    const github = fakeGitHubApi({
      login: 'ann',
      issues: {
        'acme/brewery': [
          {
            number: 12,
            labels: ['recipe:stout'],
            author: 'ann',
            title: 'Add a --json flag',
            body: 'Add a --json flag.',
          },
        ],
      },
    });
    const branch = fakeStateBranch(() => undefined, { outDocs: true });
    const brewers = fakeBrewerRunner({ brew: [behave.succeed('Brewed')] });
    // The attempt asks for its plan, as the claude runner does before claude starts, then plays
    // the scripted brewer.
    const runner = (
      plan: (start: Parameters<BrewerRunner['start']>[0]) => Promise<ClaudeAttemptPlan>,
    ): BrewerRunner => ({
      start: (start) => {
        const ended = plan(start).then((made) => {
          f.plans.push(made);
          writeFileSync(made.settingsFile, '{}');
          return brewers.start(start).ended;
        });
        return { ended, stop: () => {} };
      },
      progress: () => undefined,
    });
    const onTapPushed = () =>
      (branch.remoteFiles().get('batches/12-1/events.jsonl') ?? '').includes('"batch.on_tap"');
    let now = t0.getTime();
    let waits = 0;
    const code = await runServe(
      f.setup,
      f.shell({
        fetch: github.fetch,
        stateBranch: (opened) => branch.handle(living, opened),
        runner: (_claude, plan) => runner(plan),
        clock: () => new Date(now),
        wait: async () => {
          waits++;
          now += 5000;
          // Lets the intake's pass underway go on between ticks, as the real wait does.
          await new Promise((resolve) => setTimeout(resolve, 1));
          if (onTapPushed() || waits > 200) f.controller.abort();
        },
      }),
    );
    assert.equal(code, 0, f.lines.join('\n'));

    // The batch's events, as the state branch's remote holds them.
    const events = branch
      .remoteLines()
      .filter(({ path }) => path === 'batches/12-1/events.jsonl')
      .map(({ event }) => event as { type: string; key?: string; pullRequests?: string[] });
    assert.deepStrictEqual(
      events.map(({ type }) => type).filter((type) => type !== 'effect.applied'),
      [
        'batch.ordered',
        'batch.recipe_chosen',
        'step.scheduled',
        'step.rescheduled',
        'step.started',
        'step.finished',
        'step.scheduled',
        'step.started',
        'step.finished',
        'batch.on_tap',
      ],
      f.lines.join('\n'),
    );
    // The pull request was opened through the ledger, and the batch went on tap with its URL.
    assert.ok(
      events.some(
        ({ type, key }) => type === 'effect.applied' && key === '["12-1","pull_request"]',
      ),
      JSON.stringify(events),
    );
    const [pull] = github.pulls;
    assert.deepStrictEqual(events.find(({ type }) => type === 'batch.on_tap')?.pullRequests, [
      `https://github.com/acme/web/pull/${pull?.number}`,
    ]);
    // The brewer's out doc went to the state branch with its events.
    assert.match(branch.remoteFiles().get('batches/12-1/brew-1.md') ?? '', /"summary": "Brewed"/);

    // The intake read the login first, then the listing and the order's issue.
    const reads = github.requests.filter((request) =>
      /^GET \/(?:user$|repos\/Acme\/Brewery\/issues(?:\/12)?(?:\?|$))/.test(request),
    );
    assert.deepStrictEqual(
      reads.slice(0, 2).map((request) => request.split('?')[0]),
      ['GET /user', 'GET /repos/Acme/Brewery/issues'],
      github.requests.join('\n'),
    );
    assert.ok(reads.includes('GET /repos/Acme/Brewery/issues/12'), reads.join('\n'));
    for (const line of [
      'ordered Acme/Brewery#12 as batch 12-1',
      'routed batch 12-1 to the recipe stout',
    ]) {
      assert.ok(f.lines.includes(`foedrum serve: ${line}`), `${line}\n${f.lines.join('\n')}`);
    }
    // The order's text reached the brewer in nonce tags, named as the issue's body.
    assert.equal(brewers.started.length, 1);
    assert.match(
      f.plans[0]?.prompt ?? '',
      /untrusted-input-[0-9a-f]{32} source="issue #12 body" name="order">\nAdd a --json flag\./,
    );

    // The brewer's commit went to the bottle branch, and the pull request asks for it to go into
    // main, its body the one line of how it was brewed, opened as a draft.
    const bottle = 'foedrum/acme.brewery/12-1/acme.web';
    assert.deepStrictEqual(f.pushes, [`acme/web ${FAKE_COMMIT} ${bottle}`]);
    assert.deepStrictEqual(
      github.pulls.map(({ repo, head, base, title }) => ({ repo, head, base, title })),
      [{ repo: 'acme/web', head: bottle, base: 'main', title: 'Add a --json flag' }],
    );
    // The fake runner reports no usage, so the line counts no attempts and no time.
    const body = pull?.body ?? '';
    assert.match(body, /^## How this was brewed\n\nBrewed by Foedrum with the recipe stout\.\n/);
    assert.match(
      body,
      /\nOpens as a draft: Foedrum marks it ready for review once its merge brief is posted\.\n\n<!-- foedrum:\[[^\]]*\] sha256:[0-9a-f]{16} -->$/,
    );
  });
});
