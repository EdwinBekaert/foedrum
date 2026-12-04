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
import { refusesAt } from '../helpers/schema-refusals.ts';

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

  refusesAt(MapDependencyVia, [
    ['a kind that is none of the three', { kind: 'registry' }, ['kind']],
    ['a missing kind', { version: '1' }, ['kind']],
    ['a version on a project', { kind: 'project', path: 'a', version: '1' }, []],
    ['a project without a path', { kind: 'project' }, ['path']],
    ['a url on a package', { kind: 'package', url: 'u' }, []],
    ['a git dependency without a url', { kind: 'git', ref: 'main' }, ['url']],
    ['a git ref that is no string', { kind: 'git', url: 'u', ref: 7 }, ['ref']],
    ['an empty version', { kind: 'package', version: '' }, ['version']],
    ['an empty path', { kind: 'project', path: '' }, ['path']],
    [
      'a version one character past the longest',
      { kind: 'package', version: 'v'.repeat(MAX_MAP_NAME_LENGTH + 1) },
      ['version'],
    ],
    ['a version of two lines', { kind: 'package', version: '1\n2' }, ['version']],
    ['a url with a line separator', { kind: 'git', url: `a${lineSeparator}b` }, ['url']],
    [
      'a path with a paragraph separator',
      { kind: 'project', path: `a${paragraphSeparator}b` },
      ['path'],
    ],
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

  refusesAt(SystemMapEntry, [
    ['a missing publishes', { dependsOn: [], modules: [], unreadable: [] }, ['publishes']],
    ['a missing dependsOn', { publishes: [], modules: [], unreadable: [] }, ['dependsOn']],
    ['a missing modules', { publishes: [], dependsOn: [], unreadable: [] }, ['modules']],
    ['a missing unreadable', { publishes: [], dependsOn: [], modules: [] }, ['unreadable']],
    ['an unknown field', { ...required, extra: true }, []],
    ['left 0', { ...required, left: 0 }, ['left']],
    ['a negative left', { ...required, left: -1 }, ['left']],
    ['a fractional left', { ...required, left: 1.5 }, ['left']],
    [
      'one manifest past the most',
      { ...required, manifests: items(MAX_MAP_ITEMS + 1, manifest) },
      ['manifests'],
    ],
    [
      'one published package past the most',
      { ...required, publishes: items(MAX_MAP_ITEMS + 1, published) },
      ['publishes'],
    ],
    [
      'one dependency past the most',
      { ...required, dependsOn: items(MAX_MAP_ITEMS + 1, dependency) },
      ['dependsOn'],
    ],
    [
      'one module past the most',
      { ...required, modules: items(MAX_MAP_ITEMS + 1, 'm') },
      ['modules'],
    ],
    [
      'one unreadable manifest past the most',
      { ...required, unreadable: items(MAX_MAP_ITEMS + 1, unread) },
      ['unreadable'],
    ],
    [
      'a manifest with an unknown field',
      { ...required, manifests: [{ ...manifest, x: 1 }] },
      ['manifests', 0],
    ],
    [
      'a manifest without an ecosystem',
      { ...required, manifests: [{ path: 'p' }] },
      ['manifests', 0, 'ecosystem'],
    ],
    [
      'a published package without an ecosystem',
      { ...required, publishes: [{ name: 'n' }] },
      ['publishes', 0, 'ecosystem'],
    ],
    [
      'a dependency without a via',
      { ...required, dependsOn: [{ name: 'n', ecosystem: 'npm' }] },
      ['dependsOn', 0, 'via'],
    ],
    [
      'a dependency whose project via has a version',
      {
        ...required,
        dependsOn: [
          { name: 'n', ecosystem: 'npm', via: { kind: 'project', path: 'p', version: '1' } },
        ],
      },
      ['dependsOn', 0, 'via'],
    ],
    ['an empty module', { ...required, modules: [''] }, ['modules', 0]],
    [
      'a module one character past the longest',
      { ...required, modules: ['m'.repeat(MAX_MAP_NAME_LENGTH + 1)] },
      ['modules', 0],
    ],
    ['a module of two lines', { ...required, modules: ['a\nb'] }, ['modules', 0]],
    ['a module with a tab', { ...required, modules: ['a\tb'] }, ['modules', 0]],
    [
      'a module with a line separator',
      { ...required, modules: [`a${lineSeparator}b`] },
      ['modules', 0],
    ],
    [
      'an ecosystem of two lines',
      { ...required, publishes: [{ name: 'n', ecosystem: 'a\nb' }] },
      ['publishes', 0, 'ecosystem'],
    ],
    [
      'an unreadable reason of two lines',
      { ...required, unreadable: [{ path: 'p', reason: 'a\nb' }] },
      ['unreadable', 0, 'reason'],
    ],
    [
      'an unreadable manifest without a reason',
      { ...required, unreadable: [{ path: 'p' }] },
      ['unreadable', 0, 'reason'],
    ],
  ]);
});
