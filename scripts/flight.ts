// node scripts/flight.ts --recipe <name> [--brewer <name> --model <level or id> --effort <effort>]
// [--runs <n>] [--dry-run]: a Flight. It brews every order of the tasting room with a recipe on the
// real claude, through the comparison's harness, then runs the order's hidden tests over the head a
// person gets. By hand only: it needs claude's login. What it records and where:
// docs/design/evaluation.md. Its decisions are scripts/flight/core.ts.

import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { checksRunUnsandboxed } from '../src/platform/check-sandbox.ts';
import { resolveExecutable } from '../src/platform/executables.ts';
import { execProcess } from '../src/platform/processes.ts';
import { BREWERY, TARGET, USER } from './demo/core.ts';
import {
  askedModels,
  dryRunScript,
  type FlightRecord,
  flightArgsOf,
  flightBreweryFiles,
  flightFolderOf,
  flightOptionsOf,
  flightRecordOf,
  flightStop,
  flightTable,
  layHiddenTests,
  nextFlightRun,
  outsidePaths,
  runHiddenTests,
} from './flight/core.ts';
import { ORDERS, startingTree, tastingRoomOrders, withLayer } from './flight-orders.ts';
import { compare, type Mode, transcriptOf, write } from './tasting-compare/harness.ts';
import { scriptedTranscript } from './tasting-compare/real.ts';

const root = resolve(import.meta.dirname, '..');

/** A default recipe's text by its name, undefined when there is none. */
const recipeText = (name: string): string | undefined => {
  if (!/^[a-z0-9-]+$/.test(name)) return undefined;
  const file = join(root, 'defaults', 'recipes', `${name}.jsonc`);
  return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
};

const args = flightArgsOf(process.argv.slice(2));
const chosen = args.kind === 'refused' ? args : flightOptionsOf(args.values, recipeText);
if (chosen.kind === 'refused') {
  process.stderr.write(`${chosen.message}\n`);
  process.exit(2);
}
const { kind: _, ...settings } = chosen;
const { runs, dryRun } = settings;
const text = recipeText(settings.recipe) ?? '';
const claude = dryRun ? 'the scripted brewers, never started' : resolveExecutable('claude');
if (claude === undefined) {
  process.stderr.write('claude is not on the PATH: a Flight brews with the real claude\n');
  process.exit(1);
}
const asked = askedModels(settings, text);
const orders = new Map(tastingRoomOrders().map((order) => [order.name, order]));
const orderOf = (name: string) => {
  const order = orders.get(name);
  if (order === undefined) throw new Error(`no order ${name} in the tasting room`);
  return order;
};

/** Whether `path` is a link or a junction; false when nothing is there. */
const isLink = (path: string): boolean => {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
};

const mode: Mode<string, FlightRecord> = {
  folders: ['flight'],
  setups: [...orders.keys()],
  order: (name) => join(ORDERS, name, 'order.md'),
  recipeOf: () => settings.recipe,
  breweryFiles: () =>
    flightBreweryFiles(settings, text, { brewery: BREWERY, target: TARGET, user: USER }),
  target: async (name, scratch, git) => {
    // Only the starting tree: a brewer sees the base and order.md, never the hidden tests.
    await git(scratch, ['init', '-q', '--bare', '--initial-branch=main', 'web.git']);
    await git(scratch, ['clone', '-q', 'web.git', 'web']);
    const web = join(scratch, 'web');
    for (const [path, body] of Object.entries(startingTree(orderOf(name)))) {
      write(join(web, ...path.split('/')), body);
    }
    await git(web, ['add', '--all']);
    await git(web, ['commit', '-q', '-m', `Start ${name}`]);
    await git(web, ['push', '-q', 'origin', 'main']);
  },
  script: async (name) => (dryRun ? dryRunScript(orderOf(name), text) : {}),
  // No step is scripted on a real Flight.
  scriptedStep: '',
  next: (records, runCount) => nextFlightRun(records, runCount, [...orders.keys()]),
  recordOf: async (events, name, planned, { scratch, git }) => {
    const record = flightRecordOf(events, settings, asked, (id, worktree) =>
      dryRun ? scriptedTranscript(worktree, planned.get(id) ?? 'no plan') : transcriptOf(id),
    );
    const { head } = record.flight;
    if (head === undefined) return record;
    const order = orderOf(name);
    // The head as a person gets it, from the scratch remote, or the Cellar's clone for a head that
    // reached no pull request; the hidden tests laid over it last.
    const hidden = join(scratch, 'hidden');
    await git(scratch, ['clone', '-q', 'web.git', 'hidden']);
    const { headTree } = record.flight;
    if (headTree !== undefined) await git(hidden, ['fetch', '-q', headTree, head]);
    await git(hidden, ['checkout', '-q', head]);
    const changed = (
      await git(hidden, ['diff', '--name-only', '--no-renames', 'origin/main', head])
    )
      .split(/\r?\n/)
      .filter((path) => path !== '');
    const tests = withLayer({}, order.hidden);
    layHiddenTests(hidden, tests, { isLink, write });
    const ran = await runHiddenTests(
      { exec: execProcess },
      hidden,
      Object.keys(tests),
      process.env,
    );
    return {
      ...record,
      flight: {
        ...record.flight,
        hidden: ran.hidden,
        hiddenOutput: ran.output,
        changed,
        outside: outsidePaths(changed, order.allowedPaths),
      },
    };
  },
  table: flightTable,
  stop: (record) => flightStop(record, asked),
};

if (checksRunUnsandboxed(process.platform)) {
  process.stdout.write(
    'flight: on native Windows the hidden tests run unsandboxed, as check steps do\n',
  );
}
if (dryRun) {
  process.stdout.write(
    `flight: a dry run skips ${settings.recipe}'s test-first steps, which a real Flight runs\n`,
  );
}
await compare(mode, {
  folder: join(
    root,
    '.foedrum',
    'tmp',
    'flight',
    flightFolderOf(settings),
    ...(dryRun ? ['dry-run'] : []),
  ),
  runs,
  dryRun,
  claude,
});
