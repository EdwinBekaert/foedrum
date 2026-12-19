// The docsOnly guard around the brewer runner: the documentation step's commits change the base's
// docs part only, and never a decision record it already held. Through an injected map reader, an
// inner runner and a fake git that answers from the files before the attempt and what it changed.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { docsGuarded } from '../../src/checks/docs-guard.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import type { AttemptEnd, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import type { Docs } from '../../src/engine/docs-step.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import type { TestMap } from '../../src/schemas/test-map.ts';
import type { Git } from '../../src/workspace/git.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

const batchId = '12-1';
const at = '2026-12-19T12:00:00.000Z';
const deadlineAt = '2026-12-19T13:00:00.000Z';
const start = 'a'.repeat(40);
const built = '1'.repeat(40);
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

const docs: Docs = {
  decisions: 'docs/adr',
  pages: [
    { paths: ['docs/design/checks/*.md'], describes: ['src/checks/**'] },
    { paths: ['README.md'], describes: ['src/cli/**'] },
  ],
};

/** The test map as it is read, with `part` as its docs part, or without one. */
const mapOf = (part?: Docs): MapRead => ({
  kind: 'map',
  map: {
    derivedFrom: { globs: ['**/package.json'], paths: ['package.json'] },
    modules: [],
    ...(part === undefined ? {} : { docs: part }),
  } as unknown as TestMap,
});

/** The files the worktree held before the attempt. */
const before = [
  '.foedrum/test-map.jsonc',
  'README.md',
  'docs/adr/0001-first.md',
  'docs/adr/README.md',
  'docs/design/checks/test-map.md',
  'src/app.ts',
];

type Change = readonly ['A' | 'M' | 'D', string];

const under = (path: string, spec: string): boolean =>
  spec.includes('*') || path === spec || path.startsWith(`${spec.replace(/\/$/, '')}/`);

/** git's answers for a worktree that held `before` and whose attempt made `changes`. */
const answerOf = (changes: readonly Change[], args: readonly string[]): string | undefined => {
  const end = args.indexOf('--');
  const specs = end === -1 ? [] : args.slice(end + 1).map((s) => s.replace(/^:\([a-z,]+\)/, ''));
  const wanted = (path: string) => specs.length === 0 || specs.some((spec) => under(path, spec));
  const nul = (values: readonly string[]) => values.map((value) => `${value}\0`).join('');
  if (args.includes('diff')) {
    const filter = args.find((arg) => arg.startsWith('--diff-filter='))?.split('=')[1];
    const kept = changes.filter(
      ([status, path]) => (filter === undefined || filter.includes(status)) && wanted(path),
    );
    if (args.includes('--name-status'))
      return nul(kept.flatMap(([status, path]) => [status, path]));
    return nul(kept.map(([, path]) => path));
  }
  if (args.includes('ls-tree')) {
    const folder = specs.length > 0 ? specs : [args.at(-1) ?? ''];
    const held = before.filter((path) => folder.some((spec) => under(path, spec)));
    if (args.includes('--name-only')) return nul(held);
    return nul(held.map((path) => `100644 blob ${'e'.repeat(40)}\t${path}`));
  }
  if (args.includes('cat-file')) {
    const path = args.at(-1)?.split(':').slice(1).join(':') ?? '';
    return before.includes(path) ? '' : undefined;
  }
  return '';
};

const committed: AttemptEnd = {
  ending: { kind: 'succeeded', output: { status: 'done', summary: 'Documented' } },
};

const guarded = async ({
  changes = [] as readonly Change[],
  atBase = mapOf(docs),
  later = undefined as MapRead | undefined,
  inner = committed,
  docsOnly = true,
  /** git's stderr when every read fails. */
  broken = undefined as string | undefined,
} = {}) => {
  const asked: string[] = [];
  const git: Git = async (_cwd, args) => {
    asked.push(args.join(' '));
    if (broken !== undefined) return { code: 128, stdout: '', stderr: broken };
    const stdout = answerOf(changes, args);
    return stdout === undefined
      ? { code: 128, stdout: '', stderr: 'fatal: no such path\n' }
      : { code: 0, stdout, stderr: '' };
  };
  const runner: BrewerRunner = {
    start: () => ({ ended: Promise.resolve(inner), stop: () => {} }),
    progress: () => undefined,
  };
  const brewers = docsGuarded({
    runner,
    state: () => fold(events),
    docsOnly: () => docsOnly,
    mapAt: async (_repo, commit) => (commit === start ? atBase : (later ?? atBase)),
    git,
    clone: () => join('/work', 'acme.api', 'clone.git'),
  });
  const limits = { outDoc: { file: 'docs.md', schema: OutDocFrontmatter } };
  const end = await brewers.start({ ref, limits }).ended;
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
  it('the docs-only guard fails an attempt that changed a code file', async () => {
    const changes: Change[] = [
      ['M', 'README.md'],
      ['M', 'src/app.ts'],
    ];
    const reason = refused((await guarded({ changes })).end);
    assert.match(reason, /docsOnly/);
    assert.match(reason, /src\/app\.ts/);
    assert.doesNotMatch(reason, /README\.md/);
  });

  it('the docs-only guard fails an attempt that edited an existing decision record', async () => {
    const changes: Change[] = [['M', 'docs/adr/0001-first.md']];
    const reason = refused((await guarded({ changes })).end);
    assert.match(reason, /docsOnly/);
    assert.match(reason, /docs\/adr\/0001-first\.md/);
  });

  it('the docs-only guard fails an attempt that deleted an existing decision record', async () => {
    const changes: Change[] = [['D', 'docs/adr/0001-first.md']];
    assert.match(refused((await guarded({ changes })).end), /docs\/adr\/0001-first\.md/);
  });

  it('the docs-only guard passes a new decision record and an edited design page', async () => {
    const changes: Change[] = [
      ['A', 'docs/adr/0002-second.md'],
      ['M', 'docs/design/checks/test-map.md'],
      ['M', 'README.md'],
    ];
    const { end, asked } = await guarded({ changes });
    assert.deepEqual(end, committed);
    assert.ok(asked.length > 0, "the attempt's commits were not read");
  });

  it('the docs-only guard passes an attempt that committed nothing', async () => {
    assert.deepEqual((await guarded()).end, committed);
  });

  it('the docs-only guard holds a page glob and the decisions folder to their own paths', async () => {
    for (const path of ['docs/design/checks/more/deep.md', 'docs/adr-notes/a.md', 'CLAUDE.md']) {
      const { end } = await guarded({ changes: [['A', path]] });
      assert.ok(refused(end).includes(path), path);
    }
  });

  it('the docs-only guard reads the base docs part, so a part the batch widened lets nothing through', async () => {
    const widened: Docs = { pages: [{ paths: ['src/**', '.foedrum/**'], describes: ['**'] }] };
    const changes: Change[] = [
      ['M', '.foedrum/test-map.jsonc'],
      ['M', 'src/app.ts'],
    ];
    const reason = refused((await guarded({ changes, later: mapOf(widened) })).end);
    assert.match(reason, /\.foedrum\/test-map\.jsonc/);
    assert.match(reason, /src\/app\.ts/);
  });

  it('the docs-only guard fails any change where the base has no docs part', async () => {
    for (const atBase of [mapOf(), mapOf('none')]) {
      const { end } = await guarded({ changes: [['M', 'README.md']], atBase });
      assert.match(refused(end), /README\.md/);
    }
  });

  it('the docs-only guard names ten of the paths it refuses and counts the rest', async () => {
    const files = Array.from({ length: 12 }, (_, n) => `src/f${n + 1}.ts`);
    const changes = files.map((path): Change => ['A', path]);
    const reason = refused((await guarded({ changes })).end);
    for (const path of files.slice(0, 10)) assert.ok(reason.includes(path), path);
    assert.ok(!reason.includes('src/f11.ts'), reason);
    assert.match(reason, /and 2 more/);
  });

  it("blocks on the environment when git cannot list the docs step's commits", async () => {
    const { end } = await guarded({ broken: 'warning: x\nfatal: bad object\n' });
    assert.ok(end.ending.kind === 'blocked', JSON.stringify(end.ending));
    assert.equal(end.ending.blockerKind, 'environment');
    assert.match(end.ending.summary, /docsOnly.*fatal: bad object/);
  });

  it('leaves a brewer without docsOnly unguarded, and reads no commits of it', async () => {
    const { end, asked } = await guarded({ changes: [['M', 'src/app.ts']], docsOnly: false });
    assert.deepEqual(end, committed);
    assert.deepEqual(asked, []);
  });

  it('leaves a docs attempt that did not succeed as it ended', async () => {
    const inner: AttemptEnd = { ending: { kind: 'cancelled' } };
    const { end } = await guarded({ changes: [['M', 'src/app.ts']], inner });
    assert.deepEqual(end, inner);
  });
});
