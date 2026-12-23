// The branches of doctor's rule-file read that no run of the whole of doctor reaches: no readable
// foedrum.jsonc, a repository with no clone, one whose rules the Brewery keeps.

import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { diagnose } from '../../src/cli/doctor.ts';
import { readDoctorHouseYeast } from '../../src/cli/doctor-house-yeast.ts';
import { breweryConfig, repositoryConfig } from '../helpers/brewery-config.ts';
import { linux } from '../helpers/doctor-facts.ts';

const cwd = '/made-up/brewery';
const refused = { path: 'house-yeast/no-rule.md', text: 'no rule' };
// Resolved for its drive, without which local.jsonc is refused on Windows.
const local = JSON.stringify({ clones: { 'acme/lib': resolve('/made-up/clones/lib') } });

const configOf = (fields: Record<string, unknown> = {}): string =>
  JSON.stringify(
    breweryConfig({
      brewery: 'acme/brewery',
      users: ['ann'],
      repositories: { 'acme/lib': repositoryConfig(fields) },
    }),
  );

/** The read with no git to run: `files` by name in the Brewery's folder, `there` for every clone. */
const read = (files: { config?: string; local?: string }, there = false) =>
  readDoctorHouseYeast({
    git: async () => assert.fail('git was run'),
    home: '/made-up/home',
    cwd,
    readFile: (path) =>
      path === join(cwd, 'foedrum.jsonc')
        ? files.config
        : path === join(cwd, '.foedrum', 'local.jsonc')
          ? files.local
          : undefined,
    exists: () => there,
    files: [refused],
  });

const noClone = 'the house-yeast rules of acme/lib were not read: it has no clone here yet';
const paths = (found: Awaited<ReturnType<typeof read>>) => found.invalid.map(({ path }) => path);

describe("doctor's read of the house-yeast rule files", () => {
  for (const [what, config] of [
    ['no foedrum.jsonc', undefined],
    ['a foedrum.jsonc that does not read', '{'],
  ] as const) {
    it(`names the Brewery's refused files with ${what}, and reads no repository`, async () => {
      const found = await read(config === undefined ? {} : { config });
      assert.deepEqual(paths(found), [refused.path]);
      assert.deepEqual(found.unread, []);
    });
  }

  it('says the rules of a repository with no clone set were not read', async () => {
    const found = await read({ config: configOf() }, true);
    assert.deepEqual(found.unread, [noClone]);
  });

  it('says the rules of a repository whose clone is not there were not read', async () => {
    const found = await read({ config: configOf(), local });
    assert.deepEqual(found.unread, [noClone]);
  });

  it('reads no clone of a repository whose rules the Brewery keeps', async () => {
    const found = await read({ config: configOf({ houseYeast: 'brewery' }) });
    assert.deepEqual(found.unread, []);
    assert.deepEqual(paths(found), [refused.path]);
  });

  it('says the rules were not read, and why, when git did not print a listed blob', async () => {
    const blob = 'a'.repeat(40);
    const found = await readDoctorHouseYeast({
      git: async (_cwd, args) => ({
        code: 0,
        stdout: args.includes('ls-tree')
          ? `100644 blob ${blob}\t.foedrum/house-yeast/waits.md\0`
          : '',
        stderr: '',
      }),
      home: '/made-up/home',
      cwd,
      readFile: (path) => (path === join(cwd, 'foedrum.jsonc') ? configOf() : local),
      exists: () => true,
      files: [],
    });
    assert.deepEqual(found.unread, [
      `the house-yeast rules of acme/lib were not read: git cat-file did not print the blob ${blob} of .foedrum/house-yeast/waits.md`,
    ]);
  });

  it('lists an unread repository as a notice, also where no Brewery file was read', () => {
    const { notices } = diagnose({ ...linux(), houseYeast: { invalid: [], unread: [noClone] } });
    assert.deepEqual(notices, [noClone]);
  });
});
