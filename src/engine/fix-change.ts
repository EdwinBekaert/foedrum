// What of its change keeps a small fix from being pushed: text a model reads, which is measured
// before it merges, more changed lines than the limit, or, of the gauger's, a file that is no test
// (docs/design/humans/commands.md).

import { testGlobs } from '../checks/test-map.ts';
import { isText } from '../checks/text-measure.ts';
import { flatLine } from '../formats/input-text.ts';
import { readJsonc } from '../schemas/read.ts';
import { TestMapModule } from '../schemas/test-map.ts';
import { z } from '../schemas/zod.ts';
import { matchesWithDots } from './path-globs.ts';
import type { ChangedFile } from './read-first.ts';

// Only where the tests are is read of a map here, not what the checks would also need of it.
const TestPlaces = z.looseObject({ modules: z.array(TestMapModule).min(1) });

/** The changed lines a fix may hold when foedrum.jsonc sets no `fixLines`. */
export const DEFAULT_FIX_LINES = 50;

// What a model reads and no measuring covers: a repository's own brewers, lenses and recipes, which
// its new orders run with, and the guide the Barkeeper's session starts with.
const OWN_TEXT = /^(?:\.foedrum\/(?:brewers|lenses|recipes)\/|defaults\/barkeeper\/guide\.md$)/;

/** Why the change of a fix is not pushed, or undefined when nothing in it keeps it. */
export const fixChangeRefusal = (
  changed: readonly ChangedFile[],
  limit: number,
): string | undefined => {
  const texts = changed.filter(({ path }) => isText(path) || OWN_TEXT.test(path));
  if (texts.length > 0) {
    return `it changes text a model reads (${named(texts)}), which is measured before it merges: use foedrum send-back`;
  }
  const uncounted = changed.filter((file) => file.lines === undefined);
  if (uncounted.length > 0) {
    return `it changes binary files (${named(uncounted)}), which no limit of lines can hold: use foedrum send-back`;
  }
  const lines = changed.reduce((sum, file) => sum + Number(file.lines), 0);
  return lines > limit
    ? `it changes ${lines} lines, above the ${limit} a fix may change (fixLines): use foedrum send-back`
    : undefined;
};

const named = (files: readonly ChangedFile[]): string =>
  flatLine(files.map(({ path }) => path).join(', '));

/** Why the gauger's change is not pushed, as `mapText`, the repository's test map, tells tests. */
export const testsOnlyRefusal = (
  changed: readonly ChangedFile[],
  mapText: string | undefined,
): string | undefined => {
  const read = mapText === undefined ? undefined : readJsonc(mapText, TestPlaces);
  if (read === undefined || !read.valid) {
    return 'no test map that can be read says which files are tests, so nothing shows the gauger changed tests only: use foedrum send-back';
  }
  const globs = read.value.modules.flatMap((module) => [
    ...testGlobs(module),
    ...(module.kinds ?? []).flatMap(({ paths }) => paths),
  ]);
  const others = changed.filter(({ path }) => !globs.some((glob) => matchesWithDots(path, glob)));
  return others.length === 0
    ? undefined
    : `the gauger changes tests only, and this changes ${named(others)}: have nipper fix the code or use foedrum send-back`;
};
