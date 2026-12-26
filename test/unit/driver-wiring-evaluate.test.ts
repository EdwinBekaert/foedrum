// The driver wiring gives the openPullRequest action its evaluation: a batch whose
// change holds text a model reads and code stops before its pull request with the two questions,
// and once a person says `evaluate` and that the order waits, the wiring reads the old and the new
// text through the shell's push, opens the issue and the block on GitHub, puts the files back with
// the shell's git, and pushes only when the issue is closed. A fake GitHub, fake worktrees and a
// fake git; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Opened, wireDriver } from '../../src/cli/driver-wiring.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { DriverNotice } from '../../src/engine/driver.ts';
import type { Git } from '../../src/workspace/git.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { local } from '../helpers/serve-brewery.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { CORRECTNESS } from '../helpers/text-comparison.ts';
import { defaultInputs, ownCopy, readySetup } from '../helpers/turned-off.ts';

const CODE = 'src/engine/route.ts';
const BREWERY = 'acme/brewery';

describe('wireDriver with a batch whose change holds text a model reads and code', () => {
  const f = serveFixture();

  /** git as it answers for the commit that puts files back: a tip, a new tree and a new commit. */
  const gitCalls: string[][] = [];
  const git: Git = async (_cwd, args) => {
    // Refused before it is noted: a restore that fails moves no branch.
    if (restoreFails && args[0] === 'commit-tree') {
      return { code: 128, stdout: '', stderr: 'fatal: unable to write the commit\n' };
    }
    gitCalls.push([...args]);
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

  // The driver's clock, which a test moves to make the step's deadline pass.
  let now = t0;
  const minutes = (count: number): Date => new Date(t0.getTime() + count * 60_000);
  const notices: DriverNotice[] = [];

  // What a test makes fail: the commit that puts the files back, and every push, each try counted.
  let restoreFails = false;
  let pushFails = false;
  let pushTries = 0;

  // Whether GitHub fails to answer what an issue is blocked by, which a test sets once it waits.
  let blockersUnread = false;
  const fetch: typeof globalThis.fetch = async (input, init) =>
    blockersUnread && String(input).includes('/dependencies/blocked_by')
      ? new Response('{"message":"Server Error"}', { status: 502 })
      : f.api.fetch(input, init);

  const wired = async () => {
    gitCalls.length = 0;
    now = t0;
    notices.length = 0;
    blockersUnread = false;
    restoreFails = false;
    pushFails = false;
    pushTries = 0;
    const opened: Opened = { lock: f.lock };
    const shell = f.shell({
      fetch,
      clock: () => now,
      git,
      push: () =>
        fakeBranchPush({
          touchedFiles: async () => [CORRECTNESS, CODE],
          fileAt: async (at, path) => ({ text: `the text of ${path} at ${at.slice(0, 7)}` }),
          push: async (commit, branch) => {
            pushTries += 1;
            if (pushFails) throw new Error('the remote did not answer');
            f.pushes.push(`${commit} ${branch}`);
          },
        }),
    });
    const driver = await wireDriver(f.setup, shell, opened, {
      takes: () => true,
      say: () => {},
      report: (notice) => notices.push(notice),
    });
    const lane = () => driver.driver.state().batches.get('12-1')?.lane;
    /** Ticks until `done` holds, at most ten times. */
    const until = async (done: () => boolean) => {
      for (let tick = 0; tick < 10 && !done(); tick++) {
        await driver.driver.tick();
        await driver.driver.applyEffects();
      }
    };
    /** One tick and its effects pass, at `count` minutes after the start. */
    const tickAt = async (count: number) => {
      now = minutes(count);
      await driver.driver.tick();
      await driver.driver.applyEffects();
    };
    return { lane, until, tickAt };
  };

  const evaluation = () =>
    f.api.issues[BREWERY]?.find(({ labels }) => labels.includes('recipe:split-batch'));

  /** Stops the batch with its questions and answers `evaluate`, the order waiting, as a person does. */
  const answerEvaluate = async (run: Awaited<ReturnType<typeof wired>>) => {
    await run.until(() => run.lane()?.kind === 'stuck');
    const stuck = run.lane();
    assert.ok(stuck?.kind === 'stuck' && stuck.reason.kind === 'needs_input');
    const [question, wait] = stuck.reason.questions;
    const decision = createCommandLog({ store: f.store, recipes: f.setup.recipes }).issue(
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
      t0,
    );
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };

  /** Answers, and runs until the issue is there and the files are put back: the order waits. */
  const evaluateAndWait = async (run: Awaited<ReturnType<typeof wired>>) => {
    await answerEvaluate(run);
    await run.until(
      () => evaluation() !== undefined && gitCalls.some(([name]) => name === 'update-ref'),
    );
    const issue = evaluation();
    assert.ok(issue !== undefined, f.api.requests.join('\n'));
    return issue;
  };

  it('stops the batch before its pull request, asking what to do with the text', async () => {
    const { lane, until } = await wired();
    await until(() => lane()?.kind === 'stuck');
    const stuck = lane();
    assert.ok(stuck?.kind === 'stuck', JSON.stringify(stuck));
    assert.ok(stuck.reason.kind === 'needs_input', JSON.stringify(stuck.reason));
    const [first] = stuck.reason.questions;
    assert.ok(first?.q.includes(CORRECTNESS) && !first.q.includes(CODE), first?.q);
    assert.deepEqual(f.pushes, []);
  });

  it('the evaluation issue carries the label of evaluationRecipe', async () => {
    const inputs = defaultInputs(
      { evaluationRecipe: 'house-split' },
      { recipes: [ownCopy('recipes', 'split-batch', 'house-split')] },
    );
    const files = { ...inputs.files, local: local({ workRoot: f.dir.path }) };
    f.setup = readySetup({ ...inputs, files });
    const run = await wired();
    await run.until(() => run.lane()?.kind === 'stuck');
    const stuck = run.lane();
    assert.ok(stuck?.kind === 'stuck' && stuck.reason.kind === 'needs_input');
    const asked = JSON.stringify(stuck.reason.questions);
    assert.ok(asked.includes('house-split') && !asked.includes('split-batch'), asked);
    await answerEvaluate(run);
    const labels = () => (f.api.issues[BREWERY] ?? []).flatMap((issue) => issue.labels);
    await run.until(() => labels().some((label) => label.startsWith('recipe:')));
    assert.deepEqual(
      labels().filter((label) => label.startsWith('recipe:')),
      ['recipe:house-split'],
    );
  });

  it('on evaluate and wait opens the issue and the block, puts the files back, and pushes once the issue is closed', async () => {
    const run = await wired();
    const { until } = run;
    const issue = await evaluateAndWait(run);
    assert.ok(issue.body?.includes(`the text of ${CORRECTNESS} at `), issue.body);
    // The order, issue 12, is blocked by it, and the branch moved to the commit that put the text back.
    assert.deepEqual(f.api.issue(BREWERY, 12)?.blockedBy, [issue.number]);
    const ref = gitCalls.find(([name]) => name === 'update-ref');
    assert.deepEqual(ref?.slice(2), ['5'.repeat(40), '1'.repeat(40)]);
    // Held: the issue is open, so nothing is pushed.
    assert.deepEqual(f.pushes, []);
    issue.state = 'closed';
    await until(() => f.pushes.length > 0);
    assert.equal(f.pushes.length, 1);
  });

  const failedEffects = (): DriverNotice[] =>
    notices.filter((notice) => notice.kind === 'effect_failed');

  it('holds the batch through every pass while the issue is open, with no failed effect, and hands the text over once', async () => {
    const run = await wired();
    const issue = await evaluateAndWait(run);
    for (const count of [1, 2, 3, 4]) await run.tickAt(count);
    assert.deepEqual(failedEffects(), []);
    // Many passes later: one issue, one block, nothing pushed, the batch not Stuck.
    assert.equal(
      f.api.issues[BREWERY]?.filter(({ labels }) => labels.includes('recipe:split-batch')).length,
      1,
    );
    assert.deepEqual(f.api.issue(BREWERY, 12)?.blockedBy, [issue.number]);
    assert.deepEqual(f.pushes, []);
    assert.notEqual(run.lane()?.kind, 'stuck');
  });

  it('does not note the waiting batch as failing, however long past an hour it waits', async () => {
    const run = await wired();
    await evaluateAndWait(run);
    // Past the hour after which a batch that keeps failing is marked, short of the step's deadline.
    for (const count of [1, 30, 61, 62, 90]) await run.tickAt(count);
    assert.equal(run.lane()?.kind, 'brewing');
    assert.equal(f.store.eventsAfter(0).filter((e) => e.event.type === 'batch.failing').length, 0);
  });

  it('still notes the batch as failing when whether it waits cannot be read for an hour: regression test', async () => {
    const run = await wired();
    await evaluateAndWait(run);
    blockersUnread = true;
    for (const count of [1, 30, 62, 63]) await run.tickAt(count);
    assert.ok(failedEffects().length > 0, JSON.stringify(notices));
    assert.equal(f.store.eventsAfter(0).filter((e) => e.event.type === 'batch.failing').length, 1);
  });

  it('marks a batch whose wait cannot be read for an hour and leaves it brewing, never Stuck: regression test', async () => {
    const run = await wired();
    await evaluateAndWait(run);
    blockersUnread = true;
    for (const count of [1, 30, 62, 63]) await run.tickAt(count);
    // The hour passed: the mark is written, and a failed effect is no failed reading.
    assert.equal(f.store.eventsAfter(0).filter((e) => e.event.type === 'batch.failing').length, 1);
    assert.equal(run.lane()?.kind, 'brewing', JSON.stringify(run.lane()));
  });

  it('opens the pull request of an order that waited for its evaluation issue once that issue is closed: regression test', async () => {
    const run = await wired();
    const issue = await evaluateAndWait(run);
    for (const count of [1, 2, 3]) await run.tickAt(count);
    assert.deepEqual(f.api.pulls, []);
    issue.state = 'closed';
    await run.until(() => run.lane()?.kind === 'on_tap');
    assert.equal(run.lane()?.kind, 'on_tap');
    assert.equal(f.api.pulls.length, 1, f.api.requests.join('\n'));
  });

  it("does not go Stuck on the step's deadline while the evaluation issue is still open", async () => {
    const run = await wired();
    await evaluateAndWait(run);
    // The action's deadline is 2 h (recipe-files.test.ts pins it): the wait does not count against it.
    for (const count of [119, 121, 600]) await run.tickAt(count);
    assert.equal(run.lane()?.kind, 'brewing', JSON.stringify(run.lane()));
    assert.deepEqual(f.pushes, []);
  });

  it("does not go Stuck on the step's deadline while whether it still waits cannot be read", async () => {
    const run = await wired();
    await evaluateAndWait(run);
    // GitHub stops answering as the wait begins, to well past the step's two hours.
    blockersUnread = true;
    for (const count of [1, 121, 600]) await run.tickAt(count);
    assert.ok(failedEffects().length > 0, JSON.stringify(notices));
    assert.equal(run.lane()?.kind, 'brewing', JSON.stringify(run.lane()));
    assert.deepEqual(f.api.pulls, []);
  });

  /** Asserts batch 12-1 is Stuck on its step's deadline. */
  const assertPastDeadline = (run: Awaited<ReturnType<typeof wired>>) => {
    const lane = run.lane();
    assert.ok(lane?.kind === 'stuck', JSON.stringify(lane));
    assert.equal(lane.reason.kind, 'deadline_passed', JSON.stringify(lane.reason));
  };

  it('goes Stuck on its deadline after the wait, the time before the wait counted and the wait not', async () => {
    const run = await wired();
    // The files cannot be put back for 90 of the step's 120 minutes, so the wait begins only then.
    restoreFails = true;
    await answerEvaluate(run);
    for (const count of [0, 1, 30, 89]) await run.tickAt(count);
    assert.ok(failedEffects().length > 0, JSON.stringify(notices));
    restoreFails = false;
    await run.tickAt(90);
    assert.ok(gitCalls.some(([name]) => name === 'update-ref'));
    for (const count of [300, 600]) await run.tickAt(count);
    const issue = evaluation();
    assert.ok(issue !== undefined);
    issue.state = 'closed';
    pushFails = true;
    // The wait ended at 600: 30 minutes of the step's two hours are left.
    for (const count of [601, 625]) await run.tickAt(count);
    assert.equal(run.lane()?.kind, 'brewing', JSON.stringify(run.lane()));
    assert.ok(pushTries > 0);
    await run.tickAt(640);
    assertPastDeadline(run);
  });

  it('goes Stuck on its deadline after a wait that a cancelled evaluation ended, its issue still open', async () => {
    const run = await wired();
    const issue = await evaluateAndWait(run);
    for (const count of [119, 600]) await run.tickAt(count);
    const log = createCommandLog({ store: f.store, recipes: f.setup.recipes });
    const batchId = `${issue.number}-1`;
    for (const command of [
      { kind: 'order', batchId, order: { issue: issue.number } },
      { kind: 'cancel', batchId, by: 'ann', via: 'terminal' },
    ] as const) {
      const decision = log.issue(command, minutes(600));
      assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    }
    pushFails = true;
    // The wait took no time of the step's two hours, which run again from its end.
    for (const count of [601, 700]) await run.tickAt(count);
    assert.equal(run.lane()?.kind, 'brewing', JSON.stringify(run.lane()));
    assert.ok(pushTries > 0);
    await run.tickAt(725);
    assert.equal(issue.state, 'open');
    assertPastDeadline(run);
  });
});
