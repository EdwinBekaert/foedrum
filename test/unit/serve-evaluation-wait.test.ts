// What `foedrum serve` shows of an order that waits for its evaluation issue to be closed, through
// runServe: the live line on a terminal and the lines it prints. The change of batch 12-1 holds text
// a model reads and code, a person answers `evaluate` and that the order waits while serve runs, and
// the evaluation issue then stays open. A fake GitHub, fake worktrees, a fake git, a fake screen and
// a virtual clock; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { AttemptProgress } from '../../src/engine/supervisor.ts';
import type { Git } from '../../src/workspace/git.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeScreen } from '../helpers/fake-screen.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { CORRECTNESS } from '../helpers/text-comparison.ts';
import { virtualTimeline } from '../helpers/virtual-timeline.ts';

const CODE = 'src/engine/route.ts';
const BREWERY = 'acme/brewery';

/** git as it answers for the commit that puts files back: a tip, a new tree and a new commit. */
const git: Git = async (_cwd, args) => {
  const ok = (stdout: string) => ({ code: 0, stdout, stderr: '' });
  switch (args[0]) {
    case 'rev-parse':
      if (args.includes('--git-common-dir')) return ok('/clone/.git\n');
      return ok(`${(args.at(-1) ?? '').endsWith('^{tree}') ? '3' : '1'}`.repeat(40).concat('\n'));
    case 'write-tree':
      return ok(`${'4'.repeat(40)}\n`);
    case 'commit-tree':
      return ok(`${'5'.repeat(40)}\n`);
    default:
      return ok('');
  }
};

/** What the hanging attempt of the other batch reports. */
const progress: AttemptProgress = {
  lastProgressAt: t0,
  turnsWithoutProgress: 0,
  turn: 9,
  lastTool: { name: 'Grep', word: 'src/engine/driver.ts' },
};

/** The line of batch 12-1 among what the live line drew. */
const OF_WAITING = /^\S #12 {2}/;

describe('runServe with an order that waits for its evaluation issue', () => {
  const f = serveFixture();

  interface Served {
    /** When the virtual clock starts. */
    from?: Date;
    /** How many seconds of the virtual clock serve runs before it is stopped. */
    seconds?: number;
    terminal?: boolean;
    /** Whether a second batch brews beside it, whose attempt hangs. */
    beside?: boolean;
    /** Which seconds GitHub fails to answer what an issue is blocked by, counted from the wait. */
    unread?: { from: number; until: number };
  }

  const evaluation = () =>
    f.api.issues[BREWERY]?.find(({ labels }) => labels.includes('recipe:split-batch'));

  /** Serves, answering the questions of batch 12-1 as a person does once serve has it Stuck on them. */
  const served = async ({
    from = t0,
    seconds = 90,
    terminal = true,
    beside = false,
    unread,
  }: Served = {}) => {
    const log = createCommandLog({ store: f.store, recipes: f.setup.recipes });
    if (beside) {
      log.issue({ kind: 'order', batchId: '13-1', order: { issue: 13 } }, t0);
      log.issue(
        { kind: 'route', batchId: '13-1', recipe: 'stout', reason: 'label', source: 'label' },
        t0,
      );
    }
    const screen = fakeScreen(200);
    const timeline = virtualTimeline(from, seconds * 1000);
    let answeredAt: number | undefined;
    const answer = (): void => {
      if (answeredAt !== undefined) return;
      const lane = log.state().batches.get('12-1')?.lane;
      if (lane?.kind !== 'stuck' || lane.reason.kind !== 'needs_input') return;
      const [question, wait] = lane.reason.questions;
      const decision = log.issue(
        {
          kind: 'answer',
          batchId: '12-1',
          answers: [
            { q: question?.q ?? '', answer: 'evaluate' },
            { q: wait?.q ?? '', answer: 'yes' },
          ],
          by: 'ann',
          via: 'terminal',
        },
        timeline.clock(),
      );
      assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
      answeredAt = timeline.clock().getTime();
    };
    const blockersUnread = (): boolean => {
      if (unread === undefined || answeredAt === undefined) return false;
      const since = (timeline.clock().getTime() - answeredAt) / 1000;
      return since >= unread.from && since < unread.until;
    };
    // Batch 13-1's attempt hangs; every other attempt succeeds.
    const hanging = fakeBrewerRunner(() => behave.hang(progress));
    const shell = f.shell({
      fetch: async (input, init) =>
        blockersUnread() && String(input).includes('/dependencies/blocked_by')
          ? new Response('{"message":"Server Error"}', { status: 502 })
          : f.api.fetch(input, init),
      clock: timeline.clock,
      wait: async (ms, signal) => {
        answer();
        await timeline.wait(ms, signal);
      },
      signal: timeline.controller.signal,
      out: (line) => {
        f.lines.push(line);
        screen.print(line);
      },
      ...(terminal ? { liveLines: screen.liveLines } : {}),
      git,
      push: () =>
        fakeBranchPush({
          touchedFiles: async () => [CORRECTNESS, CODE],
          fileAt: async (at, path) => ({ text: `the text of ${path} at ${at.slice(0, 7)}` }),
          push: async (commit, branch) => {
            f.pushes.push(`${commit} ${branch}`);
          },
        }),
      ...(beside
        ? {
            runner: (_claude, plan) => {
              const planning = f.planningRunner(plan);
              return {
                start: (start) =>
                  start.ref.batchId === '13-1' ? hanging.start(start) : planning.start(start),
                progress: (ref) => (ref.batchId === '13-1' ? progress : undefined),
              };
            },
          }
        : {}),
    });
    const code = await runServe(f.setup, shell);
    assert.equal(code, 0, f.lines.join('\n'));
    const issue = evaluation();
    assert.ok(issue !== undefined, f.lines.join('\n'));
    // The order is still held: nothing of it was pushed.
    assert.deepEqual(f.pushes, []);
    return { screen, issue: issue.number };
  };

  /** What the live line drew of batch 12-1 from the first time it said the wait. */
  const sinceWaiting = (lines: readonly string[]): string[] => {
    const waiting = lines.filter((line) => OF_WAITING.test(line));
    const first = waiting.findIndex((line) => line.includes('waits for #'));
    assert.ok(first >= 0, lines.join('\n'));
    return waiting.slice(first);
  };

  it('says on its live line what the order waits for, with no running step and no step timer', async () => {
    const { screen, issue } = await served();
    const drawn = sinceWaiting(screen.rewrites());
    // The line is redrawn each second for as long as the order waits, and ends with the wait: no
    // step, attempt, timer or turn follows it.
    const waits = drawn.filter((line) => line.endsWith(`  waits for #${issue}`));
    assert.ok(waits.length > 20, drawn.join('\n'));
    for (const line of drawn) {
      assert.doesNotMatch(line, /open-pull-request|between steps|evaluate\.wait/);
    }
    assert.match(drawn.at(-1) ?? '', new RegExp(`^[|/\\\\-] #12 .*  waits for #${issue}$`));
    // The mark stays the line's own, and goes on turning.
    assert.ok(new Set(waits.map((line) => line[0])).size > 1, waits.join('\n'));
  });

  it('says what the order waits for on the live line of a serve started while it already waits', async () => {
    const { issue } = await served({ terminal: false });
    f.lock = fakeLock('cellar');
    const { screen } = await served({ from: new Date(t0.getTime() + 600_000), seconds: 30 });
    const last = screen.rewrites().findLast((line) => OF_WAITING.test(line));
    assert.match(last ?? '', new RegExp(`  waits for #${issue}$`));
  });

  it('keeps the running step and timer of a batch brewing beside the waiting one: regression test', async () => {
    const { screen } = await served({ beside: true });
    const last = screen.rewrites().findLast((line) => /^\S #13 {2}/.test(line));
    assert.match(
      last ?? '',
      /^\S #13 .* brew #1 {2,}(?:\d+m )?\d+s turn 9 Grep src\/engine\/driver\.ts$/,
    );
  });

  it('prints no failed-effect line for an evaluation issue that is still open', async () => {
    await served({ terminal: false });
    assert.equal(f.lines.at(-1), 'foedrum serve: stopped');
    assert.deepEqual(
      f.lines.filter((line) => /the effect .* failed/.test(line)),
      [],
    );
  });

  it('prints one line naming the issue when the wait starts, and none on the later passes', async () => {
    const { issue } = await served({ terminal: false, seconds: 180 });
    const said = f.lines.filter((line) => line.includes('waits for'));
    assert.equal(said.length, 1, f.lines.join('\n'));
    // Led like serve's other lines about a batch: its name, then its recipe.
    assert.match(
      said[0] ?? '',
      new RegExp(`^foedrum serve: #12 {2,}stout {2,}waits for its evaluation issue #${issue}$`),
    );
  });

  it('prints the line of the wait once although a pass in between could not read the issue', async () => {
    const { issue } = await served({
      terminal: false,
      seconds: 180,
      unread: { from: 40, until: 60 },
    });
    assert.ok(
      f.lines.some((line) => /the effect .* failed/.test(line)),
      f.lines.join('\n'),
    );
    const said = f.lines.filter((line) =>
      line.endsWith(`waits for its evaluation issue #${issue}`),
    );
    assert.equal(said.length, 1, f.lines.join('\n'));
  });

  it('still prints the failed-effect line when whether the order waits cannot be read: regression test', async () => {
    await served({ terminal: false, unread: { from: 30, until: 90 } });
    assert.ok(
      f.lines.some((line) =>
        /^foedrum serve: the effect \["12-1","evaluate\.wait\..*"\] failed: .*502/.test(line),
      ),
      f.lines.join('\n'),
    );
  });
});
