// `foedrum doctor` names the missing `systemRun` of a repository whose default system run, `npm start`,
// has nothing to start (#2252): read in its clone at its base with fake git, no process started.

import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { diagnose, formatDiagnosis } from '../../src/cli/doctor.ts';
import { readDoctorMap } from '../../src/cli/doctor-map.ts';
import { breweryConfig, repositoryConfig } from '../helpers/brewery-config.ts';
import { linux } from '../helpers/doctor-facts.ts';

const cwd = join('/brewery');
const clone = resolve('/clones', 'lib');
const library = JSON.stringify({ name: '@demo/greet', scripts: { test: 'node --test' } });

/**
 * Doctor's diagnosis of a Brewery with acme/lib, whose base holds `files` in git's order; a null
 * one is larger than git may print.
 */
const doctorOn = async (
  files: Record<string, string | null>,
  fields: Record<string, unknown> = {},
) => {
  const breweryFiles: Record<string, string> = {
    [join(cwd, 'foedrum.jsonc')]: JSON.stringify(
      breweryConfig({
        brewery: 'acme/brewery',
        repositories: { 'acme/lib': repositoryConfig(fields) },
      }),
    ),
    [join(cwd, '.foedrum', 'local.jsonc')]: JSON.stringify({ clones: { 'acme/lib': clone } }),
  };
  const systemMap = await readDoctorMap({
    git: async (_clone, args) => {
      const said = (stdout: string) => ({ code: 0, stdout, stderr: '' });
      if (args[0] === 'rev-parse') return said(`${'e'.repeat(40)}\n`);
      if (args[0] === 'ls-tree') {
        const listed = Object.keys(files).map((path) => `${path}\0`);
        return said(args.includes('--name-only') ? listed.join('') : '');
      }
      const text = files[(args.at(-1) ?? '').split(':')[1] ?? ''];
      return text === null
        ? { code: null, stdout: '', stderr: '', killed: 'too-much-output' }
        : said(text ?? '');
    },
    home: join('/home', 'ann'),
    cwd,
    readFile: (path) => breweryFiles[path],
    exists: () => true,
  });
  return diagnose({ ...linux(), systemMap });
};

describe('foedrum doctor: a repository with nothing to start and no systemRun (#2252)', () => {
  const goModules = Object.fromEntries(
    Array.from({ length: 64 }, (_, at) => [`src/${at}/go.mod`, 'module acme.test/greet\n']),
  );
  for (const [what, files] of [
    ['a library with no start script and no server.js', { 'package.json': library }],
    [
      'a library whose package.json starts with a BOM',
      { 'package.json': String.fromCodePoint(0xfeff) + library },
    ],
    [
      'a library whose only server.js is in a folder',
      { 'package.json': library, 'src/server.js': '' },
    ],
    ['a repository whose only package.json is in a folder', { 'web/package.json': library }],
    [
      'a repository whose only package.json is past the manifests doctor reads',
      { ...goModules, 'web/package.json': library },
    ],
  ] as const) {
    it(`names the missing systemRun of ${what}, as an optional problem`, async () => {
      const diagnosis = await doctorOn(files);
      const named = diagnosis.problems.filter(({ fix }) => fix.includes('"systemRun"'));
      assert.equal(named.length, 1, formatDiagnosis(diagnosis));
      assert.match(named[0]?.what ?? '', /acme\/lib/);
      assert.match(
        named[0]?.what ?? '',
        /npm start finds nothing to start at the root of origin\/main/,
      );
      assert.equal(named[0]?.required, false);
      assert.equal(diagnosis.ok, true);
    });
  }

  const many = Object.fromEntries(
    Array.from({ length: 64 }, (_, at) => [`apps/${at}/package.json`, library]),
  );
  for (const [what, files, fields] of [
    [
      'a repository with a start script',
      { 'package.json': JSON.stringify({ scripts: { start: 'node app.js' } }) },
      {},
    ],
    ['a repository with a server.js at its root', { 'package.json': library, 'server.js': '' }, {}],
    [
      'a repository that names its systemRun',
      { 'package.json': library },
      { systemRun: { command: 'npm run demo' } },
    ],
    ['a repository with no package.json', { 'Cargo.toml': '[package]\nname = "greet"\n' }, {}],
    [
      'a Go repository whose only package.json is in node_modules',
      { 'go.mod': 'module acme.test/greet\n', 'node_modules/greet/package.json': library },
      {},
    ],
    ['a repository whose package.json does not parse', { 'package.json': '{' }, {}],
    ['a repository whose package.json is too large to read', { 'package.json': null }, {}],
    [
      'a repository whose root package.json is past the manifests doctor reads',
      { ...many, 'package.json': library },
      {},
    ],
  ] as const) {
    it(`names no systemRun for ${what} (regression test)`, async () => {
      const diagnosis = await doctorOn(files, fields);
      const report = formatDiagnosis(diagnosis);
      assert.match(report, /- acme\/lib, base origin\/main at e{12}/);
      assert.doesNotMatch(report, /systemRun/);
    });
  }
});
