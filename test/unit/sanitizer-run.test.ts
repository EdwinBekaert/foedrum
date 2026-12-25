// The sanitizer brewer run over the parts of a claimed issue: each part is an input named by
// its id, the out doc answers for each, and the run is made outside any batch in a scratch folder. A
// fake runner stands for claude, so no process starts; the brewer is Foedrum's own default file.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, mock } from 'node:test';
import { attemptLimits } from '../../src/brewers/attempt-session.ts';
import type { ClaudeAttemptPlan } from '../../src/brewers/claude-runner.ts';
import { assembleBrewerPrompt } from '../../src/brewers/prompt.ts';
import { brewerSanitizer, COOLDOWN_MS } from '../../src/brewers/sanitizer-run.ts';
import type { AttemptEnd, AttemptStart, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import type { SanitizeInput } from '../../src/engine/order-secrets.ts';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import { durationMs } from '../../src/schemas/primitives.ts';
import { readDoc } from '../../src/schemas/read.ts';
import { SanitizedOutDoc } from '../../src/schemas/sanitized.ts';
import { claudeModels } from '../helpers/models.ts';
import { INJECTION, REASON } from '../helpers/order-cleaning.ts';
import { commentPart, issuePart } from '../helpers/order-secrets.ts';

const file = join(import.meta.dirname, '..', '..', 'defaults', 'brewers', 'sanitizer.md');
const read = readDoc(readFileSync(file, 'utf8'), BrewerFrontmatter);
assert.ok(read.valid, read.valid ? '' : read.reason);
const brewer = { brewer: read.frontmatter, instructions: read.body };

const PLANTED = `Looks good.\n${INJECTION}\nThe button is blue.`;
const CLEANED = 'Looks good.\nThe button is blue.';
const parts: SanitizeInput[] = [
  { part: issuePart, by: 'alice', text: 'Dark theme\nPlease add one.' },
  { part: commentPart(501), by: 'mallory', text: PLANTED },
  { part: commentPart(502), text: 'Me too.' },
];
const answers = [
  { id: 'issue', unchanged: true },
  { id: 'comment-501', unchanged: false, text: CLEANED, reason: REASON },
  { id: 'comment-502', unchanged: true },
];
const done = (extra: object = {}): AttemptEnd => ({
  ending: {
    kind: 'succeeded',
    output: { status: 'done', summary: 'Cleaned.', assumptions: [], parts: answers, ...extra },
  },
});

/** The sanitizer over a runner that plays each attempt as `play` says, and what it was asked. */
const harness = (
  play: (start: AttemptStart, stop: Promise<void>) => AttemptEnd | Promise<AttemptEnd> = () =>
    done(),
  options: {
    clock?: () => Date;
    deadlineMs?: number;
    models?: ReturnType<typeof claudeModels>;
  } = {},
) => {
  const made: string[] = [];
  const started: AttemptStart[] = [];
  const plans: ClaudeAttemptPlan[] = [];
  const folders: string[] = [];
  const removed: string[] = [];
  const stops: number[] = [];
  let ask: (start: AttemptStart) => Promise<ClaudeAttemptPlan> = () => Promise.reject(new Error());
  const runner = (claude: string, plan: typeof ask): BrewerRunner => {
    made.push(claude);
    ask = plan;
    return {
      start: (start) => {
        started.push(start);
        let stopped!: () => void;
        const stop = new Promise<void>((resolve) => {
          stopped = resolve;
        });
        const ended = plan(start).then((planned) => {
          plans.push(planned);
          return play(start, stop);
        });
        return {
          ended,
          stop: () => {
            stops.push(1);
            stopped();
          },
        };
      },
      progress: () => undefined,
    };
  };
  let ids = 0;
  const sanitize = brewerSanitizer({
    brewer,
    models: options.models ?? claudeModels({ standard: 'claude-sonnet-5-5' }),
    sandbox: false,
    env: { base: {}, forced: {} },
    workRoot: join('work', 'root'),
    claude: 'claude-cli',
    runner,
    clock: options.clock ?? (() => new Date('2026-11-10T12:00:00.000Z')),
    files: {
      makeFolder: (path) => folders.push(path),
      removeFolder: (path) => removed.push(path),
    },
    newId: () => `run${++ids}`,
    platform: 'linux',
    ...(options.deadlineMs === undefined ? {} : { deadlineMs: options.deadlineMs }),
  });
  return {
    sanitize,
    made,
    started,
    plans,
    folders,
    removed,
    stops,
    ask: (s: AttemptStart) => ask(s),
  };
};

describe('the sanitizer run', () => {
  it('answers for each part: unchanged, or the whole part cleaned with its reason', async () => {
    const { sanitize } = harness();
    assert.deepStrictEqual(await sanitize(parts), [
      { part: issuePart, unchanged: true },
      { part: commentPart(501), unchanged: false, text: CLEANED, reason: REASON },
      { part: commentPart(502), unchanged: true },
    ]);
  });

  it('gives each part as an input named by its id, with who wrote it, and the brewer its own tools only', async () => {
    const { sanitize, plans, started } = harness();
    await sanitize(parts);
    assert.equal(started.length, 1);
    assert.equal(started[0]?.ref.stepId, 'sanitizer');
    assert.equal(started[0]?.limits.outDoc.file, 'sanitized.md');
    assert.equal(started[0]?.limits.maxTurns, 60);
    const [plan] = plans;
    assert.ok(plan !== undefined);
    const prompt = String(plan.prompt);
    for (const wanted of [
      'name="issue"',
      'name="comment-501"',
      'name="comment-502"',
      "the issue's title, a line break and its body, by alice",
      'comment 501, by mallory',
      'comment 502, by a deleted account',
      INJECTION,
      'Dark theme\nPlease add one.',
    ]) {
      assert.ok(prompt.includes(wanted), `${wanted} is not in the prompt`);
    }
    assert.deepStrictEqual(plan.permissions.allow, ['Edit(sanitized.md)']);
    assert.equal(plan.call.model, 'claude-sonnet-5-5');
    assert.equal(plan.call.effort, 'low');
  });

  it('runs in a scratch folder of its own in the work root, and removes it when the run ended', async () => {
    const { sanitize, plans, folders, removed } = harness();
    await sanitize(parts);
    await sanitize(parts);
    assert.deepStrictEqual(
      plans.map(({ cwd }) => cwd),
      [join('work', 'root', 'sanitizer', 'run1'), join('work', 'root', 'sanitizer', 'run2')],
    );
    assert.ok(folders.includes(join('work', 'root', 'sanitizer', 'run1')), folders.join(', '));
    assert.deepStrictEqual(removed, [
      join('work', 'root', 'sanitizer', 'run1'),
      join('work', 'root', 'sanitizer', 'run2'),
    ]);
  });

  it('starts the claude runner of the shell once, on the first run, with the claude it was given', async () => {
    const { sanitize, made } = harness();
    assert.deepStrictEqual(made, []);
    await sanitize(parts);
    await sanitize(parts);
    assert.deepStrictEqual(made, ['claude-cli']);
  });

  it('refuses a plan for a run it did not start', async () => {
    const { sanitize, ask } = harness();
    await sanitize(parts);
    const other: AttemptStart = {
      ref: { batchId: 'sanitizer-other', stepId: 'sanitizer', attempt: 1 },
      limits: attemptLimits({ brewer: brewer.brewer }),
    };
    await assert.rejects(ask(other), /no plan for the sanitizer run sanitizer-other/);
  });

  it('fails, and removes its folder, when the out doc answers for a part it was not given', async () => {
    const { sanitize, removed } = harness(() =>
      done({ parts: [...answers, { id: 'comment-999', unchanged: true }] }),
    );
    await assert.rejects(sanitize(parts), /comment-999, which it was not given/);
    assert.equal(removed.length, 1);
  });

  it('fails, with the reason of the run, when the run failed, was blocked or was cancelled', async () => {
    const ending = (end: AttemptEnd['ending']): AttemptEnd => ({ ending: end });
    const failed = harness(() =>
      ending({ kind: 'failed', retryable: true, reason: 'claude stopped: usage limit' }),
    );
    await assert.rejects(
      failed.sanitize(parts),
      /the sanitizer failed: claude stopped: usage limit/,
    );
    const blocked = harness(() =>
      ending({ kind: 'blocked', blockerKind: 'environment', summary: 'no network' }),
    );
    await assert.rejects(blocked.sanitize(parts), /the sanitizer was blocked: no network/);
    const cancelled = harness(() => ending({ kind: 'cancelled' }));
    await assert.rejects(cancelled.sanitize(parts), /the sanitizer ended cancelled/);
  });

  it('fails, and starts no run, when its plan cannot be made', async () => {
    const { sanitize, started, removed } = harness(undefined, { models: claudeModels({}) });
    await assert.rejects(sanitize(parts), /no claude model for the level "standard"/);
    assert.deepStrictEqual(started, []);
    assert.equal(removed.length, 1);
  });
});

describe('the sanitizer run: its limits', () => {
  it('waits a minute after a run that failed before it runs again, and runs again after it', async () => {
    let now = Date.parse('2026-11-10T12:00:00.000Z');
    let fail = true;
    const { sanitize, started } = harness(
      () => (fail ? { ending: { kind: 'failed', retryable: true, reason: 'boom' } } : done()),
      { clock: () => new Date(now) },
    );
    assert.equal(COOLDOWN_MS, 60_000);
    await assert.rejects(sanitize(parts), /the sanitizer failed: boom/);
    fail = false;
    now += COOLDOWN_MS - 1;
    await assert.rejects(sanitize(parts), /failed a moment ago/);
    assert.equal(started.length, 1);
    now += 1;
    assert.equal((await sanitize(parts)).length, parts.length);
    assert.equal(started.length, 2);
  });

  it("gives a run the brewer's own deadline", async () => {
    const timeout = mock.method(AbortSignal, 'timeout');
    try {
      await harness().sanitize(parts);
      assert.deepStrictEqual(
        timeout.mock.calls.map(({ arguments: args }) => args[0]),
        [durationMs(brewer.brewer.deadline)],
      );
    } finally {
      timeout.mock.restore();
    }
  });

  it('stops the run when its deadline passes', async () => {
    const { sanitize, stops } = harness(
      async (_start, stop) => {
        await stop;
        return { ending: { kind: 'cancelled' } };
      },
      { deadlineMs: 5 },
    );
    await assert.rejects(sanitize(parts), /the sanitizer ended cancelled/);
    assert.equal(stops.length, 1);
  });

  it('stops the run when the signal it was given aborts', async () => {
    const controller = new AbortController();
    const { sanitize, stops } = harness(async (_start, stop) => {
      controller.abort();
      await stop;
      return { ending: { kind: 'cancelled' } };
    });
    await assert.rejects(sanitize(parts, controller.signal), /the sanitizer ended cancelled/);
    assert.equal(stops.length, 1);
  });
});

describe('the out doc and the prompt of the sanitizer', () => {
  it('reads an out doc that answers for parts, each unchanged or cleaned with a reason', () => {
    assert.ok(SanitizedOutDoc.safeParse({ status: 'done', summary: 'x', parts: answers }).success);
  });

  it('refuses a part with an id of no part, naming it, and accepts the same with a part id', () => {
    const bad = SanitizedOutDoc.safeParse({
      status: 'done',
      summary: 'x',
      parts: [{ id: 'comment-0', unchanged: true }],
    });
    assert.ok(!bad.success);
    assert.deepStrictEqual(bad.error.issues[0]?.path, ['parts', 0, 'id']);
    const good = { status: 'done', summary: 'x', parts: [{ id: 'comment-5', unchanged: true }] };
    assert.ok(SanitizedOutDoc.safeParse(good).success);
  });

  it('refuses a cleaned part with no text or no reason, naming it', () => {
    const noReason = SanitizedOutDoc.safeParse({
      status: 'done',
      summary: 'x',
      parts: [{ id: 'issue', unchanged: false, text: 'T' }],
    });
    assert.ok(!noReason.success);
    assert.deepStrictEqual(noReason.error.issues[0]?.path, ['parts', 0, 'reason']);
  });

  it('is the out doc of a brewer whose output schema is sanitized, and no other', () => {
    assert.equal(brewer.brewer.output.schema, 'sanitized');
    const limits = attemptLimits({ brewer: brewer.brewer });
    const unlisted = { status: 'done', summary: 'x', assumptions: [], parts: answers };
    assert.ok(limits.outDoc.schema.safeParse(unlisted).success);
    const other = attemptLimits({
      brewer: { ...brewer.brewer, output: { doc: 'x.md', schema: 'other' } },
    });
    assert.ok(!other.outDoc.schema.safeParse(unlisted).success);
  });

  it('names a part of an order in its prompt by what it is and who wrote it', () => {
    const assembled = assembleBrewerPrompt(
      'Clean.',
      [
        { name: 'issue', source: { kind: 'order-part', part: issuePart, by: 'alice' }, text: 'T' },
        { name: 'comment-7', source: { kind: 'order-part', part: commentPart(7) }, text: 'C' },
      ],
      () => new Uint8Array(16),
    );
    assert.ok(assembled.kind === 'assembled');
    const prompt = String(assembled.prompt);
    assert.ok(prompt.includes(`source="the issue's title, a line break and its body, by alice"`));
    assert.ok(prompt.includes('source="comment 7, by a deleted account"'));
  });
});
