// The command line of scripts/tasting-compare.ts: its options, and which mode they run with
// its settings, or the refusal that stops it before anything brews.

import type { parseArgs } from 'node:util';
import { type SeededTaster, seededTasterOf } from './core.ts';
import {
  type BrewerSettings,
  type BrewerSetup,
  brewerSettingsOf,
  brewerSetups,
  type PlannerSetup,
  plannerSetups,
  REAL_SETUPS,
  type RealSetup,
  realFolders,
  selectRealSetups,
  subOrdersRunOf,
  type TasterSettings,
  type TasterSetup,
  tasterSetups,
} from './real.ts';

/** The options tasting-compare.ts reads, as `parseArgs` takes them. */
export const TASTING_OPTIONS = {
  runs: { type: 'string' },
  'dry-run': { type: 'boolean' },
  plan: { type: 'boolean' },
  real: { type: 'boolean' },
  escaped: { type: 'boolean' },
  setups: { type: 'string' },
  orders: { type: 'string' },
  comparison: { type: 'string' },
  brewer: { type: 'string' },
  model: { type: 'string' },
  effort: { type: 'string' },
  'sub-orders': { type: 'boolean' },
  'order-text': { type: 'string' },
  map: { type: 'boolean' },
  lenses: { type: 'string' },
  rules: { type: 'string' },
  cases: { type: 'string' },
  texts: { type: 'string' },
  folder: { type: 'string' },
  room: { type: 'string' },
} as const;

/** The values `parseArgs` reads of `TASTING_OPTIONS`. */
export type TastingValues = ReturnType<
  typeof parseArgs<{ options: typeof TASTING_OPTIONS }>
>['values'];

/**
 * The mode a command line runs, with its settings: the planning runs, a Taster setup built from
 * settings, a real brewer's, the real mode's fixed setups, the escaped-defect set, the seeded plan,
 * or the seeded change.
 * Each mode: docs/design/evaluation.md.
 */
export type TastingMode = { runs: number; dryRun: boolean } & (
  | { kind: 'planner'; setups: readonly PlannerSetup[]; folders: string[] }
  | {
      kind: 'taster';
      settings: TasterSettings;
      setups: readonly TasterSetup[];
      folders: string[];
    }
  | {
      kind: 'brewer';
      settings: BrewerSettings;
      setups: readonly BrewerSetup[];
      folders: string[];
    }
  | { kind: 'real'; setups: readonly RealSetup[]; folders: string[] }
  | {
      kind: 'escaped';
      /** The cases to run; every case when absent. */
      cases?: readonly string[];
      /** Runs the cases with the lens files of `texts`, keeping the records in `folder`. */
      text?: { texts: string; folder: string };
      /** The tasting room the cases are read from; the checkout's own when absent. */
      room?: string;
      /** The model and effort of every Taster; `pint`'s as they ship when absent. */
      taster?: SeededTaster;
    }
  | { kind: 'plan' }
  | { kind: 'seeded'; taster?: SeededTaster }
);

/**
 * The mode `values` run, or the refusal that stops the script with exit 2, checked in the order
 * the script has always checked them, so the first that applies is the one given.
 */
export const tastingModeOf = (
  values: TastingValues,
): TastingMode | { kind: 'refused'; message: string } => {
  try {
    return modeOf(values);
  } catch (error) {
    // Every check of the options throws its refusal's message.
    return { kind: 'refused', message: (error as Error).message };
  }
};

const modeOf = (values: TastingValues): TastingMode => {
  for (const other of ['real', 'plan'] as const) {
    if (values.escaped === true && values[other] === true) {
      throw new Error(`--escaped and --${other} are two comparisons: give one of them`);
    }
  }
  if (values.plan === true && values.real === true) {
    throw new Error('--plan and --real are two comparisons: give one of them');
  }
  if (values.setups !== undefined && values.real !== true) {
    throw new Error('--setups chooses among the setups of --real: give --real too');
  }
  for (const option of ['cases', 'texts', 'folder', 'room'] as const) {
    if (values[option] !== undefined && values.escaped !== true) {
      throw new Error(`--${option} chooses how --escaped runs: give --escaped too`);
    }
  }
  const { texts, folder } = values;
  if ((texts === undefined) !== (folder === undefined)) {
    throw new Error(
      '--texts and --folder go together: the folder of lens files and the folder of records',
    );
  }
  const cases = values.cases?.split(',');
  for (const [option, names] of [
    ['--cases', cases ?? []],
    ['--folder', folder === undefined ? [] : [folder]],
  ] as const) {
    const bad = names.find((name) => !/^[A-Za-z0-9._-]+$/.test(name) || /^\.+$/.test(name));
    if (bad !== undefined) {
      throw new Error(`${option} takes plain names of letters, digits, . _ and -, not "${bad}"`);
    }
  }
  const settings = brewerSettingsOf({ ...values, orderText: values['order-text'] });
  const taster = seededTasterOf(values);
  const subOrders = subOrdersRunOf({ ...values, subOrders: values['sub-orders'] });
  const { orders, setups } = values;
  if (orders !== undefined && setups === undefined && settings === undefined && !subOrders) {
    throw new Error(
      '--orders chooses the orders of the setups --setups, the runs --brewer or the plans --sub-orders names: give one of them too',
    );
  }
  const realSetups = setups === undefined ? REAL_SETUPS : selectRealSetups(setups, orders);
  if (values.comparison !== undefined && values.real !== true) {
    throw new Error('--comparison names a comparison of --real: give --real too');
  }
  const folders = realFolders(values.comparison);
  const runs = Number(values.runs ?? '3');
  if (!Number.isSafeInteger(runs) || runs < 1) {
    throw new Error(`--runs must be a whole number of at least 1, not ${values.runs}`);
  }
  const common = { runs, dryRun: values['dry-run'] === true };
  if (values.escaped === true) {
    if (taster !== undefined) {
      throw new Error(
        '--escaped tastes the escaped-defect set with the Tasters as they ship: not with --model or --effort',
      );
    }
    return {
      kind: 'escaped',
      ...(cases === undefined ? {} : { cases }),
      ...(texts === undefined || folder === undefined ? {} : { text: { texts, folder } }),
      ...(values.room === undefined ? {} : { room: values.room }),
      ...common,
    };
  }
  if (subOrders) {
    return { kind: 'planner', setups: plannerSetups(orders), folders, ...common };
  }
  if (settings?.brewer === 'taster') {
    const tasters = tasterSetups(settings, orders);
    return { kind: 'taster', settings, setups: tasters, folders, ...common };
  }
  if (settings !== undefined) {
    const brewers = brewerSetups(settings, orders);
    return { kind: 'brewer', settings, setups: brewers, folders, ...common };
  }
  if (values.real === true) return { kind: 'real', setups: realSetups, folders, ...common };
  if (values.plan === true) return { kind: 'plan', ...common };
  return { kind: 'seeded', ...(taster === undefined ? {} : { taster }), ...common };
};
