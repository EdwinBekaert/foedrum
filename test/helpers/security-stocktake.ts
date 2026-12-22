// The fixtures of a stocktake recipe of another name than `stocktake`, `security-stocktake`, loaded
// over Foedrum's defaults, plain and with a Watchman that gates its two Stocktakers; and a stocktake
// batch driven through wireDriver on fakes: a fake runner, fake worktrees, a fake audits branch, a
// fake push and a fake code host. No process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { wireDriver } from '../../src/cli/driver-wiring.ts';
import type { AttemptStart, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold, type State } from '../../src/engine/fold.ts';
import type { ChangedFile } from '../../src/engine/learning-changes.ts';
import type { LearningWorktree } from '../../src/engine/learning-pull-requests.ts';
import { type BreweryFiles, loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ReportFinding } from '../../src/engine/stocktake.ts';
import { recipeText } from './brewery-files.ts';
import { auditsScan } from './fake-audits-scan.ts';
import { fakeBranchPush } from './fake-branch-push.ts';
import { fakeGitHubApi } from './fake-github-api.ts';
import { fakeWorktrees } from './fake-worktrees.ts';
import { brewerStep } from './recipe-steps.ts';
import { type ServeFixture, t0 } from './serve-fixture.ts';

export const SECURITY = 'security-stocktake';
export const BATCH = '12-1';

// Every commit is built at run time: a long hexadecimal literal reads as a key. The findings file
// names a commit by its first 12 characters.
export const SHORT_TIP = 'abcdef012345';
export const TIP = [SHORT_TIP, '6789'.repeat(7)].join('');
/** The commit the last general stocktake read. */
export const SHORT_GENERAL = '0123456789ab';
export const GENERAL = [SHORT_GENERAL, 'cdef'.repeat(7)].join('');
/** The commit the last security stocktake read. */
export const SHORT_SECURITY = 'ba9876543210';
export const SECURITY_COMMIT = [SHORT_SECURITY, 'fedc'.repeat(7)].join('');
export const AUDIT_COMMIT = '6'.repeat(40);
export const FINDINGS_FILE = 'acme.web/findings.json';

const AT_STEP = { model: 'standard', effort: 'larger' } as const;

/** A Stocktaker step of `lens`, whose id is the lens's name, gated by `when` when given. */
export const hunter = (lens: string, when?: string) =>
  brewerStep(lens, 'stocktaker', {
    ...AT_STEP,
    lens: `diff/${lens}`,
    ...(when === undefined ? {} : { when }),
  });

export const group = (...children: unknown[]) => ({ id: 'stocktaking', parallel: children });
export const sceptic = brewerStep('refute', 'stocktaker-refute', AT_STEP);
export const report = { id: 'report', action: 'writeReport' };
export const watch = brewerStep('watch', 'watchman', AT_STEP);

const walkThrough = {
  id: 'walk-through',
  brewer: 'stocktaker-walkthrough',
  model: 'strong',
  effort: 'moderate',
  interactive: true,
  prompt: 'Take the open findings in {findings} through with the person.',
};

/** Two Stocktakers, the sceptic and the report. */
export const PLAIN = [group(hunter('security'), hunter('necessity')), sceptic, report];
export const WALKED = [...PLAIN, walkThrough];
/** The Watchman first, then the security hunter behind `web` and the necessity one behind `paths`. */
export const GATED = [
  watch,
  group(hunter('security', 'watch.web'), hunter('necessity', 'watch.paths')),
  sceptic,
  report,
];

/** Foedrum's defaults with `steps` as the Brewery's recipe `security-stocktake`, and `brewers`. */
export const filesWith = (
  steps: readonly unknown[],
  brewers: BreweryFiles['brewers'] = [],
): BreweryFiles => {
  const files = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));
  const recipe = { path: `recipes/${SECURITY}.jsonc`, text: recipeText(SECURITY, steps) };
  return {
    ...files,
    recipes: [...files.recipes, recipe],
    brewers: [...files.brewers, ...brewers],
  };
};

/** The recipes of `filesWith`, which must load. */
export const loadedWith = (steps: readonly unknown[]) => {
  const loaded = loadRecipes(filesWith(steps));
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  return loaded;
};

/** What the Stocktaker of the step `lens` finds. */
export const madeBy = (lens: string) => ({
  file: `src/${lens}.ts`,
  line: 13,
  severity: 'major',
  what: `WHAT-${lens}`,
  example: 'a peer that never answers holds the batch for ever',
  confidence: 0.8,
});

/** A finding as the findings file holds it, of `recipe`, found by the step `security`. */
export const filedFinding = (
  recipe: string,
  what: string,
  more: Partial<ReportFinding> & { step?: string; needsValidation?: string } = {},
): ReportFinding & { recipe: string; step: string } => ({
  recipe,
  step: 'security',
  lens: 'diff/security',
  file: `src/${what}.ts`,
  line: 40,
  severity: 'major',
  what,
  example: 'a peer that never answers holds the batch for ever',
  confidence: 0.8,
  refuted: false,
  fixed: false,
  reason: 'nothing rules it out',
  ...more,
});

export interface Header {
  commit: string;
  lenses: string[];
}

/** A findings file of acme/web: a header per recipe, and the findings of all of them. */
export const findingsFile = (
  recipes: Record<string, Header>,
  findings: readonly object[],
): string => JSON.stringify({ repo: 'acme/web', recipes, findings });

export interface FiledFile {
  repo: string;
  recipes: Record<string, Header>;
  findings: (ReportFinding & { recipe: string })[];
}

/** The one findings file the stocktake wrote, as the JSON it is. */
export const filedIn = (written: readonly ChangedFile[]): FiledFile => {
  assert.deepEqual(
    written.map(({ path }) => path),
    [FINDINGS_FILE],
  );
  const filed = JSON.parse(written[0]?.text ?? 'null') as FiledFile;
  assert.equal(typeof filed.recipes, 'object', 'the findings file keeps no header per recipe');
  return filed;
};

/** A claim or an answer on an earlier finding, as a brewer's out doc says it. */
type Said = Record<string, string | number | boolean>;

/** The output of the step `stepId`, when the test says nothing else. */
const outputOf = (stepId: string, claims?: Said[], answers?: Said[]) => {
  const said = { status: 'done', summary: 'Done', assumptions: [] };
  if (stepId === 'watch') return { ...said, fields: { web: true, paths: true } };
  if (stepId === 'refute') {
    const findings = ['security', 'necessity'].map((lens) => ({
      ...madeBy(lens),
      refuted: false,
      reason: 'nothing rules it out',
    }));
    return { ...said, findings, ...(answers === undefined ? {} : { earlier: answers }) };
  }
  const earlier = stepId === 'security' && claims !== undefined ? { earlier: claims } : {};
  return { ...said, findings: [madeBy(stepId)], ...earlier };
};

export interface Taking {
  /** The recipe the Brewery issue's label names. */
  recipe: string;
  loaded: ReturnType<typeof loadedWith>;
  /** The body of the Brewery issue. */
  body?: string;
  /** The text of the findings file on the audits branch, as it is each time it is read. */
  remote?: () => string | undefined;
  /** What the security Stocktaker and the sceptic say of the earlier findings. */
  claims?: Said[];
  answers?: Said[];
  /** How an attempt ends; `undefined` for the usual ending. */
  answer?: (start: AttemptStart) => Ending | undefined;
}

/**
 * The state as it stood when the first attempt of `stepId` started, which is when its prompt is
 * planned.
 */
export const atStartOf = (store: EventStore, stepId: string): State => {
  const events = store.eventsAfter(0).map(({ event }) => event);
  const at = events.findIndex((event) => event.type === 'step.started' && event.stepId === stepId);
  assert.notEqual(at, -1, `the step ${stepId} never started`);
  return fold(events.slice(0, at + 1));
};

/** A stocktake batch of the Brewery issue 12, driven as far as it goes. */
export const takeStock = async (f: ServeFixture, taking: Taking) => {
  const { recipe, loaded, body = 'acme/web\n' } = taking;
  const setup = { ...f.setup, recipes: loaded.recipes, brewers: loaded.brewers };
  const store = openSqliteEventStore(':memory:');
  const log = createCommandLog({ store, recipes: loaded.recipes });
  log.issue({ kind: 'order', batchId: BATCH, order: { issue: 12 } }, t0);
  const route = { kind: 'route', batchId: BATCH, recipe, reason: 'label' } as const;
  const routed = log.issue({ ...route, source: 'label' }, t0);
  assert.equal(routed.kind, 'accepted', JSON.stringify(routed));
  const api = fakeGitHubApi({
    login: 'ann',
    issues: {
      'acme/brewery': [
        {
          number: 12,
          labels: [`recipe:${recipe}`],
          author: 'ann',
          title: 'Take stock of web',
          body,
        },
      ],
    },
  });
  const commits = new Map([
    [SHORT_GENERAL, GENERAL],
    [SHORT_SECURITY, SECURITY_COMMIT],
  ]);
  const manager = fakeWorktrees({
    root: join(f.dir.path, 'attempts'),
    baseTip: () => TIP,
    resolveCommit: (name) => commits.get(name),
  });
  const started: string[] = [];
  const runner: BrewerRunner = {
    start: (start) => {
      started.push(start.ref.stepId);
      const ending: Ending = taking.answer?.(start) ?? {
        kind: 'succeeded',
        output: outputOf(start.ref.stepId, taking.claims, taking.answers),
      };
      return { ended: Promise.resolve({ ending }), stop: () => {} };
    },
    progress: () => undefined,
  };
  const written: ChangedFile[] = [];
  const messages: string[] = [];
  const pushed: string[] = [];
  const worktree: LearningWorktree = {
    open: async (branch) => `/audits/${branch}`,
    write: async (_path, files) => {
      written.push(...files);
    },
    read: async (_path, file) => (file === FINDINGS_FILE ? taking.remote?.() : undefined),
    commit: async (_path, message) => {
      messages.push(message);
      return AUDIT_COMMIT;
    },
  };
  const push = fakeBranchPush({
    secretScan: async (_from, to) =>
      auditsScan(
        to,
        messages.join('\n'),
        Object.fromEntries(written.map(({ path, text }) => [path, text])),
      ),
    push: async (commit, branch) => {
      pushed.push(`${commit} ${branch}`);
    },
  });
  const shell = f.shell({
    fetch: api.fetch,
    openStore: () => store,
    worktrees: async () => manager,
    runner: () => runner,
    push: () => push,
    learning: {
      brewery: () => ({ worktree, push, base: 'main' }),
      repository: () => ({ worktree, push }),
    },
  });
  const { driver } = await wireDriver(
    setup,
    shell,
    { lock: f.lock },
    { takes: () => true, say: () => {}, report: () => {} },
  );
  const drive = async () => {
    for (let tick = 0; tick < 24; tick++) {
      await driver.tick();
      await driver.applyEffects();
    }
  };
  await drive();
  return { driver, drive, log, api, manager, started, written, pushed, store };
};
