import type { OutDocRead } from '../../src/brewers/claude-runner.ts';
import { createCheckRunner } from '../../src/checks/check-runner.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import { fold } from '../../src/engine/fold.ts';
import type { StepChecks } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';
import { eventBuilders, recipeChosenBy } from './events.ts';

const redTree = '/work/acme.api/attempts/12-1/red/1';
const testTap = `${redTree}/test.tap`;
const ref = { batchId: '12-1', stepId: 'red', attempt: 1 };

/** The events that open batch 12-1 on the `nip` recipe. */
export const orderedBatch: Event[] = [
  eventBuilders['batch.ordered']({
    batchId: '12-1',
    order: { issue: 12 },
    routeBy: '2026-10-18T12:30:00.000Z',
  }),
  recipeChosenBy.label({ batchId: '12-1', reason: 'l' }),
];

/** A map of one module whose tests are everything under `test/` and whose report is TAP at `test.tap`. */
export const oneModuleMap: MapRead = {
  kind: 'map',
  map: {
    derivedFrom: { globs: ['**/package.json'], paths: ['package.json'] },
    modules: [
      {
        name: 'api',
        code: ['src/**'],
        tests: { paths: ['test/**'] },
        testReport: { format: 'tap', path: 'test.tap' },
        coverage: 'none',
      },
    ],
  },
};

/** A git answer that succeeded with `stdout`. */
export const gitAnswer = (stdout: string): GitResult => ({ code: 0, stdout, stderr: '' });

/**
 * The red proof of the red step's first attempt of batch 12-1 through the check runner, on `events`
 * and an injected `git`: the repository's test check runs `npm test` and reports `tap`, the check
 * runner's own exec exits 1, and `cellarman` names the steps that write the code.
 */
export const proveRedStep = (options: {
  events: Event[];
  git: Git;
  tap: string;
  cellarman: (recipe: string, stepId: string) => boolean;
}) => {
  const { events, git, tap, cellarman } = options;
  const checks: StepChecks = {
    find: (recipe, stepId) => (recipe === 'nip' && stepId === 'red' ? ['test'] : undefined),
    any: () => true,
    proves: (recipe, stepId) => (recipe === 'nip' && stepId === 'red' ? 'gauge' : undefined),
    redProof: (recipe) => (recipe === 'nip' ? { id: 'red', of: 'gauge' } : undefined),
  };
  const runner = createCheckRunner({
    state: () => fold(events),
    checks,
    repositoryChecks: () => ({
      build: null,
      typecheck: null,
      lint: null,
      format: null,
      test: 'npm test',
    }),
    testReport: () => ({ format: 'tap' }),
    exec: () => Promise.resolve({ exitCode: 1, stdout: '', stderr: '', output: '' }),
    git,
    clone: () => '/work/acme.api/clone.git',
    reports: {
      clear: () => {},
      read: (file): OutDocRead =>
        file === testTap ? { kind: 'text', text: tap } : { kind: 'missing' },
    },
    env: { base: {}, forced: {} },
    clock: () => new Date('2026-10-18T12:00:00.000Z'),
    platform: 'linux',
    testMap: {
      at: async () => oneModuleMap,
      reports: (pattern) => ({ paths: pattern === 'test.tap' ? [testTap] : [] }),
      realPath: (path) => path,
      isFolder: () => false,
      manifests: async () => ({ kind: 'fresh' }),
      touched: async () => ({ paths: [] }),
    },
    cellarman,
  });
  return runner.start({ ref, limits: { outDoc: { file: 'out.md', schema: undefined as never } } })
    .ended;
};
