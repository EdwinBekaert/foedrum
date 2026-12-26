// The house-yeast rules of an attempt that writes the tests before the batch changed any file: they
// are chosen for the paths the Maltster's map names, or the plan entry's, and for the test files the
// base has in the modules those paths fall in. git, the test map and the files are fakes; no process
// starts. Design: docs/design/house-yeast.md.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import * as attemptHouseYeast from '../../src/brewers/attempt-house-yeast.ts';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { DEFAULT_MAX_OUTPUT_BYTES } from '../../src/platform/processes.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Lesson } from '../../src/schemas/lesson.ts';
import { TestMap } from '../../src/schemas/test-map.ts';
import type { Git } from '../../src/workspace/git.ts';
import { brewerText, recipeText, writerFile } from '../helpers/brewery-files.ts';
import { eventBuilders, proofChosenEvent, recipeChosenBy } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { scopedRuleText } from '../helpers/rule-file.ts';
import { WHY } from '../helpers/rule-why.ts';
import { asSubOrder, planTouching } from '../helpers/sub-order-plan.ts';

const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
const workRoot = join('/root');
const deadlineAt = '2026-10-24T13:00:00.000Z';
const at = '2026-10-15T12:00:00.000Z';
const sessionId = ['0f8fad5b', 'd9cb', '469f', 'a165', '70867728950e'].join('-');

/** The repository's rules, one for each place a choice by file can tell apart. */
const RULES: Record<string, string> = {
  everywhere: scopedRuleText('everywhere', {}, 'Name things plainly.'),
  'api-code': scopedRuleText('api-code', { globs: ['api/src/**'] }, 'Every wait has a deadline.'),
  'api-other': scopedRuleText('api-other', { globs: ['api/src/other.ts'] }, 'Keep it as it is.'),
  'api-tests': scopedRuleText(
    'api-tests',
    { globs: ['api/test/**'], lens: 'diff/test-design' },
    'One test, one case.',
  ),
  'web-code': scopedRuleText('web-code', { globs: ['web/src/**'] }, 'A button has a label.'),
  'web-tests': scopedRuleText(
    'web-tests',
    { globs: ['web/test/**'], lens: 'diff/test-design' },
    'A test names what it pins.',
  ),
  'web-deep': scopedRuleText('web-deep', { globs: ['web/test/deep/**'] }, 'One menu a test.'),
  'docs-tone': scopedRuleText('docs-tone', { globs: ['docs/**'] }, 'One sentence per line.'),
};

/** The rules of `RULES` named by `ids`, the repository's whole set in one test. */
const only = (...ids: string[]): Record<string, string> =>
  Object.fromEntries(ids.map((id) => [id, RULES[id] ?? assert.fail(`no rule ${id}`)]));

const moduleOf = (name: string) => ({
  name,
  code: [`${name}/src/**`],
  tests: { paths: [`${name}/test/**`] },
  testReport: { format: 'tap' as const, path: `${name}/report.tap` },
  coverage: 'none' as const,
});
const testMap: MapRead = {
  kind: 'map',
  map: TestMap.parse({
    derivedFrom: { globs: ['package.json'], paths: ['package.json'] },
    modules: [moduleOf('api'), moduleOf('web')],
  }),
};

/** The files of the base. */
const TREE = [
  'api/src/limit.ts',
  'api/src/other.ts',
  'api/test/limit.test.ts',
  'docs/guide.md',
  'web/src/button.ts',
  'web/test/button.test.ts',
  'web/test/deep/menu.test.ts',
];

/**
 * git in the clone: the rule files at `base`, the base's files as `ls-tree -r` lists them in the form
 * asked for, and the files the batch changed. As the runner does, it stops an output past the call's
 * limit, or past the default one when the call names none.
 */
const repository = ({
  rules = RULES,
  tree = TREE,
  changed = '',
}: {
  rules?: Record<string, string>;
  tree?: readonly string[];
  changed?: string;
} = {}): Git => {
  const blobs = Object.keys(rules).map((id, i) => ({ id, blob: String(i + 1).padStart(40, '0') }));
  return async (_cwd, args, options) => {
    const ok = (stdout: string) => {
      const limit = options?.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
      if (Buffer.byteLength(stdout) <= limit) {
        return { code: 0, stdout, stderr: '' };
      }
      const start = Buffer.from(stdout).subarray(0, limit).toString();
      return { code: null, stdout: start, stderr: '', killed: 'too-much-output' as const };
    };
    if (args.includes('diff') && args.includes('--name-status')) {
      const lines = changed.split('\n').filter((line) => line !== '');
      return ok(lines.map((line) => `${line.split('\t').join('\0')}\0`).join(''));
    }
    if (args.includes('ls-tree') && args.includes('.foedrum/house-yeast/')) {
      return ok(
        blobs
          .map(({ id, blob }) => `100644 blob ${blob}\t.foedrum/house-yeast/${id}.md\0`)
          .join(''),
      );
    }
    if (args.includes('ls-tree')) {
      if (!args.includes('-r') || !args.includes(base)) return ok('');
      const end = args.includes('-z') ? '\0' : '\n';
      const named = args.includes('--name-only') || args.includes('--name-status');
      const size = args.includes('-l') || args.includes('--long') ? '      10' : '';
      return ok(
        tree
          .map((path, i) => {
            const blob = `f${String(i).padStart(39, '0')}`;
            return named ? `${path}${end}` : `100644 blob ${blob}${size}\t${path}${end}`;
          })
          .join(''),
      );
    }
    if (args.includes('cat-file')) {
      const asked = (options?.stdin ?? '').split('\n').filter((line) => line !== '');
      return ok(
        asked
          .map((blob) => {
            const text = rules[blobs.find((each) => each.blob === blob)?.id ?? ''] ?? '';
            return `${blob} blob ${Buffer.byteLength(text)}\n${text}\n`;
          })
          .join(''),
      );
    }
    return ok('');
  };
};

/** The default brewers, `brewers` on top, with the recipe amber of `steps`. */
const brewersOf = (steps: readonly unknown[], brewers: { path: string; text: string }[] = []) => {
  const loaded = loadRecipes({
    ...readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')),
    brewers,
    recipes: [
      {
        path: 'recipes/amber.jsonc',
        text: recipeText('amber', [...steps, { action: 'openPullRequest' }], { testFirst: false }),
      },
    ],
  });
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  return loaded.brewers;
};

const mapStep = brewerStep('map', 'maltster-map');
const gauging = () => brewersOf([mapStep, brewerStep('gauge', 'gauger')]);

const treeOf = (stepId: string, attempt: number) => join('/work', `${stepId}-${attempt}`);

/** Attempt `attempt` of `stepId`, started in its own worktree at `commit`; `end` finishes it. */
const ran = (
  stepId: string,
  {
    attempt = 1,
    commit = base,
    end,
    output = null,
    when = at,
  }: { attempt?: number; commit?: string; end?: string; output?: unknown; when?: string } = {},
): Event[] => {
  const ref = { batchId: '12-1', stepId, attempt };
  const path = treeOf(stepId, attempt);
  return [
    eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
    eventBuilders['step.started']({
      ...ref,
      at: when,
      session: { id: sessionId, agent: 'claude_sub', worktree: path },
      worktree: { repo: 'acme/api', path, branch: `foedrum/12-1/${stepId}/${attempt}`, commit },
    }),
    ...(end === undefined
      ? []
      : [
          eventBuilders['step.finished']({
            ...ref,
            at: when,
            outcome:
              end === 'failed'
                ? { kind: 'failed', retryable: true, reason: 'claude exited' }
                : { kind: 'succeeded', output: output as null },
            ...(end === 'failed' ? { program: { version: '2.1.301', model: 'opus' } } : {}),
          }),
        ]),
  ];
};

const ordered: Event[] = [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'amber', reason: 'label', source: 'label' }),
];
const mapped = [...ordered, ...ran('map', { end: 'done' })];

/** A map's out doc whose lines name `paths`. */
const mapDoc = (...paths: string[]): string =>
  [
    '---',
    '{"status":"done","summary":"Mapped","assumptions":[]}',
    '---',
    ...paths.map((path) => `- ${path}:1-9 — where the order lands`),
    'done',
  ].join('\n');

interface Scene {
  events: Event[];
  brewers?: ReturnType<typeof brewersOf>;
  git?: Git;
  /** The paths the map names. */
  paths?: readonly string[];
  /** What the base's test map reads as; with none, the driver gives no reader. */
  map?: MapRead;
}

/** The plan of attempt `attempt` of `stepId` of batch 12-1. */
const planOf = (
  stepId: string,
  { events, brewers = gauging(), git = repository(), paths = ['api/src/limit.ts'], map }: Scene,
  attempt = 1,
) => {
  const plans = createAttemptPlans({
    state: () => fold(events),
    brewers,
    models: claudeModels({ standard: 'claude-sonnet-5-5', strong: 'opus' }),
    repoTools: () => [],
    clone: (repo) => join('/clones', repo),
    sandbox: false,
    workRoot,
    env: { base: { PATH: '/usr/bin' }, forced: {} },
    platform: 'linux',
    orderText: async () => 'Wait for a bottle to be merged.',
    orderComments: async () => [],
    git,
    houseYeast: { files: [], keptIn: () => 'repo' },
    ...(map === undefined
      ? {}
      : {
          testMapAt: async (_repo: string, commit: string): Promise<MapRead> =>
            commit === base ? map : { kind: 'none' },
        }),
    files: {
      read: (file) => ({ kind: 'text', text: /map/.test(file) ? mapDoc(...paths) : 'out' }),
      makeFolder: () => {},
    },
  });
  const ref = { batchId: '12-1', stepId, attempt };
  return plans.plan({ ref, limits: plans.limits(ref) });
};

/** The ids of the rules the attempt's plan records, sorted, and those it cut. */
const rulesOf = async (plan: ReturnType<typeof planOf>) => {
  const { houseYeast } = await plan;
  return { selected: houseYeast?.selected.toSorted(), cut: houseYeast?.cut };
};
const chosen = (...selected: string[]) => ({ selected: selected.toSorted(), cut: [] });

const firstGauge = [...mapped, ...ran('gauge')];

describe('the rules of a first test-writing attempt, by the files the order will touch (#830)', () => {
  it('a first gauge attempt gets the rules that match the paths of the map', async () => {
    const plan = planOf('gauge', {
      events: firstGauge,
      paths: ['web/src/button.ts', 'docs/guide.md'],
      git: repository({ rules: only('everywhere', 'web-code', 'docs-tone', 'api-code') }),
    });
    assert.deepEqual(await rulesOf(plan), chosen('everywhere', 'web-code', 'docs-tone'));
    assert.match((await plan).prompt, /source="house-yeast rule web-code, file /);
  });

  it("a first gauge attempt with no map gets the rules that match its plan entry's paths", async () => {
    const plan = planOf('gauge', {
      events: [...asSubOrder(ordered, ['api/src/limit.ts']), ...ran('gauge')],
      brewers: brewersOf([brewerStep('gauge', 'gauger')]),
      git: repository({ rules: only('everywhere', 'api-code', 'web-code') }),
    });
    assert.deepEqual(await rulesOf(plan), chosen('everywhere', 'api-code'));
  });

  it("a first gauge attempt with a map and a plan entry gets the rules of the map's paths", async () => {
    const plan = planOf('gauge', {
      events: [
        ...asSubOrder(ordered, ['api/src/limit.ts']),
        ...ran('map', { end: 'done' }),
        ...ran('gauge'),
      ],
      paths: ['web/src/button.ts'],
      git: repository({ rules: only('api-code', 'web-code') }),
    });
    assert.deepEqual(await rulesOf(plan), chosen('web-code'));
  });

  it('a first gauge attempt gets the test rules when the map names no test file', async () => {
    const plan = planOf('gauge', {
      events: firstGauge,
      map: testMap,
      git: repository({ rules: only('api-code', 'api-tests', 'api-other') }),
    });
    // api/src/other.ts is a file of the base, but of no test area, and the map does not name it.
    assert.deepEqual(await rulesOf(plan), chosen('api-code', 'api-tests'));
  });

  it('a first gauge attempt gets the test rules of only the modules the map touches', async () => {
    const plan = planOf('gauge', {
      events: firstGauge,
      map: testMap,
      paths: ['web/src/button.ts'],
      git: repository({ rules: only('web-code', 'web-tests', 'api-tests') }),
    });
    assert.deepEqual(await rulesOf(plan), chosen('web-code', 'web-tests'));
  });

  it("a first gauge attempt counts the module whose test area holds a path of the map's", async () => {
    const plan = planOf('gauge', {
      events: firstGauge,
      map: testMap,
      paths: ['web/test/button.test.ts'],
      git: repository({ rules: only('web-deep', 'api-tests') }),
    });
    assert.deepEqual(await rulesOf(plan), chosen('web-deep'));
  });

  it("a first gauge attempt gets every module's test rules when the map's paths fall in none", async () => {
    const plan = planOf('gauge', {
      events: firstGauge,
      map: testMap,
      paths: ['docs/guide.md'],
      git: repository({ rules: only('docs-tone', 'api-tests', 'web-tests', 'web-code') }),
    });
    assert.deepEqual(await rulesOf(plan), chosen('docs-tone', 'api-tests', 'web-tests'));
  });

  it("a first gauge attempt with no map and no plan entry gets every module's test rules", async () => {
    const plan = planOf('gauge', {
      events: [...ordered, ...ran('gauge')],
      brewers: brewersOf([brewerStep('gauge', 'gauger')]),
      map: testMap,
      git: repository({ rules: only('everywhere', 'api-tests', 'web-tests', 'api-code') }),
    });
    assert.deepEqual(await rulesOf(plan), chosen('everywhere', 'api-tests', 'web-tests'));
  });

  it("a first attempt with no readable test map still runs with the map's rules", async () => {
    const plan = planOf('gauge', {
      events: firstGauge,
      map: { kind: 'unreadable', reason: 'it is not JSON' },
      git: repository({ rules: only('everywhere', 'api-code', 'api-tests') }),
    });
    assert.deepEqual(await rulesOf(plan), chosen('everywhere', 'api-code'));
  });

  it("a first gauge attempt whose module has no test file at the base still runs with the map's rules", async () => {
    const plan = planOf('gauge', {
      events: firstGauge,
      map: testMap,
      git: repository({
        rules: only('api-code', 'api-tests', 'web-tests'),
        tree: ['api/src/limit.ts', 'web/test/button.test.ts'],
      }),
    });
    assert.deepEqual(await rulesOf(plan), chosen('api-code'));
  });

  it("a first gauge attempt gets the test rules of a base whose file listing passes git's default limit", async () => {
    // Each path is over 1,000 bytes, so the listing is past the limit of a call that names none.
    const many = Array.from(
      { length: Math.ceil(DEFAULT_MAX_OUTPUT_BYTES / 1000) },
      (_, i) => `docs/generated/${'x'.repeat(1000)}/${i}.md`,
    );
    const plan = planOf('gauge', {
      events: firstGauge,
      map: testMap,
      git: repository({ rules: only('api-tests'), tree: [...many, 'api/test/limit.test.ts'] }),
    });
    assert.deepEqual(await rulesOf(plan), chosen('api-tests'));
  });

  it("a first gauge attempt lists the base's files within the listing limit the module exports", async () => {
    const limits: unknown[] = [];
    const inner = repository({ rules: only('api-tests') });
    const git: Git = (cwd, args, options) => {
      if (args.includes('ls-tree') && args.includes('-r')) limits.push(options?.maxOutputBytes);
      return inner(cwd, args, options);
    };
    await planOf('gauge', { events: firstGauge, map: testMap, git });
    // Read from the module's namespace, so the suite loads while the constant is not exported.
    const { MAX_LISTING_BYTES } = attemptHouseYeast as Record<string, unknown>;
    assert.deepEqual(limits, [MAX_LISTING_BYTES]);
  });

  it('a first gauge attempt has no token budget for the rules of the map and the tests', async () => {
    const long = (id: string, glob: string) =>
      scopedRuleText(id, { globs: [glob] }, 'x'.repeat(4800));
    const plan = planOf('gauge', {
      events: firstGauge,
      map: testMap,
      git: repository({
        rules: {
          'long-code': long('long-code', 'api/src/**'),
          'long-tests': long('long-tests', 'api/test/**'),
        },
      }),
    });
    assert.deepEqual(await rulesOf(plan), chosen('long-code', 'long-tests'));
  });

  it('a retry of a gauge attempt that changed no file gets the rules of the map', async () => {
    const plan = planOf(
      'gauge',
      {
        events: [...mapped, ...ran('gauge', { end: 'failed' }), ...ran('gauge', { attempt: 2 })],
        git: repository({ rules: only('api-code', 'web-code') }),
      },
      2,
    );
    assert.deepEqual(await rulesOf(plan), chosen('api-code'));
  });

  it('a gauge attempt after commits that changed no file gets the rules of the map', async () => {
    const plan = planOf(
      'gauge',
      {
        events: [
          ...mapped,
          ...ran('gauge', { end: 'done' }),
          ...ran('gauge', { attempt: 2, commit: head }),
        ],
        map: testMap,
        git: repository({ rules: only('api-code', 'api-tests', 'web-code') }),
      },
      2,
    );
    assert.deepEqual(await rulesOf(plan), chosen('api-code', 'api-tests'));
  });

  it('a gauge attempt after commits that only deleted a file gets no rule of the map or the tests', async () => {
    const plan = planOf(
      'gauge',
      {
        events: [
          ...mapped,
          ...ran('gauge', { end: 'done' }),
          ...ran('gauge', { attempt: 2, commit: head }),
        ],
        map: testMap,
        git: repository({
          rules: only('everywhere', 'api-code', 'api-tests', 'web-code'),
          changed: 'D\tweb/src/button.ts\n',
        }),
      },
      2,
    );
    // The batch changed a file, so the changed files choose, and a deleted file matches no rule.
    assert.deepEqual(await rulesOf(plan), chosen('everywhere'));
  });

  it('a first nip attempt gets the rules that match the paths of the map', async () => {
    const plan = planOf('nip', {
      events: [...mapped, ...ran('nip')],
      brewers: brewersOf([mapStep, brewerStep('nip', 'nipper')]),
      paths: ['web/src/button.ts'],
      git: repository({ rules: only('everywhere', 'web-code', 'api-code') }),
    });
    assert.deepEqual(await rulesOf(plan), chosen('everywhere', 'web-code'));
  });

  it('a first nip attempt gets the test rules when the map names no test file', async () => {
    const plan = planOf('nip', {
      events: [...mapped, ...ran('nip')],
      brewers: brewersOf([mapStep, brewerStep('nip', 'nipper')]),
      map: testMap,
      git: repository({ rules: only('api-code', 'api-tests', 'web-tests') }),
    });
    assert.deepEqual(await rulesOf(plan), chosen('api-code', 'api-tests'));
  });

  it('a first reproduce attempt gets the rules that match the paths of the map', async () => {
    const plan = planOf('reproduce', {
      events: [...mapped, ...ran('reproduce')],
      brewers: brewersOf([mapStep, brewerStep('reproduce', 'microbiologist-reproduce')]),
      paths: ['web/src/button.ts'],
      git: repository({ rules: only('everywhere', 'web-code', 'api-code') }),
    });
    assert.deepEqual(await rulesOf(plan), chosen('everywhere', 'web-code'));
  });

  /** A brewer of its own name that commits, asks for the map and the rules, and writes `schema`. */
  const asking = (name: string, schema: string) =>
    writerFile(name, {
      houseYeast: true,
      inputs: [{ name: 'map', from: 'step:map' }],
      output: { doc: 'out.md', schema },
    });

  it("a first attempt of a brewer of any name whose out doc is a gauge gets the map's rules", async () => {
    const plan = planOf('gauge', {
      events: firstGauge,
      brewers: brewersOf([mapStep, brewerStep('gauge', 'prober')], [asking('prober', 'gauge')]),
      git: repository({ rules: only('everywhere', 'api-code') }),
    });
    assert.deepEqual(await rulesOf(plan), chosen('everywhere', 'api-code'));
  });

  it("a first attempt of a brewer of any name whose out doc is a nip gets the map's rules", async () => {
    const plan = planOf('nip', {
      events: [...mapped, ...ran('nip')],
      brewers: brewersOf([mapStep, brewerStep('nip', 'prober')], [asking('prober', 'nip')]),
      git: repository({ rules: only('everywhere', 'api-code') }),
    });
    assert.deepEqual(await rulesOf(plan), chosen('everywhere', 'api-code'));
  });

  it('a first attempt of a brewer named gauger that writes no tests gets only the rules of every file', async () => {
    const plan = planOf('gauge', {
      events: firstGauge,
      brewers: brewersOf([mapStep, brewerStep('gauge', 'gauger')], [asking('gauger', 'outDoc')]),
      map: testMap,
      git: repository({ rules: only('everywhere', 'api-code', 'api-tests') }),
    });
    assert.deepEqual(await rulesOf(plan), chosen('everywhere'));
  });

  it('a later attempt gets the rules of the changed files, not of the map', async () => {
    const plan = planOf(
      'gauge',
      {
        events: [
          ...mapped,
          ...ran('gauge', { end: 'done' }),
          ...ran('gauge', { attempt: 2, commit: head }),
        ],
        map: testMap,
        git: repository({
          rules: only('everywhere', 'web-code', 'api-code', 'api-tests', 'web-tests'),
          changed: 'M\tweb/src/button.ts\n',
        }),
      },
      2,
    );
    assert.deepEqual(await rulesOf(plan), chosen('everywhere', 'web-code'));
  });

  it('a first attempt of a test-writing step set to everywhere gets only the rules of every file', async () => {
    const plan = planOf('gauge', {
      events: firstGauge,
      brewers: brewersOf([mapStep, { ...brewerStep('gauge', 'gauger'), houseYeast: 'everywhere' }]),
      map: testMap,
      git: repository({ rules: only('everywhere', 'api-code', 'api-tests') }),
    });
    assert.deepEqual(await rulesOf(plan), chosen('everywhere'));
  });

  it('a plan taster still gets only the rules that name no file', async () => {
    const plan = planOf('sizing', {
      events: [
        ...mapped,
        ...ran('plan', { end: 'done', output: planTouching(['api/src/limit.ts']) }),
        ...ran('sizing'),
      ],
      brewers: brewersOf(
        [
          mapStep,
          brewerStep('plan', 'brewmaster'),
          brewerStep('sizing', 'taster', {
            lens: 'plan/sizing',
            onFindings: { goto: 'plan', maxRounds: 1 },
          }),
        ],
        [
          {
            path: 'brewers/taster.md',
            text: brewerText('taster', {
              houseYeast: true,
              inputs: [{ name: 'map', from: 'step:map' }],
              output: { doc: 'taste.md', schema: 'tasting' },
            }),
          },
        ],
      ),
      map: testMap,
      git: repository({ rules: only('everywhere', 'api-code', 'api-tests') }),
    });
    assert.deepEqual(await rulesOf(plan), chosen('everywhere'));
  });
});

describe("the modules of the map's paths, where the file system folds case (#830)", () => {
  it('a first gauge attempt on macOS finds the module of a path written in another case', async () => {
    const plans = createAttemptPlans({
      state: () => fold(firstGauge),
      brewers: gauging(),
      models: claudeModels({ standard: 'claude-sonnet-5-5', strong: 'opus' }),
      repoTools: () => [],
      clone: (repo) => join('/clones', repo),
      sandbox: false,
      workRoot,
      env: { base: {}, forced: {} },
      platform: 'darwin',
      orderText: async () => 'Wait for a bottle to be merged.',
      orderComments: async () => [],
      git: repository({ rules: only('api-tests', 'web-tests') }),
      houseYeast: { files: [], keptIn: () => 'repo' },
      testMapAt: async () => testMap,
      files: {
        read: () => ({ kind: 'text', text: mapDoc('Web/Src/button.ts') }),
        makeFolder: () => {},
      },
    });
    const ref = { batchId: '12-1', stepId: 'gauge', attempt: 1 };
    const plan = plans.plan({ ref, limits: plans.limits(ref) });
    assert.deepEqual(await rulesOf(plan), chosen('web-tests'));
  });
});

describe("a prove attempt of a first test-writing attempt chooses the original's rules (#830)", () => {
  const proposal = 'poll-needs-a-deadline';
  const loaded = loadRecipes({
    recipes: [
      {
        path: 'recipes/amber.jsonc',
        text: recipeText(
          'amber',
          [
            brewerStep('map', 'mapper'),
            brewerStep('gauge', 'prober'),
            { action: 'openPullRequest' },
          ],
          { testFirst: false },
        ),
      },
      {
        path: 'recipes/learn.jsonc',
        text: recipeText('learn', [
          brewerStep('crop', 'cropper', { chooses: 'proposals' }),
          { id: 'prove', prove: 'crop' },
        ]),
      },
    ],
    brewers: [
      {
        path: 'brewers/mapper.md',
        text: brewerText('mapper', { output: { doc: 'map.md', schema: 'outDoc' } }),
      },
      writerFile('prober', {
        houseYeast: true,
        inputs: [{ name: 'map', from: 'step:map' }],
        output: { doc: 'gauge.md', schema: 'gauge' },
      }),
      {
        path: 'brewers/cropper.md',
        text: brewerText('cropper', { output: { doc: 'crop.md', schema: 'learningList' } }),
      },
    ],
  });
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));

  const lesson: Lesson = {
    id: proposal,
    text: 'A poll needs a deadline',
    kind: 'rule',
    sources: [{ batch: '12-1', step: 'gauge', attempt: 1 }],
    repo: 'acme/api',
    scope: { globs: ['api/**'] },
    ruleKind: 'semantic',
    recipe: 'amber',
    ...WHY,
  };
  const proveRef = { batchId: 'b1', stepId: 'prove', attempt: 1 };
  const path = treeOf('prove', 1);
  const proving: Event[] = [
    eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 }, routeBy: deadlineAt }),
    recipeChosenBy.label({ batchId: 'b1', recipe: 'learn', reason: 'label' }),
    eventBuilders['step.scheduled']({ batchId: 'b1', stepId: 'crop', attempt: 1, deadlineAt }),
    eventBuilders['step.started']({ batchId: 'b1', stepId: 'crop', attempt: 1, at }),
    eventBuilders['step.finished']({
      batchId: 'b1',
      stepId: 'crop',
      attempt: 1,
      at,
      outcome: {
        kind: 'needs_input',
        questions: [
          {
            q: 'Which of these should become rules?',
            options: [proposal, 'none'],
            recommended: 'none',
            whyBlocking: 'A person accepts a rule',
            lessons: [lesson],
            rules: [{ id: proposal, recipe: 'amber' }],
          },
        ],
      },
    }),
    eventBuilders['step.scheduled']({ ...proveRef, deadlineAt }),
    proofChosenEvent({
      ...proveRef,
      proposal,
      source: { batch: '12-1', step: 'gauge', attempt: 1 },
    }),
    eventBuilders['step.started']({
      ...proveRef,
      at,
      session: { id: sessionId, agent: 'claude_sub', worktree: path },
      worktree: { repo: 'acme/api', path, branch: 'foedrum/b1/prove/1', commit: head },
    }),
  ];

  it('gives a prove attempt the rules of the map the original read, not of a later one', async () => {
    // Apart in time: a rebuild leaves out what started after the original.
    const hour = (h: number) => `2026-10-15T${h}:00:00.000Z`;
    const events = [
      ...ordered,
      ...ran('map', { end: 'done', when: hour(10) }),
      ...ran('gauge', { end: 'done', when: hour(11) }),
      ...ran('map', { attempt: 2, end: 'done', when: hour(13) }),
      ...proving,
    ];
    const plans = createAttemptPlans({
      state: () => fold(events),
      brewers: loaded.brewers,
      models: claudeModels({ standard: 'claude-sonnet-5-5' }),
      repoTools: () => [],
      clone: (repo) => join('/clones', repo),
      sandbox: false,
      workRoot,
      env: { base: {}, forced: {} },
      platform: 'linux',
      orderText: async () => 'Add a --json flag.',
      orderComments: async () => [],
      git: repository({ rules: only('api-code', 'api-tests', 'web-code', 'web-tests') }),
      houseYeast: { files: [], keptIn: () => 'repo' },
      testMapAt: async (_repo, commit) => (commit === base ? testMap : { kind: 'none' }),
      files: {
        read: (file) => ({
          kind: 'text',
          text: mapDoc(/map-2/.test(file) ? 'web/src/button.ts' : 'api/src/limit.ts'),
        }),
        makeFolder: () => {},
      },
    });
    const planned = await plans.plan({ ref: proveRef, limits: plans.limits(proveRef) });
    // The original read the first map, which names the api alone.
    assert.match(planned.prompt, /api\/src\/limit\.ts:1-9/);
    assert.doesNotMatch(planned.prompt, /web\/src\/button\.ts/);
    assert.deepEqual(planned.houseYeast?.selected.toSorted(), ['api-code', 'api-tests', proposal]);
  });

  it('gives a prove attempt the rules at the start its batch had when the original began (#2211)', async () => {
    // With no map step, the batch starts where its first test-writing attempt did, until one
    // succeeds: here `base`, and then the third attempt's commit.
    const second = 'c'.repeat(40);
    const third = 'd'.repeat(40);
    const ruleAt: Record<string, string> = {
      [base]: 'at-the-start',
      [second]: 'at-the-original',
      [third]: 'at-the-success',
    };
    const ids = Object.values(ruleAt);
    const blobOf = (id: string) => String(ids.indexOf(id) + 1).padStart(40, '0');
    const git: Git = async (_cwd, args, options) => {
      const ok = (stdout: string) => ({ code: 0, stdout, stderr: '' });
      if (args.includes('ls-tree') && args.includes('.foedrum/house-yeast/')) {
        const id = ruleAt[args.find((arg) => arg in ruleAt) ?? ''];
        return ok(
          id === undefined ? '' : `100644 blob ${blobOf(id)}\t.foedrum/house-yeast/${id}.md\0`,
        );
      }
      if (args.includes('cat-file')) {
        const asked = (options?.stdin ?? '').split('\n').filter((line) => line !== '');
        return ok(
          asked
            .map((blob) => {
              const id = ids.find((each) => blobOf(each) === blob) ?? '';
              const text = scopedRuleText(id, {}, 'Name things plainly.');
              return `${blob} blob ${Buffer.byteLength(text)}\n${text}\n`;
            })
            .join(''),
        );
      }
      return ok('');
    };
    const mapless = loadRecipes({
      recipes: [
        {
          path: 'recipes/amber.jsonc',
          text: recipeText(
            'amber',
            [brewerStep('gauge', 'prober'), { action: 'openPullRequest' }],
            { testFirst: false },
          ),
        },
        {
          path: 'recipes/learn.jsonc',
          text: recipeText('learn', [
            brewerStep('crop', 'cropper', { chooses: 'proposals' }),
            { id: 'prove', prove: 'crop' },
          ]),
        },
      ],
      brewers: [
        writerFile('prober', {
          houseYeast: true,
          inputs: [{ name: 'order', from: 'order' }],
          output: { doc: 'gauge.md', schema: 'gauge' },
        }),
        {
          path: 'brewers/cropper.md',
          text: brewerText('cropper', { output: { doc: 'crop.md', schema: 'learningList' } }),
        },
      ],
    });
    assert.ok(mapless.valid, mapless.valid ? '' : mapless.problems.join('\n'));
    const hour = (h: number) => `2026-10-15T${h}:00:00.000Z`;
    const events = [
      ...ordered,
      ...ran('gauge', { end: 'failed', when: hour(10) }),
      ...ran('gauge', { attempt: 2, commit: second, end: 'failed', when: hour(11) }),
      ...ran('gauge', { attempt: 3, commit: third, end: 'done', when: hour(13) }),
      ...proving.map((event) =>
        event.type === 'proof.chosen'
          ? proofChosenEvent({
              ...proveRef,
              proposal,
              source: { batch: '12-1', step: 'gauge', attempt: 2 },
            })
          : event,
      ),
    ];
    const plans = createAttemptPlans({
      state: () => fold(events),
      brewers: mapless.brewers,
      models: claudeModels({ standard: 'claude-sonnet-5-5' }),
      repoTools: () => [],
      clone: (repo) => join('/clones', repo),
      sandbox: false,
      workRoot,
      env: { base: {}, forced: {} },
      platform: 'linux',
      orderText: async () => 'Add a --json flag.',
      orderComments: async () => [],
      git,
      houseYeast: { files: [], keptIn: () => 'repo' },
      files: { read: () => ({ kind: 'text', text: 'out' }), makeFolder: () => {} },
    });
    const planned = await plans.plan({ ref: proveRef, limits: plans.limits(proveRef) });
    assert.deepEqual(planned.houseYeast?.selected, ['at-the-start', proposal]);
  });
});

describe('which modules and which out docs a first attempt counts (#830)', () => {
  it('a first gauge attempt whose map touches two modules gets the test rules of both', async () => {
    const plan = planOf('gauge', {
      events: firstGauge,
      map: testMap,
      paths: ['web/src/button.ts', 'api/src/limit.ts'],
      git: repository({ rules: only('api-tests', 'web-tests') }),
    });
    assert.deepEqual(await rulesOf(plan), chosen('api-tests', 'web-tests'));
  });

  it('a first gauge attempt whose map touches two of three modules gets no test rule of the third', async () => {
    const plan = planOf('gauge', {
      events: firstGauge,
      map: {
        kind: 'map',
        map: TestMap.parse({
          derivedFrom: { globs: ['package.json'], paths: ['package.json'] },
          modules: [moduleOf('api'), moduleOf('web'), moduleOf('cli')],
        }),
      },
      paths: ['web/src/button.ts', 'api/src/limit.ts'],
      git: repository({
        rules: {
          ...only('api-tests', 'web-tests'),
          'cli-tests': scopedRuleText('cli-tests', { globs: ['cli/test/**'] }, 'Pin each flag.'),
        },
        tree: [...TREE, 'cli/test/flags.test.ts'],
      }),
    });
    assert.deepEqual(await rulesOf(plan), chosen('api-tests', 'web-tests'));
  });

  it('a first gauge attempt gets the test rules of a base whose file listing is 16 MiB', async () => {
    const limit = 16 * 1024 * 1024;
    const test = 'api/test/limit.test.ts';
    // Each path takes 4,096 bytes of the listing with its NUL; the last one and the test file
    // take 4,096 together.
    const padded = (i: number, length: number) => `docs/${i}/`.padEnd(length, 'x');
    const tree = [
      ...Array.from({ length: limit / 4096 - 1 }, (_, i) => padded(i, 4095)),
      padded(limit, 4096 - (test.length + 1) - 1),
      test,
    ];
    assert.equal(
      tree.reduce((bytes, path) => bytes + path.length + 1, 0),
      limit,
    );
    const plan = planOf('gauge', {
      events: firstGauge,
      map: testMap,
      git: repository({ rules: only('api-tests'), tree }),
    });
    assert.deepEqual(await rulesOf(plan), chosen('api-tests'));
  });

  it("a first gauge attempt with no map gets the test rules of only its plan entry's modules", async () => {
    const plan = planOf('gauge', {
      events: [...asSubOrder(ordered, ['web/src/button.ts']), ...ran('gauge')],
      brewers: brewersOf([brewerStep('gauge', 'gauger')]),
      map: testMap,
      git: repository({ rules: only('api-tests', 'web-tests') }),
    });
    assert.deepEqual(await rulesOf(plan), chosen('web-tests'));
  });
});
