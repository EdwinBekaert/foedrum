// What `node --test` sent its reporters, recorded once from real runs (test/fixtures/node-test-events/),
// for the tests of npm test's reporters, which run no node (docs/design/testing/integration.md).

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const fixtures = join(import.meta.dirname, '..', 'fixtures', 'node-test-events');
const FOLDER = '/work/app/';

/**
 * The events of a recorded run, by its name in test/fixtures/node-test-events/, with the
 * recording's folder, `/work/app/` there, as `folder`.
 */
export const recordedEvents = <Event>(name: string, folder: string): Event[] =>
  readFileSync(join(fixtures, `${name}.jsonl`), 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) =>
      JSON.parse(line, (_key, value: unknown) =>
        typeof value === 'string' && value.startsWith(FOLDER)
          ? join(folder, value.slice(FOLDER.length))
          : value,
      ),
    );

/** What the TAP reporter wrote for a recorded run, by its name in test/fixtures/node-test-events/. */
export const recordedTap = (name: string): string =>
  readFileSync(join(fixtures, `${name}.tap`), 'utf8');
