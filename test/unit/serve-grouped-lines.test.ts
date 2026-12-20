// How `foedrum serve` groups the consecutive lines of one batch on the screen of a terminal (#2005),
// through runServe: the first line of a group leads with the batch and its recipe and no prefix,
// each line after it with blank padding of the lead's width, and what the log keeps has the prefix
// and the lead on every line. A group ends at a line of another batch, a serve-wide line or a
// recipe change. Off a terminal serve prints the log's line (#2018). serve's shell of serve.test.ts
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
import { hangGuardMs } from '../helpers/load.ts';
import { continueCommand, pauseCommand } from '../helpers/pause-commands.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { pausing as pausingOn, terminalShell } from '../helpers/serve-terminal.ts';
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

/** The lead of Brewery issue `issue`'s batch: its number and its recipe. */
const lead = (issue: number, recipe = 'stout'): string => `#${issue}  ${recipe}  `;

/** A line of Brewery issue `issue`'s batch as a terminal's screen shows it first: no prefix. */
const led = (issue: number, text: string, recipe = 'stout'): string =>
  `${lead(issue, recipe)}${text}`;

/** The same line as the log keeps it, and as serve prints it off a terminal: with its prefix. */
const logLine = (issue: number, text: string, recipe = 'stout'): string =>
  `foedrum serve: ${led(issue, text, recipe)}`;

/** A line grouped under the one before it: blank padding of the lead's width, then `text`. */
const grouped = (text: string, recipe = 'stout'): string =>
  `${' '.repeat(lead(12, recipe).length)}${text}`;

describe('runServe, the screen groups the lines of one batch (#2005)', () => {
  const f = serveFixture();

  /** The lines of the screen, or of the log, between the start's line and the stop's. */
  const between = (lines: readonly string[]): string[] => lines.slice(1, -1);

  // The shell's wait on a terminal: `step` runs at each pause between two passes.
  const pausing = (step: (nth: number) => void | Promise<void>) => pausingOn(f.controller, step);
  const terminal = terminalShell;

  /**
   * The shell's wait on a terminal that stops serve once `done` holds: `done` runs at each pause
   * between two passes, after the event loop has turned, so the work serve started beside its
   * passes goes on as it does between real passes. The wait ends on that condition, not on a count
   * of passes, which take no time here; `hangGuardMs` only guards against a hang.
   */
  const pausingUntil = (done: () => boolean) => {
    const until = performance.now() + hangGuardMs;
    return pausing(async () => {
      await new Promise(setImmediate);
      if (done() || performance.now() > until) f.controller.abort();
    });
  };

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
        ...terminal(),
        runner: () => hanging,
        wait: pausing((nth) => {
          waits = nth;
          for (const command of typed[nth] ?? []) type(command);
          if (nth >= stopAfter) f.controller.abort();
        }),
      }),
    );
    assert.equal(code, 0, f.lines.join('\n'));
    assert.ok(waits >= stopAfter, `serve waited ${waits} times`);
  };

  it('prints no prefix on the screen of a terminal, and only the batch and its recipe on a first line', async () => {
    await served({ 1: [pauseCommand(12)] }, 3);
    assert.deepStrictEqual(between(f.lines), [led(12, 'paused')]);
    assert.ok(!f.lines.some((line) => line.includes('foedrum serve:')), f.lines.join('\n'));
  });

  it('keeps the prefix on the logged line of a line the terminal shows without it', async () => {
    await served({ 1: [pauseCommand(12)] }, 3);
    assert.deepStrictEqual(between(f.logged), [logLine(12, 'paused')]);
  });

  it('prints no prefix on a second line of the same batch, only blank padding of the lead width, a tick later', async () => {
    await served({ 1: [pauseCommand(12)], 3: [continueCommand(12)] }, 5);
    assert.deepStrictEqual(between(f.lines), [led(12, 'paused'), grouped('continued')]);
    assert.deepStrictEqual(between(f.logged), [logLine(12, 'paused'), logLine(12, 'continued')]);
  });

  it('keeps a control character of a grouped line as an escape in the log, after the whole prefix', async () => {
    const typed = [
      pauseCommand(12),
      continueCommand(12),
      pauseCommand(12, { why: 'night\u001b[2J' }),
    ];
    await served({ 2: typed }, 4);
    assert.deepStrictEqual(between(f.logged), [
      logLine(12, 'paused'),
      logLine(12, 'continued'),
      logLine(12, 'paused: night\\u001b[2J'),
    ]);
  });

  it('leads with its own batch on a line of another batch, and again on a line back to the first', async () => {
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
      logLine(12, 'paused'),
      logLine(12, 'continued'),
      logLine(13, 'paused'),
      logLine(13, 'continued'),
      logLine(12, 'paused'),
    ]);
  });

  it('prints the lead again after a serve-wide command line between two lines of one batch, the serve-wide lines with no prefix', async () => {
    await served({ 2: [pauseCommand(12), pauseCommand(), continueCommand(), pauseCommand(12)] }, 4);
    assert.deepStrictEqual(between(f.lines), [
      led(12, 'paused'),
      'paused all',
      'continued all',
      led(12, 'paused'),
    ]);
    assert.deepStrictEqual(between(f.logged), [
      logLine(12, 'paused'),
      'foedrum serve: paused all',
      'foedrum serve: continued all',
      logLine(12, 'paused'),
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
    // Off a terminal: each line is the log's line, so the lead is on every one.
    assert.deepStrictEqual(between(f.lines), [
      logLine(12, 'paused'),
      'foedrum serve: still running for Acme/Brewery',
      logLine(12, 'continued'),
    ]);
  });

  it('prints the prefix again on a line of a batch after its cleanup', async () => {
    let merged = false;
    const link = (): string => `https://github.com/acme/web/pull/${f.api.pulls[0]?.number}`;
    const code = await runServe(
      f.setup,
      f.shell({
        ...terminal(),
        worktrees: async () => ({
          ...fakeWorktrees({ root: join(f.dir.path, 'acme.web', 'attempts') }),
          // A loaded machine: the cleanup takes wall time while serve's passes, which take none
          // here, go on. A timer, so the model costs no CPU time and holds no wall clock to a limit
          // (docs/design/testing/README.md). A wait bounded by a count of passes stops serve
          // before the lines this test reads; a wait on them does not.
          clean: async () => {
            await new Promise((settle) => setTimeout(settle, 300));
            return { done: ['removed worktree 12-1/brew/1'], kept: [], failed: [] };
          },
        }),
        // Between two passes, after the cleanup: the pull request is merged. Serve stops once it
        // has printed the merge.
        wait: pausingUntil(() => {
          if (!merged && f.lines.some((line) => line.includes('cleaned its'))) {
            merged = true;
            const ended = eventBuilders['pull_request.ended']({
              batchId: '12-1',
              pullRequest: link(),
              state: 'merged',
            });
            f.store.withTransaction((tx) => tx.append(ended));
          }
          return merged && f.lines.some((line) => line.includes('was merged'));
        }),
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
    let changed = false;
    const code = await runServe(
      f.setup,
      f.shell({
        ...terminal(),
        runner: () => failing,
        // Serve stops once it has printed the second brew's stop.
        wait: pausingUntil(() => {
          const state = createCommandLog({ store: f.store, recipes: f.setup.recipes }).state();
          if (!changed && state.batches.get('12-1')?.lane.kind === 'stuck') {
            changed = true;
            type({
              kind: 'recipe',
              batchId: '12-1',
              recipe,
              reason: 'its change is to be tested',
              by: 'ada',
              via: 'terminal',
            });
          }
          return changed && f.lines.filter((line) => line.includes('is stuck')).length >= 2;
        }),
      }),
    );
    assert.equal(code, 0, f.lines.join('\n'));
    // What follows `is stuck: ` is the stop's own text, which these tests do not pin.
    return between(f.lines).map((line) => line.replace(/is stuck: .*/, 'is stuck'));
  };

  it('starts a new group with the new recipe in the lead after a recipe change', async () => {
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
        ...terminal(),
        timer: timeline.wait,
        wait: pausing((nth) => {
          waits = nth;
          if (waits >= 4) f.controller.abort();
        }),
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
    const code = await runServe(
      f.setup,
      f.shell({
        ...terminal(),
        fetch: github.fetch,
        // The event loop turns between ticks, so the intake's pass underway goes on, as the real
        // wait lets it.
        wait: pausingUntil(() => f.lines.some((line) => line.includes('brew #1'))),
      }),
    );
    assert.equal(code, 0, f.lines.join('\n'));
    const routed = f.lines.indexOf(led(12, 'routed'));
    assert.ok(routed >= 0, f.lines.join('\n'));
    assert.equal(f.lines[routed + 1], grouped('brew #1 succeeded'), f.lines.join('\n'));
    assert.ok(f.logged.includes(logLine(12, 'brew #1 succeeded')), f.logged.join('\n'));
  });
});

describe('runServe, off a terminal it prints the log (#2018)', () => {
  const f = serveFixture();

  /** Serves over a batch that brews for good, with the commands typed at the pass `nth`. */
  const served = async (typed: Record<number, Command[]>, stopAfter: number): Promise<string[]> => {
    let waits = 0;
    const code = await runServe(
      f.setup,
      f.shell({
        runner: () => hanging,
        wait: async () => {
          waits += 1;
          for (const command of typed[waits] ?? []) {
            const person = createCommandLog({ store: f.store, recipes: f.setup.recipes });
            assert.equal(person.issue(command, t0).kind, 'accepted');
          }
          if (waits >= stopAfter) f.controller.abort();
        },
      }),
    );
    assert.equal(code, 0, f.lines.join('\n'));
    return f.lines.slice(1, -1);
  };

  it('prints the line the log keeps, prefix and lead on every line of a batch, with no blank padding', async () => {
    const printed = await served({ 1: [pauseCommand(12)], 3: [continueCommand(12)] }, 5);
    assert.deepStrictEqual(printed, [logLine(12, 'paused'), logLine(12, 'continued')]);
  });

  it('prints exactly what it logs, for each line of a run', async () => {
    const printed = await served(
      { 1: [pauseCommand(12)], 3: [continueCommand(12), pauseCommand()] },
      5,
    );
    assert.deepStrictEqual(printed, f.logged.slice(1, -1));
    assert.ok(printed.length >= 3, printed.join('\n'));
    assert.ok(
      printed.every((line) => line.startsWith('foedrum serve: ')),
      printed.join('\n'),
    );
  });
});
