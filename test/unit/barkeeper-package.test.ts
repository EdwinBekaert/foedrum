// What package.yml imports of the installed package: a module that runs as a program when it loads
// would end the import step. The step's own lines run over a made-up list of files; no YAML runs.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { runInNewContext } from 'node:vm';

const workflow = join(import.meta.dirname, '..', '..', '.github', 'workflows', 'package.yml');

describe('the import step of package.yml', () => {
  it("leaves out the two programs, the entry point and the Barkeeper's hook, and no other", () => {
    const script =
      /pathToFileURL \} from 'node:url';\n([\s\S]*?)\n +for \(const file of files\)/.exec(
        readFileSync(workflow, 'utf8').replaceAll('\r\n', '\n'),
      )?.[1];
    assert.ok(script, 'the step picks no files');
    const installed = (file: string) => join('node_modules', 'foedrum', 'dist', file);
    const hook = installed('brewers/barkeeper-hook.js');
    const emitted = [installed('cli/main.js'), installed('brewers/barkeeper-hook-main.js'), hook];
    const imported = runInNewContext(`${script}\n[...files]`, {
      join,
      globSync: () => emitted,
    }) as string[];
    assert.deepEqual([...imported], [hook]);
  });
});
