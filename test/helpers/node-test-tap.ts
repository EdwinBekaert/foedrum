// What `node --test` wrote as TAP, recorded once from real runs (test/fixtures/node-test-tap/), for
// the tests whose check steps run a target's tests without a process (ADR 0021, ADR 0550).

import { readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * A recorded report, by its name in test/fixtures/node-test-tap/. The recording's folder reads
 * `/work/app/` there.
 */
export const recordedTap = (name: string): string =>
  readFileSync(join(import.meta.dirname, '..', 'fixtures', 'node-test-tap', `${name}.tap`), 'utf8');

/** A recorded report as the run in `folder` writes it: node names its files by URL and by path. */
export const tapRanIn = (tap: string, folder: string): string =>
  tap
    .replaceAll('file:///work/app/', `${pathToFileURL(folder).href}/`)
    // A location is a quoted YAML string, whose backslashes node doubles.
    .replaceAll("'/work/app/", `'${join(folder, sep).replaceAll('\\', '\\\\')}`);
