// The docsOnly guard around the brewer runner: the documentation step's commits change the base's
// docs part only, and never a decision record the base holds. Through an injected map reader, an
// inner runner and a fake git over the batch's commits.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { docsGuarded } from '../../src/checks/docs-guard.ts';
import { LIST_MS } from '../../src/checks/survey.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import { baseMergeKey } from '../../src/engine/base-merge.ts';
import type { AttemptEnd, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import type { Docs } from '../../src/engine/docs-step.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import type { Git } from '../../src/workspace/git.ts';
import { docsMapOf } from '../helpers/docs-map.ts';
import { eventBuilders, proofChosenEvent, recipeChosenBy } from '../helpers/events.ts';
import {
  type FileChange,
  historyGit,
  historyOf,
  killedOnce,
  stoppedForOutput,
} from '../helpers/history-git.ts';
import { usage } from '../helpers/lens-events.ts';

const batchId = '12-1';
const at = '2026-12-19T12:00:00.000Z';
const deadlineAt = '2026-12-19T13:00:00.000Z';
// Where the batch started, where the docs attempt did, and where the attempt's commits end.
const start = 'a'.repeat(40);
const built = '1'.repeat(40);
const tip = '2'.repeat(40);
// What main had when the batch merged it, before the docs attempt.
const main = 'b'.repeat(40);
const ref = { batchId, stepId: 'docs', attempt: 1 };

const worktreeAt = (stepId: string, commit: string) => ({
  repo: 'acme/api',
  path: join('/work', stepId, '1'),
  branch: `foedrum/${batchId}/${stepId}/1`,
  commit,
});

const events: Event[] = [
  eventBuilders['batch.ordered']({ batchId, order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId, recipe: 'pint', reason: 'l' }),
  eventBuilders['step.scheduled']({ batchId, stepId: 'implement', attempt: 1, deadlineAt }),
  eventBuilders['step.started']({
    at,
    batchId,
    stepId: 'implement',
    attempt: 1,
    worktree: worktreeAt('implement', start),
  }),
  eventBuilders['step.finished']({
    at,
    batchId,
    stepId: 'implement',
    attempt: 1,
    outcome: { kind: 'succeeded', output: null },
    tip: built,
  }),
  eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
  eventBuilders['step.started']({ at, ...ref, worktree: worktreeAt('docs', built) }),
];

/** The same batch, once it merged main at `main`: `built` is its merge commit. */
const mergedEvents: Event[] = [
  ...events,
  eventBuilders['effect.applied']({
    key: effectKey.encode(baseMergeKey({ batchId, stepId: 'implement', attempt: 1 })),
    result: { base: main, merged: built },
  }),
];

/** A prove attempt of another batch, which runs the docs attempt again where that one started. */
const proof = { batchId: '20-1', stepId: 'prove', attempt: 1 };

/** The events of `source`, then those of the batch whose prove attempt proves its docs attempt. */
const provenAfter = (source: readonly Event[]): Event[] => [
  ...source,
  eventBuilders['batch.ordered']({
    batchId: proof.batchId,
    order: { issue: 20 },
    routeBy: deadlineAt,
  }),
  recipeChosenBy.label({ batchId: proof.batchId, recipe: 'repitch', reason: 'l' }),
  eventBuilders['step.scheduled']({ ...proof, deadlineAt }),
  proofChosenEvent({ ...proof, source: { batch: batchId, step: 'docs', attempt: 1 } }),
  eventBuilders['step.started']({ at, ...proof, worktree: worktreeAt('prove', built) }),
];

const docs: Docs = {
  decisions: 'docs/adr',
  pages: [
    { paths: ['docs/design/checks/*.md'], describes: ['src/checks/**'] },
    { paths: ['README.md'], describes: ['src/cli/**'] },
  ],
};

const atStart = [
  '.foedrum/test-map.jsonc',
  'README.md',
  'docs/adr/0001-first.md',
  'docs/adr/README.md',
  'docs/design/checks/test-map.md',
  'src/app.ts',
];

/** What the steps before the docs step changed: code, and a decision record of their own. */
const implemented: FileChange[] = ['src/app.ts', 'src/feature.ts', 'docs/adr/0002-built.md'];

const succeeded: AttemptEnd = {
  ending: { kind: 'succeeded', output: { status: 'done', summary: 'Documented' } },
};

const guarded = async ({
  changes = [] as readonly FileChange[],
  atBase = docsMapOf(docs),
  later = undefined as MapRead | undefined,
  inner = succeeded,
  docsOnly = true,
  /** git's stderr when every read fails. */
  broken = undefined as string | undefined,
  /** The batch's events, and the attempt of them the guard ends. */
  batch = events,
  target = ref,
  /** What main gained since the batch started, which `built` merged. */
  gained = [] as readonly FileChange[],
  through = (git: Git): Git => git,
} = {}) => {
  const asked: string[] = [];
  const history = historyOf(
    start,
    atStart,
    [
      [main, start, gained],
      [built, main, implemented],
      [tip, built, changes],
    ],
    {
      [`foedrum/${batchId}/implement/1`]: built,
      [`foedrum/${batchId}/docs/1`]: tip,
      [`foedrum/${proof.batchId}/prove/1`]: tip,
    },
  );
  const failing: Git = async (_cwd, args) => {
    asked.push(args.join(' '));
    return { code: 128, stdout: '', stderr: broken ?? '' };
  };
  const runner: BrewerRunner = {
    start: () => ({ ended: Promise.resolve(inner), stop: () => {} }),
    progress: () => undefined,
  };
  const brewers = docsGuarded({
    runner,
    state: () => fold(batch),
    docsOnly: () => docsOnly,
    mapAt: async (_repo, commit) => (commit === start ? atBase : (later ?? atBase)),
    // The rest it is asked is whether the merge is on the line to the attempt's branch: it is.
    git: through(
      broken === undefined
        ? historyGit(history, asked, () => ({ code: 0, stdout: '', stderr: '' }))
        : failing,
    ),
    clone: () => join('/work', 'acme.api', 'clone.git'),
  });
  const limits = { outDoc: { file: 'docs.md', schema: OutDocFrontmatter } };
  const end = await brewers.start({ ref: target, limits }).ended;
  return { end, asked };
};

/** Why the guard failed the attempt for another one to try. */
const refused = (end: AttemptEnd): string => {
  assert.equal(end.ending.kind, 'failed', JSON.stringify(end.ending));
  assert.ok(end.ending.kind === 'failed');
  assert.equal(end.ending.retryable, true);
  return end.ending.reason;
};

describe('docsGuarded: the docs step changes documentation only', () => {
  it("forwards the inner runner's progress while a brewer's session runs", () => {
    const session = { lastProgressAt: new Date(at), turnsWithoutProgress: 3 };
    const brewers = docsGuarded({
      runner: {
        start: () => ({ ended: new Promise<AttemptEnd>(() => {}), stop: () => {} }),
        progress: () => session,
      },
      state: () => fold(events),
      docsOnly: () => true,
      mapAt: async () => docsMapOf(docs),
      git: async () => assert.fail('no git while the session runs'),
      clone: () => join('/work', 'acme.api', 'clone.git'),
    });
    brewers.start({ ref, limits: { outDoc: { file: 'docs.md', schema: OutDocFrontmatter } } });
    assert.deepEqual(brewers.progress(ref), session);
  });

  it('the docs-only guard fails an attempt that changed a code file', async () => {
    const reason = refused((await guarded({ changes: ['README.md', 'src/app.ts'] })).end);
    assert.match(reason, /docsOnly/);
    assert.match(reason, /src\/app\.ts/);
    assert.doesNotMatch(reason, /README\.md/);
    // What the steps before the attempt changed is not its own.
    assert.doesNotMatch(reason, /src\/feature\.ts/);
  });

  it('the docs-only guard fails an attempt that edited an existing decision record', async () => {
    const reason = refused((await guarded({ changes: ['docs/adr/0001-first.md'] })).end);
    assert.match(reason, /docsOnly/);
    assert.match(reason, /docs\/adr\/0001-first\.md/);
  });

  it('the docs-only guard passes an attempt that corrected a record the batch itself added', async () => {
    for (const batch of [events, mergedEvents]) {
      const { end } = await guarded({ changes: ['docs/adr/0002-built.md'], batch });
      assert.deepEqual(end, succeeded);
    }
  });

  it('the docs-only guard passes an attempt that renamed or deleted a record the batch itself added', async () => {
    const own = 'docs/adr/0002-built.md';
    for (const change of [
      ['R', own, 'docs/adr/0012-built.md'],
      ['D', own],
    ] as const) {
      const { end } = await guarded({ changes: [change] });
      assert.deepEqual(end, succeeded, change[0]);
    }
  });

  it('the docs-only guard fails an attempt that edited a record main gained and the batch merged', async () => {
    const reason = refused(
      (
        await guarded({
          gained: ['docs/adr/0005-from-main.md'],
          changes: ['docs/adr/0002-built.md', 'docs/adr/0005-from-main.md'],
          batch: mergedEvents,
        })
      ).end,
    );
    assert.match(reason, /docs\/adr\/0005-from-main\.md/);
    assert.doesNotMatch(reason, /0002-built/);
  });

  it('blocks on the environment when git cannot list the records the batch added', async () => {
    const through =
      (git: Git): Git =>
      async (cwd, args, options) =>
        args.includes('--diff-filter=A')
          ? { code: 128, stdout: '', stderr: 'fatal: bad object\n' }
          : git(cwd, args, options);
    const { end } = await guarded({ changes: ['docs/adr/0002-built.md'], through });
    assert.ok(end.ending.kind === 'blocked', JSON.stringify(end.ending));
    assert.equal(end.ending.blockerKind, 'environment');
    assert.match(end.ending.summary, /docsOnly.*fatal: bad object/);
  });

  it('the docs-only guard fails an attempt that deleted an existing decision record', async () => {
    const { end } = await guarded({ changes: [['D', 'docs/adr/0001-first.md']] });
    assert.match(refused(end), /docs\/adr\/0001-first\.md/);
  });

  it('the docs-only guard fails an attempt that moved a code file into the documentation', async () => {
    const { end } = await guarded({
      changes: [['R', 'src/app.ts', 'docs/design/checks/app.md']],
    });
    assert.match(refused(end), /src\/app\.ts/);
  });

  it('the docs-only guard fails an attempt that renamed an existing decision record', async () => {
    const { end } = await guarded({
      changes: [['R', 'docs/adr/0001-first.md', 'docs/adr/0009-renamed.md']],
    });
    assert.match(refused(end), /docs\/adr\/0001-first\.md/);
  });

  it('the docs-only guard passes a new decision record and an edited design page', async () => {
    const changes = ['docs/adr/0003-second.md', 'docs/design/checks/test-map.md', 'README.md'];
    const { end, asked } = await guarded({ changes });
    assert.deepEqual(end, succeeded);
    assert.ok(asked.length > 0, "the attempt's commits were not read");
  });

  it('the docs-only guard passes an attempt that committed nothing', async () => {
    assert.deepEqual((await guarded()).end, succeeded);
  });

  it('the docs-only guard holds a page glob and the decisions folder to their own paths', async () => {
    for (const path of ['docs/design/checks/more/deep.md', 'docs/adr-notes/a.md', 'CLAUDE.md']) {
      const { end } = await guarded({ changes: [path] });
      assert.ok(refused(end).includes(path), path);
    }
  });

  it('the docs-only guard reads the base docs part, so a part the batch widened lets nothing through', async () => {
    const widened: Docs = { pages: [{ paths: ['src/**', '.foedrum/**'], describes: ['**'] }] };
    const changes = ['.foedrum/test-map.jsonc', 'src/app.ts'];
    const reason = refused((await guarded({ changes, later: docsMapOf(widened) })).end);
    assert.match(reason, /\.foedrum\/test-map\.jsonc/);
    assert.match(reason, /src\/app\.ts/);
  });

  it('the docs-only guard passes a prove attempt that changed what its source batch may', async () => {
    const changes = ['README.md', 'docs/adr/0002-built.md', 'docs/adr/0003-second.md'];
    for (const source of [events, mergedEvents]) {
      const { end } = await guarded({
        changes,
        batch: provenAfter(source),
        target: proof,
        later: docsMapOf(),
      });
      assert.deepEqual(end, succeeded);
    }
  });

  it('the docs-only guard refuses a prove attempt only the paths its source batch may not change', async () => {
    const { end } = await guarded({
      gained: ['docs/adr/0005-from-main.md'],
      changes: ['README.md', 'docs/adr/0002-built.md', 'docs/adr/0005-from-main.md', 'src/app.ts'],
      batch: provenAfter(mergedEvents),
      target: proof,
    });
    const reason = refused(end);
    assert.match(reason, /docs\/adr\/0005-from-main\.md/);
    assert.match(reason, /src\/app\.ts/);
    assert.doesNotMatch(reason, /README|0002-built/);
  });

  it('the docs-only guard fails any change where the base has no docs part', async () => {
    for (const atBase of [docsMapOf(), docsMapOf('none')]) {
      const { end } = await guarded({ changes: ['README.md'], atBase });
      assert.match(refused(end), /README\.md/);
    }
  });

  it('the docs-only guard names ten of the paths it refuses and counts the rest', async () => {
    const files = Array.from({ length: 12 }, (_, n) => `src/g${n + 10}.ts`);
    const reason = refused((await guarded({ changes: files })).end);
    for (const path of files.slice(0, 10)) assert.ok(reason.includes(path), path);
    assert.ok(!reason.includes(files[10] ?? ''), reason);
    assert.match(reason, /and 2 more/);
  });

  it("blocks on the environment when git cannot list the docs step's commits", async () => {
    const { end } = await guarded({ broken: 'warning: x\nfatal: bad object\n' });
    assert.ok(end.ending.kind === 'blocked', JSON.stringify(end.ending));
    assert.equal(end.ending.blockerKind, 'environment');
    assert.match(end.ending.summary, /docsOnly.*fatal: bad object/);
  });

  it('blocks on the environment when git was stopped part way through the listing', async () => {
    // What git had listed by then is allowed, so judging it as the whole would pass the attempt.
    const { end } = await guarded({ changes: ['README.md'], through: stoppedForOutput });
    assert.ok(end.ending.kind === 'blocked', JSON.stringify(end.ending));
    assert.equal(end.ending.blockerKind, 'environment');
    assert.match(end.ending.summary, /docsOnly.*git printed too much output/);
  });

  it("reads a resumed attempt's commits on the branch of the attempt it continues", async () => {
    const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
    const worktree = worktreeAt('docs', built);
    const session = { id, agent: 'claude_sub', worktree: worktree.path };
    const second = { ...ref, attempt: 2 };
    const resumed: Event[] = [
      ...events.slice(0, -1),
      eventBuilders['step.started']({ at, ...ref, session, worktree }),
      eventBuilders['step.finished']({
        at,
        ...ref,
        outcome: { kind: 'failed', retryable: true, reason: 'the brewer process exited' },
      }),
      eventBuilders['step.scheduled']({ ...second, deadlineAt, retry: true }),
      eventBuilders['step.started']({ at, ...second, session: { ...session, resumes: id } }),
    ];
    const { end } = await guarded({ changes: ['src/app.ts'], batch: resumed, target: second });
    assert.match(refused(end), /src\/app\.ts/);
  });

  it("asks git again for the docs step's commits when the deadline killed the listing", async () => {
    const { end } = await guarded({ changes: ['src/app.ts'], through: killedOnce });
    assert.match(refused(end), /src\/app\.ts/);
  });

  it("the docs-only guard lists the step's commits with a 30 second limit", async () => {
    const limits: (number | undefined)[] = [];
    const through =
      (git: Git): Git =>
      async (cwd, args, options) => {
        limits.push(options?.timeoutMs);
        return git(cwd, args, options);
      };
    const { end } = await guarded({ changes: ['README.md'], through });
    assert.deepEqual(end, succeeded);
    assert.equal(LIST_MS, 30_000);
    assert.deepEqual(limits, [LIST_MS]);
  });

  // What the runner read of the attempt's stream, which the guard's own end must not lose.
  const spent = {
    usage: usage(11, 22, 33, 44),
    receipt: { complete: true, turns: 4, edits: 1, toolErrors: [], denied: [] },
  };

  it('an attempt the docs guard refuses keeps its usage, receipt and out doc', async () => {
    const records = { ...spent, outDoc: '---\n{ "status": "done" }\n---\nDocumented\n' };
    const inner: AttemptEnd = { ...succeeded, ...records };
    const { end } = await guarded({ changes: ['src/app.ts'], inner });
    refused(end);
    const { ending: _, ...kept } = end;
    assert.deepEqual(kept, records);
  });

  it('an attempt the docs guard cannot read keeps its usage, receipt and handover', async () => {
    const records = { ...spent, handover: ['Start at the design pages'] };
    const inner: AttemptEnd = { ...succeeded, ...records };
    const { end } = await guarded({ broken: 'fatal: bad object\n', inner });
    assert.equal(end.ending.kind, 'blocked');
    const { ending: _, ...kept } = end;
    assert.deepEqual(kept, records);
  });

  it('leaves a brewer without docsOnly unguarded, and reads no commits of it', async () => {
    const { end, asked } = await guarded({ changes: ['src/app.ts'], docsOnly: false });
    assert.deepEqual(end, succeeded);
    assert.deepEqual(asked, []);
  });

  it('leaves a docs attempt that did not succeed as it ended', async () => {
    const inner: AttemptEnd = { ending: { kind: 'cancelled' } };
    const { end } = await guarded({ changes: ['src/app.ts'], inner });
    assert.deepEqual(end, inner);
  });
});
