// What scripts/precheck.ts loads before the gate needs a module (ADR 0252, #41): the hook runs
// before every Bash and PowerShell call, so a call that does not name git or gh may cost no more
// than node, this file and the pre-filter. Read from the import statements, since a unit test
// starts no process to trace the loads.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const source = readFileSync(
  join(import.meta.dirname, '..', '..', 'scripts', 'precheck.ts'),
  'utf8',
);

const NAMES = String.raw`(?:[\w$]+|\*\s+as\s+[\w$]+|\{[^}]*\})`;

// The modules a static import or re-export loads when the file does: `import type` and
// `export type` are erased.
const staticModules = (text: string): string[] =>
  [
    ...text.matchAll(
      new RegExp(
        String.raw`^import\s+(?!type\b)${NAMES}(?:\s*,\s*${NAMES})?\s+from\s+'([^']+)'`,
        'gm',
      ),
    ),
    ...text.matchAll(/^export\s+(?!type\b)(?:\*|\{[^}]*\})\s+from\s+'([^']+)'/gm),
    ...text.matchAll(/^import\s+'([^']+)'/gm),
  ].map((match) => match[1] ?? '');

describe('scripts/precheck.ts loads', () => {
  it('only the pre-filter when the file loads', () => {
    assert.deepEqual(staticModules(source), ['./precheck/prefilter.ts']);
  });

  it('nothing else at the top level of the file, where a dynamic import would run at once', () => {
    assert.deepEqual(source.match(/^(?:const\s.*=\s*)?(?:await\s+)?import\(.*$/gm) ?? [], []);
  });
});
