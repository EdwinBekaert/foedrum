// The panel of pilot-batch through wireDriver (#1982): a person's answer on the trial's findings
// scales points up into held orders, sends points back to the trial, or both, and the log writes
// what every trial and panel left. The brewers are a fake runner that asks for each attempt's plan,
// as serve's does, and answers with the next out doc of its step; GitHub and the Brewery's clone are
// fakes, so no brewer runs and no process starts.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { wireDriver } from '../../src/cli/driver-wiring.ts';
import type { ServeShell } from '../../src/cli/serve.ts';
import type { AttemptEnd, AttemptStart } from '../../src/engine/brewer-runner.ts';
import { readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import type { ChangedFile } from '../../src/engine/learning-changes.ts';
import type { LearningWorktree } from '../../src/engine/learning-pull-requests.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { outDocPlace } from '../../src/engine/state-branch.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { auditsScan } from '../helpers/fake-audits-scan.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { claudeModels } from '../helpers/models.ts';
import { findingsDoc } from '../helpers/pilot-findings.ts';
import { type PanelAnswer, panelDoc, scaledUp } from '../helpers/pilot-panel.ts';
import { scopeDoc } from '../helpers/pilot-scope.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

const NAME = 'pilot-batch';
const BATCH = '13-1';
const FILE_COMMIT = '6'.repeat(40);
const by = { by: 'ann', via: 'comment' } as const;
const usage = { inputTokens: 100, outputTokens: 8, cacheReadTokens: 2, cacheWriteTokens: 1 };
const receipt = { complete: true, turns: 1, edits: 0, toolErrors: [], denied: [] };
const looksKey = ['ghp', 'B'.repeat(36)].join('_');

const scope = scopeDoc(
  ...[1, 2, 3, 4, 5].map((n) => [`SCOPED-point-${n} measure route ${n}`, 'about 5k'] as const),
);

type Finding = { point: number; text: string };
const finding = (point: number, text = `FOUND-${point} what route ${point} costs`): Finding => ({
  point,
  text,
});
const firstTrial = [finding(1), finding(2), finding(3)];

const defaults = () => {
  const loaded = loadRecipes(readBreweryFiles(join(import.meta.dirname, '..', '..', 'no-brewery')));
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  return loaded;
};

/** The text of the input named `route` in `prompt`, its source with it. */
const routeOfPrompt = (prompt: string): string =>
  /<(untrusted-input-[0-9a-f]+) source="[^"]*" name="route">[\s\S]*?\n<\/\1>/.exec(prompt)?.[0] ??
  assert.fail(`the prompt has no route input:\n${prompt}`);

interface Script {
  /** The findings of each run of the trial, in order; a run past them never ends. */
  trials?: readonly (readonly Finding[])[];
  /** The person's answer in each panel session, in order; a session past them never ends. */
  panels?: readonly PanelAnswer[];
  /** Whether the driver opens a person's session, as `foedrum brew` does and serve does not. */
  sessions?: boolean;
  /** Whether GitHub refuses to open an issue until the test says otherwise. */
  refusing?: boolean;
}

interface Run {
  stepId: string;
  attempt: number;
  prompt: string;
  /** The orders filed when the run started. */
  orders: number;
  /** The repositories its plan has the paths of its orders checked in. */
  touches: readonly { repo: string }[] | undefined;
}

describe('the panel of a pilot batch through wireDriver (#1982)', () => {
  const f = serveFixture();

  /** The batch from its approved scope on, driven until nothing more happens. */
  const walk = async ({ trials = [firstTrial], panels = [], sessions = true, ...rest }: Script) => {
    const loaded = defaults();
    const models = claudeModels({
      light: 'claude-haiku-5-5',
      standard: 'claude-sonnet-5-5',
      strong: 'claude-opus-5-5',
      extreme: 'claude-fable-5-1',
    });
    const setup = { ...f.setup, recipes: loaded.recipes, brewers: loaded.brewers, models };
    const docOf = (stepId: string): string =>
      loaded.brewers.find(NAME, stepId)?.brewer.output.doc ??
      assert.fail(`step ${stepId} of ${NAME} is no brewer's`);
    const context: Context = {
      now: t0,
      reminderMs: 48 * 3_600_000,
      routingMs: 3_600_000,
      recipes: loaded.recipes,
    };
    const scopeTree = join(f.dir.path, 'scope-tree');
    mkdirSync(scopeTree, { recursive: true });
    writeFileSync(
      join(scopeTree, docOf('formulate')),
      `---\n${JSON.stringify(scope)}\n---\n# Scope\n`,
    );
    const events: Event[] = [
      eventBuilders['batch.ordered']({
        batchId: BATCH,
        order: { issue: 13 },
        routeBy: '2026-12-31T00:00:00.000Z',
      }),
      recipeChosenBy.label({ batchId: BATCH, recipe: NAME, reason: 'label' }),
      eventBuilders['step.scheduled']({
        batchId: BATCH,
        stepId: 'formulate',
        attempt: 1,
        deadlineAt: '2026-10-17T12:30:00.000Z',
      }),
      eventBuilders['step.started']({
        at: t0.toISOString(),
        batchId: BATCH,
        stepId: 'formulate',
        attempt: 1,
        worktree: {
          repo: 'acme/web',
          path: scopeTree,
          branch: 'foedrum/formulate',
          commit: '0a'.repeat(20),
        },
      }),
    ];
    const run = (command: Command): void => {
      const decision = decide(fold([...events]), command, context);
      assert.ok(decision.kind === 'accepted', JSON.stringify(decision));
      events.push(...decision.events);
    };
    run({
      kind: 'finish',
      batchId: BATCH,
      stepId: 'formulate',
      attempt: 1,
      ending: { kind: 'succeeded', output: scope },
    });
    run({ kind: 'approve', batchId: BATCH, ...by });
    const store = openSqliteEventStore(':memory:');
    store.replay(events);

    let refusing = rest.refusing === true;
    const api = fakeGitHubApi({
      login: 'ann',
      issues: {
        'acme/brewery': [
          { number: 13, labels: [], author: 'ann', title: 'Try a cache', body: 'Try a cache.' },
        ],
      },
      instead: (method, url) =>
        refusing && method === 'POST' && url.pathname === '/repos/Acme/Brewery/issues'
          ? { status: 422, body: { message: 'Validation Failed' } }
          : undefined,
    });
    /** The issues opened under the Brewery: the orders filed. */
    const orders = () => (api.issues['acme/brewery'] ?? []).filter(({ number }) => number !== 13);

    const outputs: Record<string, unknown[]> = {
      trial: trials.map((findings) => findingsDoc(findings)),
      panel: panels.map((answer) => panelDoc(answer)),
    };
    const runs: Run[] = [];
    const play = async (start: AttemptStart): Promise<AttemptEnd> => {
      const made = f.plans.at(-1) ?? assert.fail('the attempt has no plan');
      const { stepId, attempt } = start.ref;
      const { prompt, touches } = made;
      runs.push({ stepId, attempt, prompt, touches, orders: orders().length });
      const output = outputs[stepId]?.shift();
      if (output === undefined) return new Promise<AttemptEnd>(() => {});
      mkdirSync(made.cwd, { recursive: true });
      writeFileSync(
        join(made.cwd, docOf(stepId)),
        `---\n${JSON.stringify(output)}\n---\n# ${stepId}\n\nBODY-of-${stepId}-${attempt}\n`,
      );
      return { ending: { kind: 'succeeded', output: output as null }, usage, receipt };
    };

    const written: ChangedFile[] = [];
    const worktree: LearningWorktree = {
      open: async (branch) => `/learning/${branch}`,
      write: async (_path, files) => {
        written.push(...files);
      },
      read: async () => undefined,
      commit: async () => FILE_COMMIT,
    };
    const push = fakeBranchPush({
      remoteTip: async () => undefined,
      secretScan: async (_from, to) => {
        const files = Object.fromEntries(written.map(({ path, text }) => [path, text]));
        return auditsScan(to, '', files);
      },
      push: async () => undefined,
    });
    const learning: Pick<ServeShell, 'learning'> = {
      learning: {
        brewery: () => ({ worktree, push, base: 'main' }),
        repository: () => ({ worktree, push }),
      },
    };
    let minutes = 0;
    const shell = f.shell({
      fetch: api.fetch,
      clock: () => new Date(t0.getTime() + minutes * 60_000),
      openStore: () => store,
      runner: (_claude, plan) => f.planningRunner(plan, play),
      ...learning,
    });
    const reports: string[] = [];
    const { driver } = await wireDriver(
      setup,
      shell,
      { lock: f.lock },
      {
        takes: () => true,
        sessions,
        say: () => {},
        report: (notice) => reports.push(notice.kind),
      },
    );
    const drive = async (): Promise<void> => {
      for (let tick = 0; tick < 12; tick++, minutes++) {
        await driver.tick();
        await driver.applyEffects();
        await new Promise((resolve) => setImmediate(resolve));
      }
    };
    await drive();

    const batch = () => driver.state().batches.get(BATCH) ?? assert.fail(`no batch ${BATCH}`);
    const said = () =>
      `${JSON.stringify(batch().lane)}; ran ${runs.map((r) => `${r.stepId}#${r.attempt}`)}; ${reports}`;
    const comments = () =>
      (api.comments.get('acme/brewery#13') ?? []).map(({ body }) => body as string);
    return {
      api,
      batch,
      said,
      drive,
      orders,
      subOrder: (issue: number) => driver.state().subOrders.get(issue),
      /** The waits recorded between the sub-orders of the batch's order. */
      waits: () => driver.state().orders.get(13)?.dependencies,
      runsOf: (stepId: string) => runs.filter((each) => each.stepId === stepId),
      comments,
      logComments: () =>
        comments().filter((body) => body.includes(`<!-- foedrum:["${BATCH}","log",1,`)),
      file: (): string => written.at(-1)?.text ?? assert.fail(`the log wrote no file: ${said()}`),
      accept: () => {
        refusing = false;
      },
    };
  };

  type Walk = Awaited<ReturnType<typeof walk>>;

  const lane = (run: Walk) => run.batch().lane;

  const loggedOnTap = (run: Walk): void => {
    const attempt = run.batch().steps.get('log')?.attempts.get(1);
    assert.equal(
      attempt?.phase === 'finished' ? attempt.outcome.kind : attempt?.phase,
      'succeeded',
      run.said(),
    );
    assert.equal(lane(run).kind, 'on_tap', run.said());
  };

  /** The route input of the trial's run `n`, from 1. */
  const sentBack = (run: Walk, n = 2): string => {
    const trial = run.runsOf('trial')[n - 1];
    assert.ok(trial !== undefined, `the trial did not run ${n} times: ${run.said()}`);
    return routeOfPrompt(trial.prompt);
  };

  it('gives the panel session the scope and the findings of the trial', async () => {
    const run = await walk({});
    const [panel] = run.runsOf('panel');
    assert.ok(panel !== undefined, `the panel did not run: ${run.said()}`);
    for (const text of ['SCOPED-point-1', 'SCOPED-point-5', 'FOUND-1 ', 'FOUND-3 ']) {
      assert.ok(panel.prompt.includes(text), `${text} is not in the panel's prompt`);
    }
  });

  it('plans the panel attempt with the repository the paths of its orders are checked in', async () => {
    const run = await walk({});
    const [panel] = run.runsOf('panel');
    assert.ok(panel !== undefined, `the panel did not run: ${run.said()}`);
    assert.deepEqual(
      panel.touches?.map(({ repo }) => repo),
      ['acme/web'],
    );
  });

  it('gives the trial that runs again the body of the out doc the panel wrote', async () => {
    const run = await walk({ panels: [{ moreTrials: [2] }] });
    const route = sentBack(run);
    assert.ok(route.includes('BODY-of-panel-1'), route);
  });

  it('waits Stuck at the panel where no session opens, with the trial findings linked', async () => {
    const run = await walk({ sessions: false });
    const stuck = lane(run);
    assert.ok(stuck.kind === 'stuck', run.said());
    assert.deepEqual(stuck.reason, { kind: 'waiting_for_session', stepId: 'panel' });
    const trialDoc = outDocPlace({ batchId: BATCH, stepId: 'trial', attempt: 1 });
    assert.ok(
      run.comments().some((body) => body.includes(trialDoc)),
      run.comments().join('\n---\n'),
    );
  });

  it('sends a panel of more trials 2,4 back to the trial, whose route input names those points', async () => {
    const run = await walk({ panels: [{ moreTrials: [2, 4] }] });
    const route = sentBack(run);
    assert.match(route, /source="[^"]*panel/);
    assert.match(route, /\b2\b[\s\S]{0,80}\b4\b/);
    assert.deepEqual(run.orders(), []);
  });

  it('sends a rebrew back to the trial with what was missed in its route input', async () => {
    const better = 'BETTER read the lock files too';
    const run = await walk({ panels: [{ rebrew: [{ point: 3, better }] }] });
    const route = sentBack(run);
    assert.ok(route.includes(better), route);
    assert.match(route, /point\W{0,12}3\b/i);
    // The whole of what the panel asks: the point to redo and no other line, however worded.
    assert.match(
      route,
      /Try these points and no other:\nRedo point 3; what was missed or could be better: BETTER read the lock files too\n\nIts out doc:\n/,
    );
  });

  it('files two held orders under its order for a panel that scales up 1,3, and goes on to log', async () => {
    const run = await walk({ panels: [{ scaleUp: [scaledUp(1), scaledUp(3)] }] });
    const filed = run.orders();
    assert.deepEqual(
      filed.map(({ title, labels }) => ({ title, labels })),
      ['Fix point-1', 'Fix point-3'].map((title) => ({
        title,
        labels: ['foedrum:sub-order', 'needs-refinement'],
      })),
      run.said(),
    );
    assert.deepEqual(
      run.api.issue('acme/brewery', 13)?.subIssues,
      filed.map(({ number }) => number),
    );
    loggedOnTap(run);
    assert.equal(run.runsOf('trial').length, 1, run.said());
  });

  it('files two orders and tries points 2, 4 and 5 again for one answer that mixes them', async () => {
    const run = await walk({
      panels: [{ scaleUp: [scaledUp(1), scaledUp(3)], moreTrials: [2, 4, 5] }],
    });
    assert.deepEqual(
      run.orders().map(({ title }) => title),
      ['Fix point-1', 'Fix point-3'],
      run.said(),
    );
    assert.match(sentBack(run), /\b2\b[\s\S]{0,80}\b4\b[\s\S]{0,80}\b5\b/);
  });

  it('runs the trial again only once the orders of the answer are filed', async () => {
    const run = await walk({
      panels: [{ scaleUp: [scaledUp(1), scaledUp(3)], moreTrials: [2] }],
      refusing: true,
    });
    // The panel has answered and GitHub refuses its orders: the trial waits.
    assert.equal(run.runsOf('panel').length, 1, run.said());
    assert.deepEqual(run.orders(), []);
    assert.equal(run.runsOf('trial').length, 1, run.said());
    run.accept();
    await run.drive();
    assert.equal(run.runsOf('trial')[1]?.orders, 2, run.said());
  });

  it('links a scaled-up order to the one of the same answer it waits for', async () => {
    const waiting = scaledUp(3, 'later', { dependencies: [{ on: 'first', kind: 'code' }] });
    const run = await walk({ panels: [{ scaleUp: [scaledUp(1, 'first'), waiting] }] });
    const [first, later] = run.orders();
    assert.ok(first !== undefined && later !== undefined, run.said());
    assert.deepEqual(run.api.issue('acme/brewery', later.number)?.blockedBy, [first.number]);
  });

  it('files the orders of two rounds that give an order the same id', async () => {
    const run = await walk({
      trials: [firstTrial, [finding(2)]],
      panels: [
        { scaleUp: [scaledUp(1, 'cache', { title: 'First cache' })], moreTrials: [2] },
        { scaleUp: [scaledUp(2, 'cache', { title: 'Second cache' })] },
      ],
    });
    assert.deepEqual(
      run.orders().map(({ title }) => title),
      ['First cache', 'Second cache'],
      run.said(),
    );
    assert.deepEqual(
      run.api.issue('acme/brewery', 13)?.subIssues,
      run.orders().map(({ number }) => number),
    );
    // A later round's breakdown cancels none of an earlier one's orders.
    for (const { number } of run.orders()) {
      const recorded = run.subOrder(number);
      assert.ok(recorded !== undefined, `issue ${number} is no sub-order: ${run.said()}`);
      assert.equal(recorded.cancelled, false, `issue ${number} was cancelled`);
    }
  });

  /** A second trial and panel after `first`, which scales point 2 up. */
  const secondRound = (first: PanelAnswer) => ({
    trials: [firstTrial, [finding(2)]],
    panels: [{ ...first, moreTrials: [2] }, { scaleUp: [scaledUp(2)] }],
  });

  it('gives the orders of two panel rounds ADR ids of their own', async () => {
    const run = await walk(secondRound({ scaleUp: [scaledUp(1)] }));
    assert.deepEqual(
      run.orders().map(({ body }) => /ADR id `([^`]+)`/.exec(body ?? '')?.[1]),
      ['0013a', '0013b'],
      run.said(),
    );
  });

  it("keeps the waits among the first round's orders when a second round files its own", async () => {
    const waiting = scaledUp(3, 'later', { dependencies: [{ on: 'first', kind: 'code' }] });
    const run = await walk(secondRound({ scaleUp: [scaledUp(1, 'first'), waiting] }));
    const [first, later, second] = run.orders();
    assert.ok(first !== undefined && later !== undefined && second !== undefined, run.said());
    assert.deepEqual(run.waits(), [
      { subOrder: later.number, blockedBy: first.number, kind: 'code' },
    ]);
  });

  it('keeps what looks like a secret in an order out of the issue it files and out of the log', async () => {
    const leaky = scaledUp(1, 'leak', {
      title: `Drop ${looksKey}`,
      doneWhen: [`the header no longer carries ${looksKey}`],
      why: `it carries ${looksKey}`,
    });
    const run = await walk({ panels: [{ scaleUp: [leaky] }] });
    const [filed, ...more] = run.orders();
    assert.ok(filed !== undefined && more.length === 0, run.said());
    assert.ok(!`${filed.title}\n${filed.body}`.includes(looksKey), `${filed.title}\n${filed.body}`);
    loggedOnTap(run);
    assert.ok(!`${run.file()}\n${run.logComments().join('\n')}`.includes(looksKey));
  });

  /** Three panel answers that each send point 2 back to the trial. */
  const thrice = (last: PanelAnswer = { moreTrials: [2] }) => ({
    trials: [firstTrial, [finding(2)], [finding(2)], [finding(2)]],
    panels: [{ moreTrials: [2] }, { moreTrials: [2] }, last],
  });

  it('is Stuck at the panel at a third time back to the trial, past its maxRounds', async () => {
    const run = await walk(thrice());
    assert.equal(run.runsOf('panel').length, 3, run.said());
    assert.equal(run.runsOf('trial').length, 3, run.said());
    const stuck = lane(run);
    assert.ok(stuck.kind === 'stuck', run.said());
    assert.equal('stepId' in stuck.reason ? stuck.reason.stepId : undefined, 'panel', run.said());
  });

  it('files the orders of an answer whose way back to the trial is past maxRounds', async () => {
    const run = await walk(thrice({ scaleUp: [scaledUp(1)], moreTrials: [2] }));
    assert.deepEqual(
      run.orders().map(({ title }) => title),
      ['Fix point-1'],
      run.said(),
    );
    assert.equal(run.runsOf('trial').length, 3, run.said());
    assert.equal(lane(run).kind, 'stuck', run.said());
  });

  // The wiring of the log alone: how it words them is pilot-actions.test.ts.
  it('logs through the driver the points of both trials and the orders of every panel round', async () => {
    const run = await walk({
      trials: [firstTrial, [finding(4), finding(5)]],
      panels: [{ scaleUp: [scaledUp(1)], moreTrials: [4, 5] }, { scaleUp: [scaledUp(4)] }],
    });
    loggedOnTap(run);
    const text = run.file();
    for (const point of [1, 2, 3, 4, 5]) {
      assert.ok(text.includes(`FOUND-${point} `), text);
    }
    const filed = run.orders();
    assert.equal(filed.length, 2, run.said());
    const logged = `${text}\n${run.logComments().join('\n')}`;
    for (const { number } of filed) {
      assert.match(logged, new RegExp(`(?:#|issues/)${number}\\b`));
    }
  });
});
