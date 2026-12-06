// node scripts/flight-report.ts --baseline <Flight folder> --candidate <Flight folder>: compares
// two Flights order by order into report.md in the candidate's folder, and for a real Flight with a
// swapped brewer writes its tasted entry into defaults/models.jsonc and pull-request.md; it
// branches, commits and pushes nothing. The report and its rules: docs/design/evaluation.md. Its
// decisions are scripts/flight/report.ts.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { FlightRecord } from './flight/core.ts';
import { flightReportArgsOf, flightReportRun } from './flight/report.ts';
import { readRecordsIn } from './tasting-compare/core.ts';

const defaults = join(resolve(import.meta.dirname, '..'), 'defaults');

const args = flightReportArgsOf(process.argv.slice(2));
const ran =
  args.kind === 'refused'
    ? args
    : flightReportRun(args.values, (folder) => readRecordsIn<string, FlightRecord>(folder), {
        recipeText: (name) => {
          const file = join(defaults, 'recipes', `${name}.jsonc`);
          return /^[a-z0-9-]+$/.test(name) && existsSync(file)
            ? readFileSync(file, 'utf8')
            : undefined;
        },
        modelsText: readFileSync(join(defaults, 'models.jsonc'), 'utf8'),
        today: new Date(),
      });
if (ran.kind === 'refused') {
  process.stderr.write(`${ran.message}\n`);
  process.exit(2);
}
writeFileSync(ran.file, ran.report);
const { tasted } = ran;
if (tasted.kind === 'not written') {
  process.stdout.write(ran.report);
  process.stderr.write(`flight-report: ${tasted.why}\n`);
  process.exit(tasted.exitCode);
}
writeFileSync(join(defaults, 'models.jsonc'), tasted.models);
writeFileSync(join(dirname(ran.file), 'pull-request.md'), tasted.description);
process.stdout.write(`${tasted.title}\n\n${tasted.description}`);
