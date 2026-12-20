// `node scripts/merge-coverage.ts`: the coverage of npm run check's test runs, merged
// (scripts/merge-coverage/core.ts), read and written in the checkout it runs in.

import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { mergeCoverage } from './merge-coverage/core.ts';

if (import.meta.main) {
  const root = process.cwd();
  process.exitCode = await mergeCoverage({
    argv: process.argv.slice(2),
    root,
    read: (path) => readFile(resolve(root, path), 'utf8'),
    save: (path, text) => writeFile(resolve(root, path), text),
    write: (text) => process.stdout.write(text),
  });
}
