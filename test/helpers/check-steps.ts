// What a step of npm run check runs, read from node's arguments for it (#1715).

export const UNIT_GLOB = 'test/unit/**/*.test.ts';
export const HEAVY_GLOB = 'test/{property,chaos}/**/*.test.ts';

type Args = { args: string[] };

export const isTestRun = ({ args }: Args): boolean => args.includes('--test');

/** A shard: one node process that runs its files without a process per file. */
export const isShard = ({ args }: Args): boolean =>
  args.includes('--experimental-test-isolation=none');

export const isMerge = ({ args }: Args): boolean => args[0] === 'scripts/merge-coverage.ts';

const valuesOf = (args: readonly string[], option: string): string[] =>
  args.filter((arg) => arg.startsWith(option)).map((arg) => arg.slice(option.length));

/** Where the run writes its LCOV: node pairs reporters and destinations in order. */
export const lcovReportOf = (args: readonly string[]): string | undefined => {
  const at = valuesOf(args, '--test-reporter=').indexOf('lcov');
  return at === -1 ? undefined : valuesOf(args, '--test-reporter-destination=')[at];
};

/** The files (or globs) named on the command line. */
export const listedFiles = ({ args }: Args): string[] =>
  args.filter((arg) => !arg.startsWith('--') && arg.endsWith('.test.ts'));

/** The listed files the run runs: with --test-shard, node's share of them, taken in sorted order. */
export const filesOf = (step: Args): string[] => {
  const [shard] = valuesOf(step.args, '--test-shard=');
  if (shard === undefined) return listedFiles(step);
  const [index = 0, total = 1] = shard.split('/').map(Number);
  return listedFiles(step)
    .sort()
    .filter((_, at) => at % total === index - 1);
};

/** Each test run as its kind, what it lists and its shard, sorted. */
export const runsOf = (steps: readonly Args[]): string[] =>
  steps
    .filter(isTestRun)
    .map((step) =>
      [
        isShard(step) ? 'shard' : 'per file',
        ...listedFiles(step),
        ...valuesOf(step.args, '--test-shard='),
      ].join(' '),
    )
    .sort();

/** `runsOf` a run of every test file in `shards` shards. */
export const everyFileIn = (shards: number): string[] =>
  [
    `per file ${HEAVY_GLOB}`,
    ...Array.from({ length: shards }, (_, at) => `shard ${UNIT_GLOB} ${at + 1}/${shards}`),
  ].sort();
