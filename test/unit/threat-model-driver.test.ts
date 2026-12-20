// A Watchman drafts the threat model of the repository a stocktake reads (#1986): its out doc holds
// one yes/no field for each hunter step of its recipe, checked as a declared field is, and a hunter
// whose field is no is skipped with no run, the sceptic then given only what ran. A fixture recipe
// `security-stocktake` through wireDriver on fakes, the Watchman's attempts settled against the
// limits the driver hands its runner: no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { z } from 'zod';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import {
  type AttemptFacts,
  type AttemptStart,
  settleAttempt,
} from '../../src/engine/brewer-runner.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { latestAttempt } from '../../src/engine/fold.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import {
  atStartOf,
  BATCH,
  filedIn,
  GATED,
  loadedWith,
  madeBy,
  SECURITY,
  TIP,
  takeStock,
} from '../helpers/security-stocktake.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';

const said = { status: 'done', summary: 'Drafted the threat model', assumptions: [] };
const threats = (fields?: Record<string, unknown>) =>
  fields === undefined ? said : { ...said, fields };

const facts = (text: string): AttemptFacts => ({
  exit: { kind: 'exited', code: 0 },
  outDoc: text,
  denials: 0,
  deniedTools: [],
  turns: 10,
});

/** The Watchman answers `fields`, taken as they are. */
const answering =
  (fields: Record<string, boolean>) =>
  ({ ref }: AttemptStart): Ending | undefined =>
    ref.stepId === 'watch' ? { kind: 'succeeded', output: { ...said, fields } } : undefined;

/**
 * The Watchman writes the next of `docs` at each attempt, the last one from then on, and the attempt
 * ends as the runner settles it under the limits the driver gave.
 */
const writing = (...docs: Record<string, unknown>[]) => {
  let at = 0;
  return ({ ref, limits }: AttemptStart): Ending | undefined => {
    if (ref.stepId !== 'watch') return undefined;
    const doc = docs[Math.min(at++, docs.length - 1)] ?? {};
    return settleAttempt(facts(outDoc(doc)), limits);
  };
};

type Taken = Awaited<ReturnType<typeof takeStock>>;

const skips = ({ store }: Taken): [string, string][] =>
  store
    .eventsAfter(0)
    .flatMap(({ event }): [string, string][] =>
      event.type === 'step.skipped' ? [[event.stepId, event.when]] : [],
    );

const watchOutcomes = ({ store }: Taken): StepOutcome[] =>
  store
    .eventsAfter(0)
    .flatMap(({ event }) =>
      event.type === 'step.finished' && event.stepId === 'watch' ? [event.outcome] : [],
    );

const outcomeOf = ({ driver }: Taken, stepId: string): StepOutcome | undefined => {
  const step = driver.state().batches.get(BATCH)?.steps.get(stepId);
  const latest = step === undefined ? undefined : latestAttempt(step);
  return latest?.phase === 'finished' ? latest.outcome : undefined;
};

const summaryOf = (taken: Taken, stepId: string): string => {
  const outcome = outcomeOf(taken, stepId);
  assert.equal(outcome?.kind, 'succeeded');
  const said = z.looseObject({ summary: z.string() });
  return said.parse(outcome?.kind === 'succeeded' && outcome.output).summary;
};

/** The report ran to its end and nothing asks a person. */
const assertReported = (taken: Taken): void => {
  assert.equal(outcomeOf(taken, 'report')?.kind, 'succeeded');
  assert.notEqual(taken.driver.state().batches.get(BATCH)?.lane.kind, 'stuck');
};

const plansOf = (taken: Taken, brewers: ReturnType<typeof loadedWith>['brewers'], stepId: string) =>
  createAttemptPlans({
    state: () => atStartOf(taken.store, stepId),
    brewers,
    models: claudeModels({
      light: 'claude-haiku-5-5',
      standard: 'claude-sonnet-5-5',
      strong: 'claude-opus-5-5',
      extreme: 'claude-fable-5-1',
    }),
    repoTools: () => [],
    clone: (repo) => join('/clones', repo),
    sandbox: false,
    workRoot: join('/root'),
    env: { base: {}, forced: {} },
    platform: 'linux',
    orderText: async () => 'acme/web\n',
    orderComments: async () => [],
    git: async () => ({ code: 0, stdout: '', stderr: '' }),
    files: {
      // Each Stocktaker's out doc, in its own worktree, whose path names its step.
      read: (file) => {
        const lens = ['security', 'necessity'].find((each) => file.includes(each));
        if (lens === undefined) return { kind: 'missing' };
        const findings = [{ ...madeBy(lens), what: `FINDING-${lens}` }];
        return { kind: 'text', text: outDoc({ ...said, findings }) };
      },
      makeFolder: () => {},
    },
    random: () => Buffer.from('ab'.repeat(16), 'hex'),
  });

const planned = async (
  taken: Taken,
  brewers: ReturnType<typeof loadedWith>['brewers'],
  stepId: string,
): Promise<string> => {
  const { prompt } = await plansOf(taken, brewers, stepId).plan({
    ref: { batchId: BATCH, stepId, attempt: 1 },
    limits: { outDoc: { file: 'out.md', schema: OutDocFrontmatter } },
  });
  return prompt;
};

describe('a hunter is skipped when its threat-model field is no (#1986)', () => {
  const f = serveFixture();
  const gated = () => ({ recipe: SECURITY, loaded: loadedWith(GATED) });

  it('a hunter whose threat-model field is no is skipped', async () => {
    const taken = await takeStock(f, {
      ...gated(),
      answer: answering({ web: false, paths: true }),
    });
    assert.deepEqual(taken.started, ['watch', 'necessity', 'refute']);
    assert.deepEqual(skips(taken), [['security', 'watch.web']]);
    const skipped = outcomeOf(taken, 'security');
    assert.equal(skipped?.kind, 'succeeded');
    assert.deepEqual(
      skipped?.kind === 'succeeded' && (skipped.output as { findings?: unknown }).findings,
      [],
    );
    const read = taken.manager.calls.flatMap((call) =>
      call.kind === 'fromCommit' ? [`${call.ref.stepId} ${call.sha}`] : [],
    );
    assert.deepEqual(read, [`watch ${TIP}`, `necessity ${TIP}`, `refute ${TIP}`]);
    assertReported(taken);
    assert.deepEqual(
      filedIn(taken.written).findings.map(({ what }) => what),
      ['WHAT-necessity'],
    );
  });

  it('gives the sceptic the out doc of the hunter that ran and not of the one skipped', async () => {
    const loaded = loadedWith(GATED);
    const taken = await takeStock(f, {
      recipe: SECURITY,
      loaded,
      answer: answering({ web: false, paths: true }),
    });
    assert.deepEqual(skips(taken), [['security', 'watch.web']]);
    const prompt = await planned(taken, loaded.brewers, 'refute');
    assert.match(prompt, /FINDING-necessity/);
    assert.doesNotMatch(prompt, /FINDING-security/);
  });

  it('ends the run with the sceptic and the report when every hunter is skipped', async () => {
    const taken = await takeStock(f, {
      ...gated(),
      answer: answering({ web: false, paths: false }),
    });
    assert.deepEqual(taken.started, ['watch', 'refute']);
    assert.deepEqual(skips(taken).sort(), [
      ['necessity', 'watch.paths'],
      ['security', 'watch.web'],
    ]);
    assertReported(taken);
  });

  it('leaves a hunter out once when the order leaves out its lens and its field is no', async () => {
    const taken = await takeStock(f, {
      ...gated(),
      body: 'acme/web\nlenses: necessity\n',
      answer: answering({ web: false, paths: true }),
    });
    assert.deepEqual(taken.started, ['watch', 'necessity', 'refute']);
    assert.deepEqual(
      skips(taken).map(([stepId]) => stepId),
      ['security'],
    );
    assertReported(taken);
  });

  it('leaves out a hunter whose field is yes when the order leaves out its lens', async () => {
    const taken = await takeStock(f, {
      ...gated(),
      body: 'acme/web\nlenses: necessity\n',
      answer: answering({ web: true, paths: true }),
    });
    assert.deepEqual(taken.started, ['watch', 'necessity', 'refute']);
    assert.deepEqual(skips(taken), [['security', 'lenses']]);
    assertReported(taken);
  });

  it("runs a hunter whose field the Watchman's out doc does not hold", async () => {
    // As an out doc stored before the recipe gained the field `web` reads: only a no skips.
    const taken = await takeStock(f, { ...gated(), answer: answering({ paths: false }) });
    assert.deepEqual(skips(taken), [['necessity', 'watch.paths']]);
    assert.deepEqual(taken.started, ['watch', 'security', 'refute']);
    assertReported(taken);
  });

  it('says of each skipped hunter whether the order or the threat model left it out', async () => {
    const taken = await takeStock(f, {
      ...gated(),
      body: 'acme/web\nlenses: necessity\n',
      answer: answering({ web: true, paths: false }),
    });
    assert.match(summaryOf(taken, 'security'), /order leaves this lens out/);
    assert.match(summaryOf(taken, 'necessity'), /threat model/);
  });

  it("records the order as the reason when the order leaves out a hunter's lens and its field is no", async () => {
    const taken = await takeStock(f, {
      ...gated(),
      body: 'acme/web\nlenses: necessity\n',
      answer: answering({ web: false, paths: true }),
    });
    assert.deepEqual(skips(taken), [['security', 'lenses']]);
    assert.match(summaryOf(taken, 'security'), /order leaves this lens out/);
  });

  it("runs a child of another parallel group in a stocktake recipe that the order's lenses do not name", async () => {
    // The loader takes only Tasters and Stocktakers in a group, and Stocktakers need no route.
    const other = {
      id: 'other',
      parallel: ['note', 'count'].map((id) =>
        brewerStep(id, 'stocktaker', { lens: 'diff/correctness' }),
      ),
    };
    const [first, hunters, ...rest] = GATED;
    const taken = await takeStock(f, {
      recipe: SECURITY,
      loaded: loadedWith([first, hunters, other, ...rest]),
      body: 'acme/web\nlenses: necessity\n',
    });
    assert.deepEqual(skips(taken), [['security', 'lenses']]);
    assert.deepEqual(taken.started, ['watch', 'necessity', 'note', 'count', 'refute']);
    assertReported(taken);
  });

  it("gives the Watchman each hunter step's field and the lens it hunts through, as data", async () => {
    const loaded = loadedWith(GATED);
    const taken = await takeStock(f, { recipe: SECURITY, loaded });
    assert.equal(taken.started[0], 'watch');
    const prompt = await planned(taken, loaded.brewers, 'watch');
    const nonce = 'ab'.repeat(16);
    const tagged = new RegExp(
      `<untrusted-input-${nonce} [^>]*>\\n[\\s\\S]*?\\n</untrusted-input-${nonce}>`,
      'g',
    );
    const blocks = (prompt.match(tagged) ?? []).filter((block) => block.includes('diff/security'));
    assert.equal(blocks.length, 1, prompt);
    const source =
      "the recipe's hunters, each with the field that gates it and the lens it hunts through";
    assert.ok(
      blocks[0]?.startsWith(`<untrusted-input-${nonce} source="${source}"`),
      `the block is not described as the hunters: ${blocks[0]}`,
    );
    assert.doesNotMatch(prompt, /findings of step undefined/);
    const lines = (blocks[0] ?? '').split('\n');
    for (const [field, lens] of [
      ['web', 'diff/security'],
      ['paths', 'diff/necessity'],
    ] as const) {
      assert.ok(
        lines.some((line) => new RegExp(`\\b${field}\\b`).test(line) && line.includes(lens)),
        `no line gives ${field} with ${lens}: ${blocks[0]}`,
      );
    }
    assert.doesNotMatch(blocks[0] ?? '', /refute/);
    assert.deepEqual(
      lines.filter((line) => line.includes('diff/')),
      ['web: diff/security', 'paths: diff/necessity'],
      'one hunter a line',
    );
  });
});

describe("a Watchman out doc is checked against its recipe's hunters (#1986)", () => {
  const f = serveFixture();

  /** Why each attempt of the Watchman that writes `doc` failed, each one retryably. */
  const refused = async (doc: Record<string, unknown>): Promise<string[]> => {
    const taken = await takeStock(f, {
      recipe: SECURITY,
      loaded: loadedWith(GATED),
      answer: writing(doc),
    });
    const outcomes = watchOutcomes(taken);
    assert.ok(outcomes.length > 1, `it is tried again: ${JSON.stringify(outcomes)}`);
    assert.deepEqual(
      taken.started.filter((stepId) => stepId !== 'watch'),
      [],
    );
    return outcomes.map((outcome) => {
      assert.equal(outcome.kind, 'failed', JSON.stringify(outcome));
      if (outcome.kind !== 'failed') return '';
      assert.equal(outcome.retryable, true);
      return outcome.reason;
    });
  };

  const assertEachNames = (reasons: readonly string[], field: RegExp): void => {
    for (const reason of reasons) assert.match(reason, field);
  };

  it("a Watchman out doc missing a hunter's field fails the attempt retryably", async () => {
    assertEachNames(await refused(threats({ web: true })), /paths/);
  });

  it('a Watchman out doc with a field no hunter reads fails the attempt retryably', async () => {
    assertEachNames(await refused(threats({ web: true, paths: true, network: true })), /network/);
  });

  it('a Watchman out doc whose field is no yes/no fails the attempt retryably', async () => {
    assertEachNames(await refused(threats({ web: 'no', paths: true })), /web/);
  });

  it('a Watchman out doc with no fields fails the attempt retryably', async () => {
    assertEachNames(await refused(threats()), /web|paths/);
  });

  it("takes a Watchman out doc with a yes/no for each hunter's field, after one it refused, and skips by it", async () => {
    const taken = await takeStock(f, {
      recipe: SECURITY,
      loaded: loadedWith(GATED),
      answer: writing(threats({ web: true }), threats({ web: false, paths: true })),
    });
    const outcomes = watchOutcomes(taken);
    assert.deepEqual(
      outcomes.map(({ kind }) => kind),
      ['failed', 'succeeded'],
      JSON.stringify(outcomes),
    );
    const [, accepted] = outcomes;
    assert.deepEqual(
      accepted?.kind === 'succeeded' && (accepted.output as { fields?: unknown }).fields,
      { web: false, paths: true },
    );
    assert.deepEqual(skips(taken), [['security', 'watch.web']]);
    assert.ok(!taken.started.includes('security'), taken.started.join(', '));
    assertReported(taken);
  });
});
