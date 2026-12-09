// node scripts/tasting-score.ts --folder <comparison folder> --key <key.md> --marks <marks.json>
// unblinds a scored comparison of tasting-compare --real: writes the scorer's marks, counted by
// setup through the folder's codes.md, to scored.md in the folder and prints it, and refuses marks
// that do not fit the key or codes.md. With --records, --seeded and --seeded-key (results.jsonl of
// the real and of the seeded comparison, and the seeded key.json) it adds how confidence is spread
// over planted hits, real others and noise. Its decisions are scripts/tasting-compare/score.ts, the
// skill that runs it: docs/design/evaluation.md.

import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { scoreRun } from './tasting-compare/score.ts';

const { values } = parseArgs({
  options: {
    folder: { type: 'string' },
    key: { type: 'string' },
    marks: { type: 'string' },
    records: { type: 'string' },
    seeded: { type: 'string' },
    'seeded-key': { type: 'string' },
  },
});
const scored = scoreRun(values, {
  read: (path) => readFileSync(path, 'utf8'),
  write: writeFileSync,
});
if (scored.kind === 'refused') {
  process.stderr.write(`${scored.message}\n`);
  process.exit(2);
}
process.stdout.write(scored.table);
