// node scripts/tasting-compare.ts [--plan | --real ... | --escaped [--cases <names> --texts <folder> --folder <name>]] [--runs <n>] [--dry-run]: brews the
// tasting room's seeded change, seeded plan, real heads or escaped-defect cases in a scratch Brewery per run, with the
// Tasters or brewers on the real claude, and writes each mode's table or blinded lists. By hand
// only: it needs claude's login. Each mode, its options and its output: docs/design/evaluation.md.
// The decisions are in scripts/tasting-compare/, the options in options.ts, the brewing in harness.ts.

import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { resolveExecutable } from '../src/platform/executables.ts';
import { runGit } from '../src/workspace/git.ts';
import type { Scripted } from '../test/helpers/nip-fixture.ts';
import { BREWERY, TARGET, USER } from './demo/core.ts';
import {
  AFTER_ROUND_ONE,
  IMPLEMENT,
  nextRun,
  nextRunOf,
  type RunRecord,
  readKey,
  readRecordsIn,
  runFailure,
  SETUPS,
  type SetupName,
  scriptedTastings,
  seededBreweryFiles,
  seededFolders,
  summarize,
  tableMarkdown,
  tasterLine,
} from './tasting-compare/core.ts';
import { appendHistory, historyLinesOf, lensFilesIn, readCase } from './tasting-compare/escaped.ts';
import {
  compare,
  type Mode,
  patchedTarget,
  type RunGit,
  transcriptOf,
} from './tasting-compare/harness.ts';
import { TASTING_OPTIONS, type TastingMode, tastingModeOf } from './tasting-compare/options.ts';
import {
  nextPlanRun,
  PLAN_SETUPS,
  PLAN_STEP,
  type PlanSetupName,
  planRecipes,
  planRecordOf,
  planTableMarkdown,
  readPlanKey,
  readSeededPlan,
  scriptedPlanTastings,
  summarizePlan,
} from './tasting-compare/plan.ts';
import {
  askingConfidence,
  type BrewerRecord,
  type BrewerSetup,
  blinded,
  brewerBlinded,
  brewerBreweryFiles,
  brewerRecordOf,
  brewerScript,
  brewerStop,
  brewerTable,
  changedFiles,
  codeDiffArgs,
  comparisonStop,
  keptFiles,
  nextBrewerRun,
  orderFileOf,
  orderOf,
  PLANNER_RECIPE,
  type PlannerRecord,
  type PlannerSetup,
  plannerBreweryFiles,
  plannerFailure,
  plannerRecordOf,
  plannerStop,
  plannerTable,
  READS_TASTER,
  REAL_BREWER_RECIPE,
  REAL_ORDERS,
  type RealSetup,
  realBreweryFiles,
  realCommentsOf,
  realRecipeOf,
  realRecipeText,
  realRecordOf,
  realTable,
  refuseMissingTexts,
  refuseSameTaster,
  scriptedPlan,
  scriptedRealTastings,
  scriptedTranscript,
  seededRecordOf,
  splitHead,
  TASTER_RECIPE,
  type TastedRecord,
  type TasterSetup,
  TODAY_COMMIT,
  tasterBreweryFiles,
} from './tasting-compare/real.ts';

const root = resolve(import.meta.dirname, '..');
const fixture = join(root, 'tasting-room', 'seeded');
const BASE = join(fixture, '0001-Start-pantry.patch');
const CHANGE = join(fixture, '0002-Remind-of-the-items-best-before-soon.patch');
const planFixture = join(fixture, 'plan');

const { values } = parseArgs({ options: TASTING_OPTIONS });
const chosen = tastingModeOf(values);
if (chosen.kind === 'refused') {
  process.stderr.write(`${chosen.message}\n`);
  process.exit(2);
}
/** The planning runs' folder, where a brewer's run from a kept sub-order reads it. */
const SUB_ORDERS = 'sub-orders';
const { runs, dryRun } = chosen;
/** The mode of one kind, with the settings `tastingModeOf` chose for it. */
type ModeOf<Kind extends TastingMode['kind']> = Extract<TastingMode, { kind: Kind }>;
const claude = dryRun ? 'the scripted Taster, never started' : resolveExecutable('claude');
if (claude === undefined) {
  process.stderr.write('claude is not on the PATH: the comparison tastes with the real claude\n');
  process.exit(1);
}

const diffMode = ({ taster }: ModeOf<'seeded'>): Mode<SetupName> => {
  const key = readKey(readFileSync(join(fixture, 'key.json'), 'utf8'));
  return {
    folders: seededFolders(taster),
    setups: Object.keys(SETUPS) as SetupName[],
    order: () => join(fixture, 'order.md'),
    recipeOf: (setup) => setup,
    breweryFiles: (setup) => seededBreweryFiles(setup, taster),
    target: (_setup, scratch, git) => patchedTarget(BASE, scratch, git),
    script: async (setup, scratch, git) => {
      // The change's files as the scripted Cellarman writes them: the change patch applied elsewhere.
      await git(scratch, ['clone', '-q', 'web.git', 'source']);
      const source = join(scratch, 'source');
      await git(source, ['am', '-q', CHANGE]);
      const changed = (await git(source, ['diff', '--name-only', 'HEAD~1', 'HEAD']))
        .split(/\r?\n/)
        .filter((path) => path !== '');
      const files = Object.fromEntries(
        changed.map((path) => [path, readFileSync(join(source, path), 'utf8')]),
      );
      const subject = (await git(source, ['log', '-1', '--format=%s'])).trim();
      const implement: Scripted = {
        files,
        message: subject,
        summary: 'The seeded change of #567, committed as it is.',
      };
      // A round of findings goes back to it, and its next turn ends the run.
      return {
        [IMPLEMENT]: [implement, AFTER_ROUND_ONE],
        ...(dryRun ? scriptedTastings(setup, key) : {}),
      };
    },
    scriptedStep: IMPLEMENT,
    next: nextRun,
    recordOf: async (events, setup, planned) =>
      seededRecordOf(events, setup, (id, worktree) =>
        dryRun ? scriptedTranscript(worktree, planned.get(id) ?? 'no plan') : transcriptOf(id),
      ),
    table: (records) => {
      const table = tableMarkdown(summarize(records, key), key);
      return taster === undefined ? table : `${tasterLine(taster, records)}\n\n${table}`;
    },
  };
};

const planMode = (): Mode<PlanSetupName> => {
  const key = readPlanKey(readFileSync(join(planFixture, 'key.json'), 'utf8'));
  const seeded = readSeededPlan(readFileSync(join(planFixture, 'plan.json'), 'utf8'));
  return {
    folders: ['plan'],
    setups: Object.keys(PLAN_SETUPS) as PlanSetupName[],
    order: () => join(planFixture, 'order.md'),
    recipeOf: (setup) => setup,
    breweryFiles: (setup) =>
      planRecipes(setup, readFileSync(join(planFixture, 'prose.jsonc'), 'utf8')),
    target: (_setup, scratch, git) => patchedTarget(BASE, scratch, git),
    script: async (setup) => ({
      [PLAN_STEP]: [seeded, AFTER_ROUND_ONE],
      ...(dryRun ? scriptedPlanTastings(setup, key) : {}),
    }),
    scriptedStep: PLAN_STEP,
    next: nextPlanRun,
    recordOf: async (events, setup) => planRecordOf(events, setup),
    table: (records) => planTableMarkdown(summarizePlan(records, key), key, { dryRun }),
  };
};

/** A commit's whole id in this checkout, where the heads and the old Taster are read. */
const commitIn = async (commit: string): Promise<string> => {
  const { code, stdout } = await runGit(root, ['rev-parse', '--verify', `${commit}^{commit}`]);
  if (code !== 0) {
    throw new Error(`the commit ${commit} is not in this checkout: run git fetch origin first`);
  }
  return stdout.trim();
};

/** Throws unless every order's base and head is in this checkout. */
const realCommits = async (): Promise<void> => {
  for (const { base, head } of REAL_ORDERS) {
    await commitIn(base);
    await commitIn(head);
  }
};

/** The real modes' folder of the orders' texts. */
const realFixture = join(root, 'tasting-room', 'real');

/** The target of a run: `commit` alone on main, fetched from this checkout. */
const targetAt = async (commit: string, scratch: string, git: RunGit): Promise<void> => {
  // Only the base: later history stays out of the scratch remote, whatever a brewer may run.
  await git(scratch, ['init', '-q', '--bare', '--initial-branch=main', 'web.git']);
  const base = await commitIn(commit);
  await git(join(scratch, 'web.git'), [
    'fetch',
    '-q',
    '--no-tags',
    '--depth',
    '1',
    root,
    `${base}:refs/heads/main`,
  ]);
  await git(scratch, ['clone', '-q', 'web.git', 'web']);
};

/** The target of a real mode's run: its order's base alone on main. */
const realTarget = (setup: RealSetup | BrewerSetup, scratch: string, git: RunGit): Promise<void> =>
  targetAt(orderOf(setup).base, scratch, git);

/** The folder of a mode whose `folders` are these, where its records and files stay. */
const modeFolder = (folders: readonly string[]): string =>
  join(root, '.foedrum', 'tmp', 'tasting-compare', ...folders, ...(dryRun ? ['dry-run'] : []));

/** The seed of a report folder's codes: one for the folder, so a code stays the same as more runs come in. */
const seedIn = (reportFolder: string): string => {
  const seedFile = join(reportFolder, 'seed.txt');
  if (!existsSync(seedFile)) writeFileSync(seedFile, randomBytes(16).toString('hex'));
  return readFileSync(seedFile, 'utf8');
};

/** A head as brewed, read from this checkout: its commit, the files it changed from `base`, its subject, and a reader of their texts. */
const headBetween = async ({ base, head }: { base: string; head: string }, git: RunGit) => {
  const changed = changedFiles(
    await git(root, ['diff', '--name-status', '-z', '--no-renames', base, head]),
  );
  const subject = (await git(root, ['log', '-1', '--format=%s', head])).trim();
  const textsOf = async (paths: readonly string[]): Promise<Record<string, string>> => {
    const texts: Record<string, string> = {};
    for (const path of paths) texts[path] = await git(root, ['show', `${head}:${path}`]);
    return texts;
  };
  return { head, changed, subject, textsOf };
};

/** What the scripted Cellarman plays: the head's files committed as they were brewed, then the Tasters' round ends the run. */
const scriptHead = async (place: { base: string; head: string }, git: RunGit) => {
  const { head, changed, subject, textsOf } = await headBetween(place, git);
  const implement: Scripted = {
    files: await textsOf(changed),
    message: subject,
    summary: `The head ${head}, committed as it was brewed.`,
  };
  return {
    [IMPLEMENT]: [implement, AFTER_ROUND_ONE],
    ...(dryRun ? scriptedRealTastings(changed[0] ?? '') : {}),
  };
};

/**
 * The real mode: the fixed setups --setups chooses, or with `settings` the Taster setup they build,
 * whose records go beside the fixed setups' and whose runs the same lists score.
 */
const realMode = async (
  mode: ModeOf<'real' | 'taster'>,
): Promise<Mode<RealSetup | TasterSetup, TastedRecord>> => {
  const { setups, folders: realFolderOf } = mode;
  const settings = mode.kind === 'taster' ? mode.settings : undefined;
  await realCommits();
  const today = await runGit(root, [
    'show',
    `${await commitIn(TODAY_COMMIT)}:defaults/brewers/taster.md`,
  ]);
  if (today.code !== 0) {
    throw new Error(`the Taster of ${TODAY_COMMIT} cannot be read: ${today.stderr.trim()}`);
  }
  const reads = readFileSync(join(realFixture, READS_TASTER), 'utf8');
  refuseSameTaster(today.stdout, reads);
  const tasters = { today: askingConfidence(today.stdout), reads };
  return {
    folders: realFolderOf,
    setups,
    order: (setup) => join(realFixture, `${orderOf(setup).order}.md`),
    recipeOf: (setup) =>
      settings === undefined ? realRecipeOf(setup as RealSetup) : TASTER_RECIPE,
    breweryFiles: (setup) =>
      settings === undefined
        ? realBreweryFiles(setup as RealSetup, tasters)
        : tasterBreweryFiles(settings, tasters),
    target: realTarget,
    script: (setup, _scratch, git) => scriptHead(orderOf(setup), git),
    scriptedStep: IMPLEMENT,
    next: (records, runCount) => nextRunOf(setups, records, runCount, runFailure),
    recordOf: async (events, _setup, planned) =>
      realRecordOf(
        events,
        (id, worktree) =>
          dryRun ? scriptedTranscript(worktree, planned.get(id) ?? 'no plan') : transcriptOf(id),
        settings,
      ),
    table: realTable,
    stop: comparisonStop,
    comments: (setup, author) =>
      settings === undefined
        ? realCommentsOf(setup as RealSetup, author, (file) =>
            readFileSync(join(realFixture, file), 'utf8'),
          )
        : [],
    files: (records, reportFolder) => {
      const { lists, bodies, codes } = blinded(records, seedIn(reportFolder));
      return {
        'codes.md': codes,
        ...Object.fromEntries(
          Object.entries(lists).map(([order, list]) => [join('lists', `${order}.md`), list]),
        ),
        ...Object.fromEntries(
          Object.entries(bodies).map(([order, body]) => [join('bodies', `${order}.md`), body]),
        ),
      };
    },
  };
};

/**
 * A real brewer's mode: Cellarman builds each head again from its test files, with --map after
 * the Maltster's map. Its records stay in a folder of their own beside the Tasters' setups'.
 */
const brewerMode = async ({
  settings,
  setups,
  folders: realFolderOf,
}: ModeOf<'brewer'>): Promise<Mode<BrewerSetup, BrewerRecord>> => {
  await realCommits();
  const names = { brewery: BREWERY, target: TARGET, user: USER };
  const folders = { fixture: realFixture, kept: modeFolder([...realFolderOf, SUB_ORDERS]) };
  try {
    refuseMissingTexts(setups, folders.kept, existsSync);
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    process.exit(2);
  }
  return {
    folders: [...realFolderOf, 'brewers'],
    setups,
    order: (setup) => orderFileOf(setup, folders),
    recipeOf: () => REAL_BREWER_RECIPE,
    breweryFiles: () => brewerBreweryFiles(settings, names),
    target: realTarget,
    script: async (setup, _scratch, git) => {
      const { head, changed, subject, textsOf } = await headBetween(orderOf(setup), git);
      const { tests, code } = splitHead(changed);
      return brewerScript(
        { head, subject, tests: await textsOf(tests), code: await textsOf(code) },
        dryRun,
        settings.map === true,
      );
    },
    scriptedStep: 'gauge',
    next: (records, runCount) => nextBrewerRun(records, runCount, setups),
    recordOf: async (events, setup, planned, { scratch, git }) => {
      const record = brewerRecordOf(events, settings, (id, worktree) =>
        dryRun ? scriptedTranscript(worktree, planned.get(id) ?? 'no plan') : transcriptOf(id),
      );
      const { commit } = record.brewer;
      if (commit === undefined) return record;
      // The code it wrote: the change from the base, past the Gauger's test files.
      const base = await commitIn(orderOf(setup).base);
      const diff = await git(join(scratch, 'web'), codeDiffArgs(base, commit));
      return { ...record, brewer: { ...record.brewer, diff } };
    },
    table: brewerTable,
    stop: brewerStop,
    files: (records, reportFolder) => {
      const { lists, codes } = brewerBlinded(records, seedIn(reportFolder));
      return {
        'codes.md': codes,
        ...Object.fromEntries(
          Object.entries(lists).map(([order, list]) => [join('lists', `${order}.md`), list]),
        ),
      };
    },
  };
};

/**
 * The planning runs: each order planned once by the Brewmaster as it ships, until its plan waits
 * for its review; a plan of one sub-order is kept as that sub-order's text, and a run with no out
 * doc is planned once more.
 */
const plannerMode = async ({
  setups,
  folders: realFolderOf,
}: ModeOf<'planner'>): Promise<Mode<PlannerSetup, PlannerRecord>> => {
  await realCommits();
  const order = (setup: PlannerSetup) => join(realFixture, `${orderOf(setup).order}.md`);
  return {
    folders: [...realFolderOf, SUB_ORDERS],
    setups,
    order,
    recipeOf: () => PLANNER_RECIPE,
    breweryFiles: plannerBreweryFiles,
    target: realTarget,
    script: async (setup) =>
      dryRun ? scriptedPlan(readFileSync(order(setup), 'utf8').split(/\r?\n/)[0] ?? '') : {},
    // No step is scripted on a real run.
    scriptedStep: '',
    next: (records) => nextRunOf(setups, records, 1, plannerFailure),
    recordOf: async (events, _setup, planned) =>
      plannerRecordOf(events, (id, worktree) =>
        dryRun ? scriptedTranscript(worktree, planned.get(id) ?? 'no plan') : transcriptOf(id),
      ),
    table: plannerTable,
    stop: plannerStop,
    files: keptFiles,
  };
};

/** Brews `mode` in its folder with the options' runs. */
const brew = <Setup extends string, Run extends RunRecord<Setup>>(
  mode: Mode<Setup, Run>,
): Promise<void> => compare(mode, { folder: modeFolder(mode.folders), runs, dryRun, claude });

/** The tasting room's escaped-defect set: one folder per case. */
const escapedFixture = join(root, 'tasting-room', 'escaped');
/** `pint`'s tasting as it ships, which the set tastes with; its setup of the real mode stands for it. */
const SHIPPED_SETUP: RealSetup = `${REAL_ORDERS[0].order}-nip`;

/** The output of a git command in this checkout; throws when it fails. */
const gitHere = async (args: string[]): Promise<string> => {
  const { code, stdout, stderr } = await runGit(root, args);
  if (code !== 0) throw new Error(`git ${args.join(' ')} failed: ${stderr.trim()}`);
  return stdout.trim();
};

/**
 * The escaped-defect set: each case's head as it was brewed before its fix, tasted as `pint` ships,
 * scored against the case's key; each new run adds a line to the history. Its records are kept per
 * commit of the lenses and the Taster's prompt, so a changed lens is tasted again.
 */
const escapedRun = async ({ cases: chosenCases, text }: ModeOf<'escaped'>): Promise<void> => {
  const all = readdirSync(escapedFixture, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const unknown = chosenCases?.find((name) => !all.includes(name));
  if (unknown !== undefined) throw new Error(`no case ${unknown} in tasting-room/escaped`);
  const names = chosenCases ?? all;
  const read = (name: string, file: string) =>
    readFileSync(join(escapedFixture, name, file), 'utf8');
  const cases = Object.fromEntries(names.map((name) => [name, readCase(read(name, 'case.json'))]));
  const keys = Object.fromEntries(names.map((name) => [name, readKey(read(name, 'key.json'))]));
  for (const { start, head } of Object.values(cases)) {
    await commitIn(start);
    await commitIn(head);
  }
  const tasters = ['defaults/lenses', 'defaults/brewers/taster.md'];
  // A text run tastes with the lens files of its folder, so the checkout's own lenses are not its text.
  if (text === undefined && (await gitHere(['status', '--porcelain', '--', ...tasters])) !== '') {
    throw new Error('commit the change to a lens or the Taster first: the history names a commit');
  }
  const commit =
    text === undefined ? await gitHere(['log', '-1', '--format=%H', '--', ...tasters]) : 'text';
  const input = {
    date: new Date().toISOString().slice(0, 10),
    commit,
    setup: 'nip',
    keys,
  };
  const caseOf = (name: string) => {
    const found = cases[name];
    if (found === undefined) throw new Error(`no case ${name} in tasting-room/escaped`);
    return found;
  };
  const mode: Mode<string> = {
    folders: text === undefined ? ['escaped', commit.slice(0, 12)] : ['escaped-text', text.folder],
    setups: names,
    order: (name) => join(escapedFixture, name, 'order.md'),
    recipeOf: () => realRecipeOf(SHIPPED_SETUP),
    breweryFiles: () => ({
      [`recipes/${realRecipeOf(SHIPPED_SETUP)}.jsonc`]: realRecipeText(SHIPPED_SETUP),
      ...(text === undefined ? {} : lensFilesIn(text.texts)),
    }),
    target: (name, scratch, git) => targetAt(caseOf(name).start, scratch, git),
    script: (name, _scratch, git) => scriptHead(caseOf(name), git),
    scriptedStep: IMPLEMENT,
    next: (records, runCount) => nextRunOf(names, records, runCount, runFailure),
    recordOf: async (events, _setup, planned) =>
      realRecordOf(events, (id, worktree) =>
        dryRun ? scriptedTranscript(worktree, planned.get(id) ?? 'no plan') : transcriptOf(id),
      ),
    table: (records) => `${historyLinesOf({ ...input, records }).join('\n')}\n`,
    stop: (record) => comparisonStop({ ...record, setup: SHIPPED_SETUP }),
  };
  const folder = modeFolder(mode.folders);
  const before = historyLinesOf({ ...input, records: readRecordsIn<string>(folder) });
  await brew(mode);
  // A text run measures a change that is not committed to the checkout: no line of the history.
  if (text !== undefined) return;
  const added = historyLinesOf({ ...input, records: readRecordsIn<string>(folder) }).filter(
    (line) => !before.includes(line),
  );
  appendHistory(root, dryRun, added);
};

switch (chosen.kind) {
  case 'planner':
    await brew(await plannerMode(chosen));
    break;
  case 'taster':
  case 'real':
    await brew(await realMode(chosen));
    break;
  case 'brewer':
    await brew(await brewerMode(chosen));
    break;
  case 'escaped':
    await escapedRun(chosen);
    break;
  case 'plan':
    await brew(planMode());
    break;
  case 'seeded':
    await brew(diffMode(chosen));
    break;
  default: {
    const unknown: never = chosen;
    throw new Error(`no mode ${JSON.stringify(unknown)}`);
  }
}
