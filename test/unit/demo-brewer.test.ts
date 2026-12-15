import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  DEMO_GIT_CONFIG,
  DEMO_SCRIPT,
  type DemoBrewersOptions,
  demoBrewers,
} from '../../scripts/demo/brewer.ts';
import type { Life } from '../../scripts/demo/core.ts';
import type { ClaudeAttemptPlan } from '../../src/brewers/claude-runner.ts';
import type { AttemptStart, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import {
  FiningOutDoc,
  OutDocFrontmatter,
  SurveyOutDoc,
  surveyOf,
  TastingOutDoc,
} from '../../src/schemas/out-doc.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';
import { NIP_SCRIPT } from '../helpers/nip-fixture.ts';

const cwd = resolve('/work/demo.web/attempts/1-1/gauge/1');
const startOf = (stepId: string, attempt: number): AttemptStart => ({
  ref: { batchId: '1-1', stepId, attempt },
  limits: { outDoc: { file: 'gauge.md', schema: OutDocFrontmatter } },
});
const start = startOf('gauge', 1);
const plan = async () => ({ cwd, prompt: 'Gauge the order' }) as unknown as ClaudeAttemptPlan;

/** The brewers with a git that answers `code` and records every call and write in `log`. */
const brewers = (life: Life, options: Partial<DemoBrewersOptions> = {}, code = 0) => {
  const log: string[] = [];
  const git: Git = async (at, args): Promise<GitResult> => {
    log.push(`git ${at} ${args.slice(0, 1).join(' ')}`);
    return { code, stdout: '', stderr: code === 0 ? '' : 'fatal: no identity' };
  };
  const runner = demoBrewers({
    plan,
    git,
    write: (path) => log.push(`write ${path}`),
    life,
    crash: () => log.push('crash'),
    ...options,
  });
  return { runner, log };
};

/** The out doc of a Taster's attempt of `stepId`, which must succeed. */
const tasted = async (runner: BrewerRunner, stepId: string, attempt: number) => {
  const end = await runner.start({
    ref: { batchId: '1-1', stepId, attempt },
    limits: { outDoc: { file: 'taste.md', schema: TastingOutDoc } },
  }).ended;
  assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end));
  const doc = end.ending.kind === 'succeeded' ? end.ending.output : undefined;
  return doc as {
    verdict?: string;
    findings?: {
      file?: string;
      line?: number;
      why?: string;
      severity?: string;
      introduced?: boolean;
    }[];
  };
};

/** Lets every pending promise and git call settle. */
const settled = async () => {
  for (let n = 0; n < 5; n += 1) await new Promise((done) => setTimeout(done, 0));
};

describe('the demo brewers', () => {
  it("play the Gauger of the Nip fixture: its test and out doc, committed in the attempt's worktree", async () => {
    const prompts: string[] = [];
    const { runner, log } = brewers('finish', {
      brewed: (ref, prompt) => prompts.push(`${ref.stepId}#${ref.attempt} ${prompt}`),
    });
    const { ending } = await runner.start(start).ended;
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
    const files = Object.keys(NIP_SCRIPT.gauge?.[0]?.files ?? {});
    assert.deepStrictEqual(log, [
      ...files.map((file) => `write ${join(cwd, file)}`),
      `write ${join(cwd, 'gauge.md')}`,
      `git ${cwd} add`,
      `git ${cwd} commit`,
    ]);
    assert.deepStrictEqual(prompts, ['gauge#1 Gauge the order']);
  });

  describe("the Gauger's git calls, whole", () => {
    const gitCalls = async () => {
      const calls: { args: readonly string[]; config: unknown }[] = [];
      const { runner } = brewers('finish', {
        git: async (_at, args, options) => {
          calls.push({ args, config: options?.config });
          return { code: 0, stdout: '', stderr: '' };
        },
      });
      const { ending } = await runner.start(start).ended;
      assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
      return calls;
    };
    const scripted = NIP_SCRIPT.gauge?.[0];

    it('commit again as an empty commit when the resumed worktree holds the commit already, keeping the scripted flags and message after it', async () => {
      const [, commit] = await gitCalls();
      assert.deepStrictEqual(commit?.args, [
        'commit',
        '--allow-empty',
        '-q',
        '-m',
        scripted?.message,
      ]);
    });

    it('add the scripted files as the script says, with no flag of the commit', async () => {
      const [add, ...rest] = await gitCalls();
      assert.deepStrictEqual(add?.args, ['add', '--', ...Object.keys(scripted?.files ?? {})]);
      assert.equal(rest.length, 1);
    });

    it("give both git calls the demo's git configuration", async () => {
      const calls = await gitCalls();
      assert.equal(calls.length, 2);
      assert.deepStrictEqual(
        calls.map((call) => call.config),
        [DEMO_GIT_CONFIG, DEMO_GIT_CONFIG],
      );
    });
  });

  it("play the Gauger's script for a retry of an attempt lost with an earlier process", async () => {
    const { runner } = brewers('finish');
    const { ending } = await runner.start(startOf('gauge', 2)).ended;
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });

  it("play each step's script in turn per batch: the Cellarman's two fixes, and each batch's Gauger", async () => {
    const messages: string[] = [];
    const { runner } = brewers('finish', {
      git: async (_at, args) => {
        if (args[0] === 'commit') messages.push(args.at(-1) ?? '');
        return { code: 0, stdout: '', stderr: '' };
      },
    });
    const of = (batchId: string, stepId: string, attempt: number) => ({
      ...startOf(stepId, attempt),
      ref: { batchId, stepId, attempt },
    });
    for (const start of [
      of('1-1', 'implement', 1),
      of('1-1', 'implement', 2),
      of('1-1', 'gauge', 1),
      of('2-1', 'gauge', 1),
    ]) {
      const { ending } = await runner.start(start).ended;
      assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
    }
    assert.deepStrictEqual(messages, [
      NIP_SCRIPT.implement?.[0]?.message,
      NIP_SCRIPT.implement?.[1]?.message,
      NIP_SCRIPT.gauge?.[0]?.message,
      NIP_SCRIPT.gauge?.[0]?.message,
    ]);
  });

  it('in the life that crashes, are killed once the commit is made, before the attempt ends', async () => {
    const { runner, log } = brewers('crash');
    let ended = false;
    void runner.start(start).ended.then(() => {
      ended = true;
    });
    await settled();
    assert.equal(log.at(-1), 'crash');
    assert.match(log.at(-2) ?? '', / commit$/);
    assert.equal(ended, false);
  });

  it("in the life that crashes, play the Maltster's survey to its end, committing the test map, and crash only after the Gauger's commit", async () => {
    const { runner, log } = brewers('crash');
    const { ending } = await runner.start({
      ref: { batchId: '1-1', stepId: 'survey', attempt: 1 },
      limits: { outDoc: { file: 'survey.md', schema: SurveyOutDoc } },
    }).ended;
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
    assert.equal(ending.kind === 'succeeded' && surveyOf(ending.output)?.map, 'new');
    assert.deepStrictEqual(log, [
      `write ${join(cwd, '.foedrum', 'test-map.jsonc')}`,
      `write ${join(cwd, 'survey.md')}`,
      `git ${cwd} add`,
      `git ${cwd} commit`,
    ]);
    void runner.start(start).ended;
    await settled();
    assert.equal(log.at(-1), 'crash');
    assert.match(log.at(-2) ?? '', / commit$/);
  });

  it('in the life that crashes, do not crash once the attempt was stopped while it committed', async () => {
    let commit = (): void => {};
    const log: string[] = [];
    const { runner } = brewers('crash', {
      git: async (_at, args) => {
        if (args[0] === 'commit') await new Promise<void>((done) => (commit = done));
        return { code: 0, stdout: '', stderr: '' };
      },
      crash: () => log.push('crash'),
    });
    const run = runner.start(start);
    await settled();
    // The engine stops the attempt (a deadline, or serve's own stop) while git still commits.
    run.stop();
    commit();
    const { ending } = await run.ended;
    assert.equal(ending.kind, 'cancelled', JSON.stringify(ending));
    assert.deepStrictEqual(log, []);
  });

  it('let the Cellar look at the attempt once it has started, before the brewer writes', async () => {
    let looked = (): void => {};
    const { runner, log } = brewers('finish', {
      started: async (ref) => {
        log.push(`started ${ref.stepId}#${ref.attempt}`);
        await new Promise<void>((done) => (looked = done));
      },
    });
    const run = runner.start(start);
    await settled();
    assert.deepStrictEqual(log, ['started gauge#1']);
    looked();
    const { ending } = await run.ended;
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });

  it('cancel an attempt stopped while the Cellar shows it, before the brewer writes', async () => {
    let looked = (): void => {};
    const { runner, log } = brewers('crash', {
      started: async () => {
        log.push('started');
        await new Promise<void>((done) => (looked = done));
      },
    });
    const run = runner.start(start);
    await settled();
    run.stop();
    looked();
    const { ending } = await run.ended;
    assert.equal(ending.kind, 'cancelled', JSON.stringify(ending));
    assert.deepStrictEqual(log, ['started']);
  });

  it('brew on when the Cellar cannot show the attempt: showing it never fails it', async () => {
    const { runner } = brewers('finish', {
      started: async () => {
        throw new Error('the store is locked');
      },
    });
    const { ending } = await runner.start(start).ended;
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });

  it("play the four Tasters of the parallel group's first round: correctness asks for changes, the others approve, each with a finding of its own, and no commit", async () => {
    const { runner, log } = brewers('finish');
    const findings: string[] = [];
    for (const [stepId, verdict] of [
      ['correctness', 'changes'],
      ['security', 'approve'],
      ['test-design', 'approve'],
      ['design-conformance', 'approve'],
    ] as const) {
      const doc = await tasted(runner, stepId, 1);
      assert.equal(doc.verdict, verdict, stepId);
      assert.equal(doc.findings?.length, 1, `${stepId}: ${JSON.stringify(doc.findings)}`);
      findings.push(doc.findings?.[0]?.why ?? '');
    }
    assert.equal(new Set(findings).size, 4, findings.join('\n'));
    assert.deepStrictEqual(log, [
      `write ${join(cwd, 'taste.md')}`,
      `write ${join(cwd, 'taste.md')}`,
      `write ${join(cwd, 'taste.md')}`,
      `write ${join(cwd, 'taste.md')}`,
    ]);
  });

  it("keep correctness's round 1 as it is: it asks for changes with one major finding the change introduced", async () => {
    const { runner } = brewers('finish');
    const doc = await tasted(runner, 'correctness', 1);
    assert.equal(doc.verdict, 'changes');
    assert.equal(doc.findings?.length, 1);
    assert.equal(doc.findings?.[0]?.severity, 'major');
    assert.equal(doc.findings?.[0]?.introduced, true);
  });

  it("mark no finding of any scripted Taster as there before the change: each is on the order's new code (#1424)", () => {
    const marked: string[] = [];
    let seen = 0;
    for (const [stepId, turns] of Object.entries(DEMO_SCRIPT)) {
      for (const [index, turn] of turns.entries()) {
        for (const found of turn.tasting?.findings ?? []) {
          seen += 1;
          if (found.introduced !== true) {
            marked.push(`${stepId}#${index + 1}: ${JSON.stringify(found)}`);
          }
        }
      }
    }
    assert.ok(seen > 0);
    assert.deepStrictEqual(marked, []);
  });

  it("play round 1's three approving Tasters with a minor finding the change introduced each, which goes back with correctness's round (#1424)", async () => {
    const { runner } = brewers('finish');
    for (const stepId of ['security', 'test-design', 'design-conformance']) {
      const doc = await tasted(runner, stepId, 1);
      assert.equal(doc.verdict, 'approve', stepId);
      assert.deepStrictEqual(
        doc.findings?.map(({ severity, introduced }) => ({ severity, introduced })),
        [{ severity: 'minor', introduced: true }],
        stepId,
      );
    }
  });

  it("end round 2 on only minor findings: security approves with one minor finding the change introduced, at a place round 1's was not, and the other three approve with none (#1424)", async () => {
    const { runner } = brewers('finish');
    const [first] = (await tasted(runner, 'security', 1)).findings ?? [];
    const second = await tasted(runner, 'security', 2);
    assert.equal(second.verdict, 'approve');
    assert.equal(second.findings?.length, 1, JSON.stringify(second.findings));
    const [left] = second.findings ?? [];
    assert.equal(left?.severity, 'minor');
    assert.equal(left?.introduced, true);
    assert.notDeepEqual([left?.file, left?.line], [first?.file, first?.line]);
    for (const stepId of ['correctness', 'test-design', 'design-conformance']) {
      // The scripted runner plays a step's turns in the order it starts them: play round 1 first.
      await tasted(runner, stepId, 1);
      const again = await tasted(runner, stepId, 2);
      assert.equal(again.verdict, 'approve', stepId);
      assert.deepStrictEqual(again.findings, [], stepId);
    }
  });

  it("play the tasting loop (ADR 0193, ADR 0354): the Cellarman's third attempt fixes correctness's finding, dismisses the others with a reason, and every lens's second round approves, security's with one minor finding left open", async () => {
    const messages: string[] = [];
    const { runner } = brewers('finish', {
      git: async (_at, args) => {
        if (args[0] === 'commit') messages.push(args.at(-1) ?? '');
        return { code: 0, stdout: '', stderr: '' };
      },
    });
    const [finding] = (await tasted(runner, 'correctness', 1)).findings ?? [];
    let fixed: unknown;
    for (const attempt of [1, 2, 3]) {
      const { ending } = await runner.start(startOf('implement', attempt)).ended;
      assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
      if (ending.kind === 'succeeded') fixed = ending.output;
    }
    assert.equal(messages.length, 3, messages.join('\n'));
    assert.equal(messages[2], DEMO_SCRIPT.implement?.[2]?.message);
    const dispositions = (fixed as { dispositions?: Record<string, unknown>[] }).dispositions ?? [];
    assert.deepStrictEqual(dispositions[0], {
      file: finding?.file,
      line: finding?.line,
      disposition: 'fixed',
      why: 'greet trims the name before it asks whether it is empty',
    });
    const round2 = await tasted(runner, 'correctness', 2);
    assert.equal(round2.verdict, 'approve');
    assert.deepStrictEqual(round2.findings, []);
    // Every other lens's round 1 finding goes back with correctness's round, and is dismissed with
    // a reason at its place; in the second round each approves, and only security's minor finding
    // is left open.
    for (const stepId of ['security', 'test-design', 'design-conformance']) {
      const [found] = (await tasted(runner, stepId, 1)).findings ?? [];
      const disposed = dispositions.find((each) => each.step === stepId);
      assert.equal(disposed?.disposition, 'dismissed', stepId);
      assert.equal(disposed?.file, found?.file, stepId);
      assert.equal(disposed?.line, found?.line, stepId);
      const again = await tasted(runner, stepId, 2);
      assert.equal(again.verdict, 'approve', stepId);
      assert.equal(again.findings?.length, stepId === 'security' ? 1 : 0, stepId);
    }
    // The Finer runs after each of the Cellarman's three attempts.
    for (const attempt of [1, 2, 3]) {
      const { ending } = await runner.start({
        ref: { batchId: '1-1', stepId: 'fine', attempt },
        limits: { outDoc: { file: 'fine.md', schema: FiningOutDoc } },
      }).ended;
      assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
    }
  });

  it("write each attempt's out doc to the file its limits name, whatever its step", async () => {
    const { runner, log } = brewers('finish');
    for (const [stepId, schema] of [
      ['correctness', TastingOutDoc],
      ['gauge', OutDocFrontmatter],
    ] as const) {
      const named: AttemptStart = {
        ref: { batchId: '1-1', stepId, attempt: 1 },
        limits: { outDoc: { file: `${stepId}-out.md`, schema } },
      };
      const { ending } = await runner.start(named).ended;
      assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
    }
    assert.deepStrictEqual(
      log.filter((line) => line.endsWith('-out.md')),
      [`write ${join(cwd, 'correctness-out.md')}`, `write ${join(cwd, 'gauge-out.md')}`],
    );
  });

  it("name the shipped recipe pint in each sub-order of the Brewmaster's plan, in the plan and in its corrected one", () => {
    const rounds = DEMO_SCRIPT.plan ?? [];
    assert.equal(rounds.length, 2);
    for (const round of rounds) {
      const doc = round.doc as { subOrders?: { id?: string; recipe?: string }[] };
      assert.deepStrictEqual(
        doc.subOrders?.map((entry) => [entry.id, entry.recipe]),
        [
          ['languages', 'pint'],
          ['readme', 'pint'],
        ],
      );
    }
  });

  it('fail the attempt, not the tick, when git cannot commit, and do not crash', async () => {
    const { runner, log } = brewers('crash', {}, 128);
    const { ending } = await runner.start(start).ended;
    assert.equal(ending.kind, 'failed');
    assert.match(JSON.stringify(ending), /no identity/);
    assert.ok(!log.includes('crash'));
  });
});
