// The package the Barkeeper needs. package.yml imports the installed package, and a module that
// runs as a program when it loads would end that step: its own lines run over a made-up list of
// files, and no YAML runs. The docs the session reads are checked against package.json's `files`.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { describe, it } from 'node:test';
import { runInNewContext } from 'node:vm';

const root = join(import.meta.dirname, '..', '..');
const workflow = join(root, '.github', 'workflows', 'package.yml');

/** The Markdown under `folder`, as paths from the root with forward slashes. */
const pagesUnder = (folder: string): string[] =>
  readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' })
    .map((name) => `${folder}/${name.replaceAll('\\', '/')}`)
    .filter((name) => name.endsWith('.md'));

/** Whether npm packs `file`: an entry of `files` names it or a folder of it, and none leaves it out. */
const packed = (file: string): boolean => {
  const { files } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    files: string[];
  };
  const names = (entry: string): boolean => {
    const bare = entry.replace(/^(\.\/|\/)/, '').replace(/\/$/, '');
    return posix.matchesGlob(file, bare) || posix.matchesGlob(file, `${bare}/**`);
  };
  const left = files.filter((entry) => entry.startsWith('!')).map((entry) => entry.slice(1));
  return files.some((entry) => !entry.startsWith('!') && names(entry)) && !left.some(names);
};

describe('the docs of the package', () => {
  it('are the design pages, the glossary and the architecture page, and no decision record', () => {
    const shipped = [...pagesUnder('docs/design'), 'docs/glossary.md', 'docs/architecture.md'];
    assert.deepEqual(
      shipped.filter((file) => !packed(file)),
      [],
    );
    const records = pagesUnder('docs/adr');
    assert.ok(records.length > 0, 'no decision record to leave out');
    assert.deepEqual(records.filter(packed), []);
  });
});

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
