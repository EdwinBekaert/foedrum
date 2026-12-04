// MapDependencyVia and SystemMapEntry (ADR 0317): a regression test of what each accepts and
// refuses, parsed from synthetic entries. Every value is repository text, so the near misses are its
// length, its line and its extra keys.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MAX_MAP_ITEMS,
  MAX_MAP_NAME_LENGTH,
  MapDependencyVia,
  SystemMapEntry,
} from '../../src/schemas/system-map.ts';

const refuses = (
  schema: { safeParse: (value: unknown) => { success: boolean } },
  cases: [string, unknown][],
): void => {
  for (const [name, value] of cases) {
    it(`refuses ${name}`, () => {
      assert.equal(schema.safeParse(value).success, false);
    });
  }
};

const items = <T>(count: number, item: T): T[] => Array.from({ length: count }, () => item);

const lineSeparator = String.fromCodePoint(0x2028);
const paragraphSeparator = String.fromCodePoint(0x2029);

describe('MapDependencyVia', () => {
  const accepted: [string, unknown][] = [
    ['a package without a version', { kind: 'package' }],
    ['a package with a version', { kind: 'package', version: '^1.2.3' }],
    ['a git dependency with a url', { kind: 'git', url: 'https://example.com/a.git' }],
    ['a git dependency with a url and a ref', { kind: 'git', url: 'u', ref: 'main' }],
    ['a project with a path', { kind: 'project', path: '../lib/lib.csproj' }],
  ];
  for (const [name, value] of accepted) {
    it(`accepts ${name}`, () => {
      assert.deepEqual(MapDependencyVia.parse(value), value);
    });
  }

  it('accepts a version of the longest length', () => {
    const version = 'v'.repeat(MAX_MAP_NAME_LENGTH);
    assert.deepEqual(MapDependencyVia.parse({ kind: 'package', version }), {
      kind: 'package',
      version,
    });
  });

  refuses(MapDependencyVia, [
    ['a kind that is none of the three', { kind: 'registry' }],
    ['a missing kind', { version: '1' }],
    ['a version on a project', { kind: 'project', path: 'a', version: '1' }],
    ['a project without a path', { kind: 'project' }],
    ['a url on a package', { kind: 'package', url: 'u' }],
    ['a git dependency without a url', { kind: 'git', ref: 'main' }],
    ['a git ref that is no string', { kind: 'git', url: 'u', ref: 7 }],
    ['an empty version', { kind: 'package', version: '' }],
    ['an empty path', { kind: 'project', path: '' }],
    [
      'a version one character past the longest',
      { kind: 'package', version: 'v'.repeat(MAX_MAP_NAME_LENGTH + 1) },
    ],
    ['a version of two lines', { kind: 'package', version: '1\n2' }],
    ['a url with a line separator', { kind: 'git', url: `a${lineSeparator}b` }],
    ['a path with a paragraph separator', { kind: 'project', path: `a${paragraphSeparator}b` }],
  ]);
});

describe('SystemMapEntry', () => {
  const entry = {
    manifests: [{ path: 'package.json', ecosystem: 'npm' }],
    publishes: [{ name: 'foedrum', ecosystem: 'npm' }],
    dependsOn: [
      { name: 'zod', ecosystem: 'npm', via: { kind: 'package', version: '^4.0.0' } },
      { name: 'lib', ecosystem: '.NET', via: { kind: 'project', path: '../lib/lib.csproj' } },
    ],
    modules: ['src/engine', 'src/github'],
    unreadable: [{ path: 'broken/package.json', reason: 'not JSON' }],
    left: 3,
  };
  const required = { publishes: [], dependsOn: [], modules: [], unreadable: [] };
  const manifest = { path: 'p', ecosystem: 'npm' };
  const published = { name: 'n', ecosystem: 'npm' };
  const dependency = { name: 'n', ecosystem: 'npm', via: { kind: 'package' } };
  const unread = { path: 'p', reason: 'r' };

  it('accepts an entry with every field, unchanged', () => {
    assert.deepEqual(SystemMapEntry.parse(entry), entry);
  });

  it('accepts an entry of only its required lists, without manifests and without left', () => {
    assert.deepEqual(SystemMapEntry.parse(required), required);
  });

  it('accepts each list at the most items', () => {
    const full = {
      manifests: items(MAX_MAP_ITEMS, manifest),
      publishes: items(MAX_MAP_ITEMS, published),
      dependsOn: items(MAX_MAP_ITEMS, dependency),
      modules: items(MAX_MAP_ITEMS, 'm'),
      unreadable: items(MAX_MAP_ITEMS, unread),
    };
    assert.deepEqual(SystemMapEntry.parse(full), full);
  });

  it('accepts a module of the longest length', () => {
    const modules = ['m'.repeat(MAX_MAP_NAME_LENGTH)];
    assert.deepEqual(SystemMapEntry.parse({ ...required, modules }).modules, modules);
  });

  refuses(SystemMapEntry, [
    ['a missing publishes', { dependsOn: [], modules: [], unreadable: [] }],
    ['a missing dependsOn', { publishes: [], modules: [], unreadable: [] }],
    ['a missing modules', { publishes: [], dependsOn: [], unreadable: [] }],
    ['a missing unreadable', { publishes: [], dependsOn: [], modules: [] }],
    ['an unknown field', { ...required, extra: true }],
    ['left 0', { ...required, left: 0 }],
    ['a negative left', { ...required, left: -1 }],
    ['a fractional left', { ...required, left: 1.5 }],
    ['one manifest past the most', { ...required, manifests: items(MAX_MAP_ITEMS + 1, manifest) }],
    [
      'one published package past the most',
      { ...required, publishes: items(MAX_MAP_ITEMS + 1, published) },
    ],
    [
      'one dependency past the most',
      { ...required, dependsOn: items(MAX_MAP_ITEMS + 1, dependency) },
    ],
    ['one module past the most', { ...required, modules: items(MAX_MAP_ITEMS + 1, 'm') }],
    [
      'one unreadable manifest past the most',
      { ...required, unreadable: items(MAX_MAP_ITEMS + 1, unread) },
    ],
    ['a manifest with an unknown field', { ...required, manifests: [{ ...manifest, x: 1 }] }],
    ['a manifest without an ecosystem', { ...required, manifests: [{ path: 'p' }] }],
    ['a published package without an ecosystem', { ...required, publishes: [{ name: 'n' }] }],
    ['a dependency without a via', { ...required, dependsOn: [{ name: 'n', ecosystem: 'npm' }] }],
    [
      'a dependency whose project via has a version',
      {
        ...required,
        dependsOn: [
          { name: 'n', ecosystem: 'npm', via: { kind: 'project', path: 'p', version: '1' } },
        ],
      },
    ],
    ['an empty module', { ...required, modules: [''] }],
    [
      'a module one character past the longest',
      { ...required, modules: ['m'.repeat(MAX_MAP_NAME_LENGTH + 1)] },
    ],
    ['a module of two lines', { ...required, modules: ['a\nb'] }],
    ['a module with a tab', { ...required, modules: ['a\tb'] }],
    ['a module with a line separator', { ...required, modules: [`a${lineSeparator}b`] }],
    ['an ecosystem of two lines', { ...required, publishes: [{ name: 'n', ecosystem: 'a\nb' }] }],
    [
      'an unreadable reason of two lines',
      { ...required, unreadable: [{ path: 'p', reason: 'a\nb' }] },
    ],
    ['an unreadable manifest without a reason', { ...required, unreadable: [{ path: 'p' }] }],
  ]);
});
