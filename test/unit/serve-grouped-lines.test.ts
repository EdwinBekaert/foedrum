// How `foedrum serve` groups the consecutive lines of one batch on the screen (#2005), through
// runServe: the first line of a group leads with the batch and its recipe, each line after it with
// blank padding of the same width, and what the log keeps has the lead on every line. A group ends
// at a line of another batch, a serve-wide line or a recipe change. serve's shell of serve.test.ts
// over an in-memory store: nothing starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import type { BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { Command } from '../../src/engine/decide.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { continueCommand, pauseCommand } from '../helpers/pause-commands.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { virtualTimeline } from '../helpers/virtual-timeline.ts';

// A batch that brews for good: serve ends by the test's own stop, never by the batch.
const hanging: BrewerRunner = {
  start: () => ({ ended: new Promise(() => {}), stop: () => {} }),
  progress: () => undefined,
};
const failing: BrewerRunner = {
  start: () => ({
    ended: Promise.resolve({
      ending: { kind: 'failed', retryable: false, reason: 'claude was not found on PATH' },
    }),
    stop: () => {},
  }),
  progress: () => undefined,
};

/** A line of Brewery issue `issue`'s batch with its whole prefix. */
const led = (issue: number, text: string, recipe = 'stout'): string =>
  `foedrum serve: #${issue}  ${recipe}  ${text}`;

/** A line grouped under the one before it: blank padding of that prefix's width, then `text`. */
const grouped = (text: string, recipe = 'stout'): string =>
  `${' '.repeat(`foedrum serve: #12  ${recipe}  `.length)}${text}`;

describe('runServe, the screen groups the lines of one batch (#2005)', () => {
  const f = serveFixture();

  /** The lines of the screen, or of the log, between the start's line and the stop's. */
  const between = (lines: readonly string[]): string[] => lines.slice(1, -1);

  const type = (command: Command): void => {
    const person = createCommandLog({ store: f.store, recipes: f.setup.recipes });
    const decision = person.issue(command, t0);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };

  /** A second batch beside batch 12, of Brewery issue 13 under the same recipe. */
  const alsoBatch13 = (): void => {
    const log = createCommandLog({ store: f.store, recipes: f.setup.recipes });
    log.issue({ kind: 'order', batchId: '13-1', order: { issue: 13 } }, t0);
    log.issue(
      { kind: 'route', batchId: '13-1', recipe: 'stout', reason: 'label', source: 'label' },
      t0,
    );
  };

  /**
   * Runs serve over a batch that brews for good, with the commands a person types as the nth wait
   * of serve begins, and stops it at its `stopAfter`th wait.
   */
  const served = async (typed: Record<number, Command[]>, stopAfter: number): Promise<void> => {
    let waits = 0;
    const code = await runServe(
      f.setup,
      f.shell({
        runner: () => hanging,
        wait: async () => {
          waits += 1;
          for (const command of typed[waits] ?? []) type(command);
          if (waits >= stopAfter) f.controller.abort();
        },
      }),
    );
    assert.equal(code, 0, f.lines.join('\n'));
    assert.ok(waits >= stopAfter, `serve waited ${waits} times`);
  };

  it('prints no prefix on a second line of the same batch, only blank padding of its width, a tick later', async () => {
    await served({ 1: [pauseCommand(12)], 3: [continueCommand(12)] }, 5);
    assert.deepStrictEqual(between(f.lines), [led(12, 'paused'), grouped('continued')]);
    assert.deepStrictEqual(between(f.logged), [led(12, 'paused'), led(12, 'continued')]);
  });

  it('keeps a control character of a grouped line as an escape in the log, after the whole prefix', async () => {
    const typed = [
      pauseCommand(12),
      continueCommand(12),
      pauseCommand(12, { why: 'night\u001b[2J' }),
    ];
    await served({ 2: typed }, 4);
    assert.deepStrictEqual(between(f.logged), [
      led(12, 'paused'),
      led(12, 'continued'),
      led(12, 'paused: night\\u001b[2J'),
    ]);
  });

  it('prints its own prefix on a line of another batch, and again on a line back to the first', async () => {
    alsoBatch13();
    await served(
      {
        2: [
          pauseCommand(12),
          continueCommand(12),
          pauseCommand(13),
          continueCommand(13),
          pauseCommand(12),
        ],
      },
      4,
    );
    assert.deepStrictEqual(between(f.lines), [
      led(12, 'paused'),
      grouped('continued'),
      led(13, 'paused'),
      grouped('continued'),
      led(12, 'paused'),
    ]);
    assert.deepStrictEqual(between(f.logged), [
      led(12, 'paused'),
      led(12, 'continued'),
      led(13, 'paused'),
      led(13, 'continued'),
      led(12, 'paused'),
    ]);
  });

  it('prints the prefix again after a serve-wide command line between two lines of one batch', async () => {
    await served({ 2: [pauseCommand(12), pauseCommand(), continueCommand(), pauseCommand(12)] }, 4);
    assert.deepStrictEqual(between(f.lines), [
      led(12, 'paused'),
      'foedrum serve: paused all',
      'foedrum serve: continued all',
      led(12, 'paused'),
    ]);
  });

  it('prints the prefix again after the line that says serve still runs', async () => {
    const timeline = virtualTimeline(t0, 600_000);
    let waits = 0;
    const code = await runServe(
      f.setup,
      f.shell({
        runner: () => hanging,
        clock: timeline.clock,
        signal: timeline.controller.signal,
        wait: (ms, signal) => {
          waits += 1;
          // A pass every 5 seconds: serve says it still runs a minute after the first command.
          if (waits === 1) type(pauseCommand(12));
          if (waits === 16) type(continueCommand(12));
          if (waits === 19) timeline.controller.abort();
          return timeline.wait(ms, signal);
        },
      }),
    );
    assert.equal(code, 0, f.lines.join('\n'));
    assert.deepStrictEqual(between(f.lines), [
      led(12, 'paused'),
      'foedrum serve: still running for Acme/Brewery',
      led(12, 'continued'),
    ]);
  });

  it('prints the prefix again on a line of a batch after its cleanup', async () => {
    let waits = 0;
    let mergedAt: number | undefined;
    const link = (): string => `https://github.com/acme/web/pull/${f.api.pulls[0]?.number}`;
    const code = await runServe(
      f.setup,
      f.shell({
        worktrees: async () => ({
          ...fakeWorktrees({ root: join(f.dir.path, 'acme.web', 'attempts') }),
          clean: async () => ({ done: ['removed worktree 12-1/brew/1'], kept: [], failed: [] }),
        }),
        wait: async () => {
          waits += 1;
          // Between two passes, after the cleanup: the pull request is merged.
          if (mergedAt === undefined && f.lines.some((line) => line.includes('cleaned its'))) {
            mergedAt = waits;
            const merged = eventBuilders['pull_request.ended']({
              batchId: '12-1',
              pullRequest: link(),
              state: 'merged',
            });
            f.store.withTransaction((tx) => tx.append(merged));
          }
          if (waits > 40 || (mergedAt !== undefined && waits >= mergedAt + 1)) {
            f.controller.abort();
          }
        },
      }),
    );
    assert.equal(code, 0, f.lines.join('\n'));
    const [pull] = f.api.pulls;
    assert.ok(pull !== undefined, 'a pull request is opened');
    const lines = between(f.lines);
    const cleaned = led(12, `opened pull request #${pull.number}; cleaned its 1 working copy`);
    const at = lines.indexOf(cleaned);
    assert.ok(at > 0, f.lines.join('\n'));
    // The lines before the cleanup are one group; the line after it leads with the batch again.
    assert.deepStrictEqual(lines.slice(0, at), [
      led(12, 'brew #1 succeeded'),
      grouped('open-pull-request #1 succeeded'),
      grouped(`opened pull request ${link()}`),
    ]);
    assert.equal(lines[at + 1], led(12, `pull request ${link()} was merged`), f.lines.join('\n'));
  });

  /**
   * Runs serve over a batch whose brews fail, sets its recipe to `recipe` once it is Stuck, and
   * gives the screen's lines of the two brews.
   */
  const rebrewed = async (recipe: string): Promise<string[]> => {
    let waits = 0;
    let changedAt: number | undefined;
    const code = await runServe(
      f.setup,
      f.shell({
        runner: () => failing,
        wait: async () => {
          waits += 1;
          const state = createCommandLog({ store: f.store, recipes: f.setup.recipes }).state();
          if (changedAt === undefined && state.batches.get('12-1')?.lane.kind === 'stuck') {
            changedAt = waits;
            type({
              kind: 'recipe',
              batchId: '12-1',
              recipe,
              reason: 'its change is to be tested',
              by: 'ada',
              via: 'terminal',
            });
          }
          if (waits > 40 || (changedAt !== undefined && waits >= changedAt + 3)) {
            f.controller.abort();
          }
        },
      }),
    );
    assert.equal(code, 0, f.lines.join('\n'));
    // What follows `is stuck: ` is the stop's own text, which these tests do not pin.
    return between(f.lines).map((line) => line.replace(/is stuck: .*/, 'is stuck'));
  };

  it('starts a new group with the new recipe in the prefix after a recipe change', async () => {
    assert.deepStrictEqual(await rebrewed('porter'), [
      led(12, 'brew #1 failed'),
      grouped('is stuck'),
      led(12, 'recipe set to porter', 'porter'),
      grouped('brew #2 failed', 'porter'),
      grouped('is stuck', 'porter'),
    ]);
  });

  it('goes on with the group when a person sets the recipe the batch already has', async () => {
    assert.deepStrictEqual(await rebrewed('stout'), [
      led(12, 'brew #1 failed'),
      grouped('is stuck'),
      grouped('recipe set to stout'),
      grouped('brew #2 failed'),
      grouped('is stuck'),
    ]);
  });

  it('groups the lines of a tick under the command lines said beside the loop', async () => {
    const timeline = virtualTimeline(t0, 600_000);
    let during: string[] | undefined;
    let waits = 0;
    const code = await runServe(
      f.setup,
      f.shell({
        timer: timeline.wait,
        wait: async () => {
          waits += 1;
          if (waits >= 4) f.controller.abort();
        },
        worktrees: async () => {
          const inner = fakeWorktrees({ root: join(f.dir.path, 'acme.web', 'attempts') });
          return {
            ...inner,
            create: async (ref, base) => {
              if (during === undefined) {
                type(pauseCommand(12));
                type(continueCommand(12));
                await timeline.lag(5_000);
                during = f.lines.slice(1);
              }
              return inner.create(ref, base);
            },
          };
        },
      }),
    );
    assert.equal(code, 0, f.lines.join('\n'));
    assert.deepStrictEqual(during, [led(12, 'paused'), grouped('continued')]);
    const step = between(f.lines).find((line) => line.includes('brew #1 succeeded'));
    assert.equal(step, grouped('brew #1 succeeded'), f.lines.join('\n'));
  });

  it('groups the first step line of a batch under its routed line', async () => {
    // No order yet: the intake makes it from the labelled issue, and says it routed.
    f.store = { ...openSqliteEventStore(':memory:'), close: () => {} };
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
    let waits = 0;
    const code = await runServe(
      f.setup,
      f.shell({
        fetch: github.fetch,
        wait: async () => {
          waits += 1;
          // Lets the intake's pass underway go on between ticks, as the real wait does.
          await new Promise(setImmediate);
          if (waits > 40 || f.lines.some((line) => line.includes('brew #1'))) f.controller.abort();
        },
      }),
    );
    assert.equal(code, 0, f.lines.join('\n'));
    const routed = f.lines.indexOf(led(12, 'routed'));
    assert.ok(routed >= 0, f.lines.join('\n'));
    assert.equal(f.lines[routed + 1], grouped('brew #1 succeeded'), f.lines.join('\n'));
    assert.ok(f.logged.includes(led(12, 'brew #1 succeeded')), f.logged.join('\n'));
  });
});
