// The test map: its schema read from JSONC, where it is kept, the effective map of a
// step, and the report paths it names in a worktree.

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  addedUnmeasured,
  areaOf,
  breweryMapPath,
  type EffectiveModule,
  effectiveMap,
  type MapRead,
  manifestFreshness,
  needsTestMap,
  readTestMap,
  refusalCommit,
  reportPaths,
  reportUnder,
  type StartRefusalSources,
  startRefusal,
  testMaps,
  touchedPaths,
  worktreeManifests,
} from '../../src/checks/test-map.ts';
import { type Batch, fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { TestMap, TestMapModule } from '../../src/schemas/test-map.ts';
import type { Git } from '../../src/workspace/git.ts';
import { recordedTree, suiteFolders } from '../helpers/attempt-worktrees.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { cpuTimeMs } from '../helpers/load.ts';
import { makeTempDir } from '../helpers/temp-dir.ts';

// An example map: a Node module, a .NET solution of two test projects, a Rust crate.
const example = `{
  // Derived from the manifests; confirmed in the pull request that carries it.
  "derivedFrom": {
    "globs": ["**/package.json", "**/*.sln", "**/*.csproj", "**/Cargo.toml"],
    "paths": ["web/package.json", "svc/Billing.sln", "svc/src/Billing/Billing.csproj",
              "svc/test/Billing.Tests/Billing.Tests.csproj", "svc/test/Billing.Api.Tests/Billing.Api.Tests.csproj",
              "engine/Cargo.toml"]
  },
  "modules": [
    {
      "name": "web",
      "code": ["web/src/**"],
      "tests": { "paths": ["web/test/**"] },
      "testReport": { "format": "junit", "path": "web/test-results.xml" },
      "coverage": { "format": "lcov", "path": "web/coverage/lcov.info" }
    },
    {
      "name": "billing",
      "code": ["svc/src/**"],
      "tests": {
        "projects": [
          { "path": "svc/test/Billing.Tests" },
          { "path": "svc/test/Billing.Api.Tests" }
        ]
      },
      "testReport": { "format": "trx", "path": "svc/test/*/TestResults" },
      "coverage": { "format": "cobertura", "path": "svc/test/*/TestResults" }
    },
    {
      "name": "engine",
      "code": ["engine/src/**"],
      "tests": { "inline": true },
      "testReport": { "format": "junit", "path": "engine/target/nextest/junit.xml" },
      "coverage": { "format": "lcov", "path": "engine/lcov.info" }
    }
  ]
}
`;

const web: TestMapModule = {
  name: 'web',
  code: ['web/src/**'],
  tests: { paths: ['web/test/**'] },
  testReport: { format: 'junit', path: 'web/test-results.xml' },
  coverage: { format: 'lcov', path: 'web/coverage/lcov.info' },
};
const billing: TestMapModule = {
  name: 'billing',
  code: ['svc/src/**'],
  tests: { projects: [{ path: 'svc/test/Billing.Tests' }] },
  testReport: { format: 'trx', path: 'svc/test/*/TestResults' },
  coverage: { format: 'cobertura', path: 'svc/test/*/TestResults' },
};
const mapOf = (...modules: TestMapModule[]): TestMap => ({
  derivedFrom: { globs: ['**/package.json'], paths: ['web/package.json'] },
  modules,
});
const noFiles = { atBase: [], deleted: [] };
const names = (modules: readonly EffectiveModule[]) =>
  modules.map(({ module, added }) => [module.name, added]);

describe('readTestMap (ADR 0274)', () => {
  it('reads a test map with a Node module, a .NET solution of two test projects and a Rust crate with inline tests', () => {
    const read = readTestMap(example);
    assert.equal(read.kind, 'map');
    if (read.kind !== 'map') return;
    assert.deepEqual(
      read.map.modules.map(({ name, tests, coverage }) => [name, tests, coverage]),
      [
        ['web', { paths: ['web/test/**'] }, { format: 'lcov', path: 'web/coverage/lcov.info' }],
        [
          'billing',
          {
            projects: [{ path: 'svc/test/Billing.Tests' }, { path: 'svc/test/Billing.Api.Tests' }],
          },
          { format: 'cobertura', path: 'svc/test/*/TestResults' },
        ],
        ['engine', { inline: true }, { format: 'lcov', path: 'engine/lcov.info' }],
      ],
    );
    assert.deepEqual(read.map.derivedFrom.globs, [
      '**/package.json',
      '**/*.sln',
      '**/*.csproj',
      '**/Cargo.toml',
    ]);
  });

  it('refuses a test map that holds a command', () => {
    const withCommand = example.replace('"name": "web",', '"name": "web", "command": "npm test",');
    const read = readTestMap(withCommand);
    assert.equal(read.kind, 'unreadable');
    assert.match(read.kind === 'unreadable' ? read.reason : '', /command/);
    const withRun = example.replace(
      '"tests": { "inline": true }',
      '"tests": { "inline": true, "run": "cargo nextest run" }',
    );
    assert.equal(readTestMap(withRun).kind, 'unreadable');
  });

  it('reads a map that does not parse as a reason, not as no map', () => {
    const cut = readTestMap(example.slice(0, 200));
    assert.equal(cut.kind, 'unreadable');
    // A glob that leads out of the repository is no path git names.
    const outside = readTestMap(example.replace('"web/src/**"', '"../web/src/**"'));
    assert.equal(outside.kind, 'unreadable');
    assert.match(outside.kind === 'unreadable' ? outside.reason : '', /path glob relative/);
    // A folder pattern across folders would match without bound.
    const deep = readTestMap(example.replace('"web/test-results.xml"', '"web/**/results.xml"'));
    assert.equal(deep.kind, 'unreadable');
  });

  it('refuses a derived-from path that is not as git names it, with / between folders', () => {
    const backslash = readTestMap(
      example.replace('"svc/Billing.sln"', JSON.stringify('svc\\Billing.sln')),
    );
    assert.equal(backslash.kind, 'unreadable');
    assert.match(backslash.kind === 'unreadable' ? backslash.reason : '', /derivedFrom/);
    const parent = readTestMap(example.replace('"svc/Billing.sln"', '"../svc/Billing.sln"'));
    assert.equal(parent.kind, 'unreadable');
  });

  it("refuses a derived-from glob that git's glob magic does not read as the map's readers do", () => {
    for (const glob of ['**/*.{csproj,fsproj}', '**/+(a|b).csproj', '**/!(x).csproj']) {
      const read = readTestMap(example.replace('"**/*.csproj"', JSON.stringify(glob)));
      assert.equal(read.kind, 'unreadable', glob);
      assert.match(read.kind === 'unreadable' ? read.reason : '', /derivedFrom/, glob);
    }
    // What git and the map's readers both read stays.
    const read = readTestMap(example.replace('"**/*.csproj"', '"svc/**/[A-Z]*.?sproj"'));
    assert.equal(read.kind, 'map');
  });
});

describe('readTestMap: report paths a reader matches at once (ADR 0274)', () => {
  it('refuses a report path with any wildcard but a star, or one longer than 256 characters', () => {
    const at = (path: string) =>
      readTestMap(example.replace('"web/test-results.xml"', JSON.stringify(path))).kind;
    assert.equal(at('web/test-*.xml'), 'map');
    for (const path of [
      'web/test-results?.xml',
      'web/[t]est-results.xml',
      'web/{a,b}/test-results.xml',
      'web/+(a|b).xml',
      'web/@(a).xml',
      'web/!(a).xml',
      `web/${'a'.repeat(250)}.xml`,
    ]) {
      assert.equal(at(path), 'unreadable', path);
    }
  });
});

describe('readTestMap: the docs part of a map', () => {
  const part = {
    decisions: 'docs/adr',
    pages: [
      { paths: ['README.md'], describes: ['src/cli/**', 'package.json'] },
      { paths: ['docs/design/checks/*.md'], describes: ['src/checks/**'] },
    ],
  };
  const withDocs = (docs: unknown) =>
    example.replace('"modules": [', `"docs": ${JSON.stringify(docs)},\n  "modules": [`);
  const docsOf = (read: MapRead): unknown => {
    assert.equal(read.kind, 'map', read.kind === 'unreadable' ? read.reason : '');
    return read.kind === 'map' ? (read.map as unknown as { docs?: unknown }).docs : undefined;
  };

  it('a test map with a docs part of pages and a decisions folder loads', () => {
    assert.deepEqual(docsOf(readTestMap(withDocs(part))), part);
  });

  it('a test map whose docs part is "none", or names no decisions folder, loads', () => {
    assert.equal(docsOf(readTestMap(withDocs('none'))), 'none');
    assert.deepEqual(docsOf(readTestMap(withDocs({ pages: part.pages }))), { pages: part.pages });
  });

  it('a test map whose docs part holds an unknown key is refused', () => {
    assert.equal(readTestMap(withDocs(part)).kind, 'map');
    const [page] = part.pages;
    const refused: [unknown, RegExp, RegExp][] = [
      [{ ...part, folder: 'docs' }, /\bdocs\b/, /folder/],
      [{ ...part, pages: [{ ...page, command: 'npm run docs' }] }, /docs\.pages/, /command/],
    ];
    for (const [docs, at, key] of refused) {
      const read = readTestMap(withDocs(docs));
      assert.equal(read.kind, 'unreadable', JSON.stringify(docs));
      assert.match(read.kind === 'unreadable' ? read.reason : '', at);
      assert.match(read.kind === 'unreadable' ? read.reason : '', key);
    }
  });

  it('a test map whose docs part leads out of the repository or lacks a key is refused', () => {
    assert.equal(readTestMap(withDocs(part)).kind, 'map');
    // Each with the path the reason names.
    const refused: [unknown, RegExp][] = [
      [{ ...part, decisions: '../adr' }, /docs\.decisions/],
      [{ ...part, decisions: '/etc' }, /docs\.decisions/],
      [{ pages: [{ paths: ['../README.md'], describes: ['src/**'] }] }, /docs\.pages\[0\]\.paths/],
      [{ pages: [{ paths: ['README.md'], describes: ['/**'] }] }, /docs\.pages\[0\]\.describes/],
      [{ pages: [{ paths: ['README.md'] }] }, /docs\.pages\[0\]\.describes/],
      [{ pages: [{ describes: ['src/**'] }] }, /docs\.pages\[0\]\.paths/],
      [{ decisions: 'docs/adr' }, /docs\.pages/],
      ['some', /at docs\b/],
    ];
    for (const [docs, at] of refused) {
      const read = readTestMap(withDocs(docs));
      assert.equal(read.kind, 'unreadable', JSON.stringify(docs));
      assert.match(read.kind === 'unreadable' ? read.reason : '', at, JSON.stringify(docs));
    }
  });

  it("reports a docs part that is a string with the union's error, not the object form's", () => {
    const read = readTestMap(withDocs('some'));
    const reason = read.kind === 'unreadable' ? read.reason : '';
    assert.match(reason, /Invalid input; → at docs\b/);
    assert.doesNotMatch(reason, /expected object/);
  });

  it("the Brewery's test map gives the docs part with testMap brewery", async () => {
    const asked: string[] = [];
    const read = testMaps({
      git: async (_cwd, args) => {
        asked.push(args.join(' '));
        return { code: 0, stdout: '', stderr: '' };
      },
      clone: () => join('/clones', 'acme', 'web'),
      keptIn: () => 'brewery',
      brewery: () => withDocs(part),
    });
    assert.deepEqual(docsOf(await read('acme/web', 'a'.repeat(40))), part);
    assert.deepEqual(asked, []);
  });
});

describe('readTestMap: the test kinds of a module (#1175)', () => {
  const integration = `{
          "kind": "integration",
          "paths": ["web/integration/**/*.test.ts"],
          "coverage": { "format": "lcov", "path": ".foedrum/tmp/integration.lcov" }
        }`;
  const withKinds = (kinds: string) =>
    example.replace(
      '"tests": { "paths": ["web/test/**"] },',
      `"tests": { "paths": ["web/test/**"] },\n      "kinds": [${kinds}],`,
    );
  const reasonOf = (text: string): string => {
    const read = readTestMap(text);
    return read.kind === 'unreadable' ? read.reason : `read as ${read.kind}`;
  };

  it('reads the kinds a module lists, with the globs of their test files and where their coverage is written', () => {
    const read = readTestMap(withKinds(integration));
    assert.equal(read.kind, 'map', read.kind === 'unreadable' ? read.reason : '');
    if (read.kind !== 'map') return;
    const [web] = read.map.modules;
    assert.deepEqual(web !== undefined && 'kinds' in web ? web.kinds : undefined, [
      {
        kind: 'integration',
        paths: ['web/integration/**/*.test.ts'],
        coverage: { format: 'lcov', path: '.foedrum/tmp/integration.lcov' },
      },
    ]);
  });

  it('reads a module with two kinds, each as listed', () => {
    const second = integration
      .replace('integration', 'e2e')
      .replace('integration.lcov', 'e2e.lcov');
    const read = readTestMap(withKinds(`${integration}, ${second}`));
    assert.equal(read.kind, 'map', read.kind === 'unreadable' ? read.reason : '');
    const [web] = read.kind === 'map' ? read.map.modules : [];
    const kinds = web !== undefined && 'kinds' in web ? web.kinds : undefined;
    assert.deepEqual(
      Array.isArray(kinds) ? kinds.map(({ kind }: { kind: string }) => kind) : kinds,
      ['integration', 'e2e'],
    );
  });

  it('reads a module without a list of kinds as it did: regression test', () => {
    const plain = readTestMap(example);
    assert.equal(plain.kind, 'map');
    assert.equal(
      plain.kind === 'map' && plain.map.modules.some((module) => 'kinds' in module),
      false,
    );
  });

  it('refuses a kind with no test files, pointing at its paths', () => {
    const empty = integration.replace('["web/integration/**/*.test.ts"]', '[]');
    assert.match(reasonOf(withKinds(empty)), /kinds\[0\]\.paths/);
  });

  it('refuses a kind with a glob that leads out of the repository, pointing at its paths', () => {
    const outside = integration.replace('web/integration/', '../integration/');
    assert.match(reasonOf(withKinds(outside)), /kinds\[0\]\.paths/);
  });

  it('refuses a kind with no coverage report, pointing at its coverage', () => {
    const bare = integration.replace(/,\s*"coverage": \{[^}]*\}/, '');
    assert.match(reasonOf(withKinds(bare)), /kinds\[0\]\.coverage/);
  });

  it('refuses a kind whose coverage path is a folder pattern across folders, as a module is', () => {
    const deep = integration.replace(
      '.foedrum/tmp/integration.lcov',
      '.foedrum/**/integration.lcov',
    );
    assert.match(reasonOf(withKinds(deep)), /kinds\[0\]\.coverage/);
  });

  it('refuses a kind with a command, since the map holds places only (ADR 0274)', () => {
    const run = integration.replace(
      '"kind": "integration",',
      '"kind": "integration", "run": "npm run it",',
    );
    assert.match(reasonOf(withKinds(run)), /kinds\[0\]/);
  });
});

describe('the docs part of a new repository on the test-map page (#2194)', () => {
  /** The sentences of the page, a line's end ending one too. */
  const sentences = () =>
    readFileSync(
      join(import.meta.dirname, '..', '..', 'docs', 'design', 'checks', 'test-map.md'),
      'utf8',
    ).split(/(?<=\.)\s+|\n/);
  const says = (parts: readonly RegExp[]) =>
    assert.ok(
      sentences().some((sentence) => parts.every((part) => part.test(sentence))),
      `no sentence holds ${parts.join(' ')}`,
    );

  it('says that every batch that starts before a docs part is merged proposes one', () => {
    says([/\bevery batch\b/i, /docs part/i, /\bmerged\b/i, /\bpropos/i]);
  });

  it('says that a new repository is best given one merged order before several run at once', () => {
    says([/\bnew repository\b/i, /\bmerged\b/i, /\bbefore several\b/i]);
  });
});

describe('readTestMap: module names (review of #715)', () => {
  it('refuses a module name that starts with a dot or a dash, or holds a space or a line break: regression test', () => {
    const named = (name: string) =>
      readTestMap(example.replace('"name": "web"', `"name": ${JSON.stringify(name)}`)).kind;
    assert.equal(named('web.app_2-x'), 'map');
    for (const name of ['.web', '-web', 'web app', 'web\napp', '']) {
      assert.equal(named(name), 'unreadable', JSON.stringify(name));
    }
  });
});

describe('readTestMap: the line of a refusal reason', () => {
  /** Why a map with the unknown field `key` is refused: the reason quotes it. */
  const reasonFor = (key: string): string => {
    const read = readTestMap(
      example.replace('"derivedFrom"', () => `${JSON.stringify(key)}: 1, "derivedFrom"`),
    );
    return read.kind === 'unreadable' ? read.reason : read.kind;
  };

  it('joins the lines of a reason with "; ", each trimmed, and a blank line adds none', () => {
    assert.equal(reasonFor('a  \r\n\r\n \t b'), '✖ Unrecognized key: "a; b"');
  });

  // The timeout only ends a hang.
  it('joins the lines of a reason that quotes a long run of blanks in time linear in its length', {
    timeout: 60_000,
  }, () => {
    const key = `a${' '.repeat(75_000)}b`;
    const expected = `✖ Unrecognized key: "${key}"`;
    const before = cpuTimeMs();
    const reason = reasonFor(key);
    const used = cpuTimeMs() - before;
    // Not assert.equal: a failure would print the whole run.
    assert.ok(reason === expected, reason.slice(0, 80));
    assert.ok(used < 2_000, `used ${Math.round(used)} ms of CPU time`);
  });
});

describe('testMaps: where a map is kept (ADR 0018, ADR 0274)', () => {
  const blob = 'c'.repeat(40);
  const commit = 'd'.repeat(40);
  /** git in the clone: the map's entry at `commit`, and its blob's `text`. */
  const gitWith = (
    text: string | undefined,
    entry = `100644 blob ${blob}\t.foedrum/test-map.jsonc`,
  ) => {
    const calls: string[] = [];
    const git: Git = (cwd, args) => {
      calls.push(`${args.join(' ')} in ${cwd}`);
      if (args[0] === 'ls-tree') {
        const stdout = text === undefined ? '' : `${entry}\0`;
        return Promise.resolve({ code: 0, stdout, stderr: '' });
      }
      return Promise.resolve({ code: 0, stdout: text ?? '', stderr: '' });
    };
    return { git, calls };
  };
  const sources = (git: Git, keptIn: 'repo' | 'brewery', brewery?: string) =>
    testMaps({
      git,
      clone: (repo) => join('/work', repo, 'clone.git'),
      keptIn: () => keptIn,
      brewery: (repo) => (repo === 'Acme/Web' ? brewery : undefined),
    });

  it('reads the map at a commit of the clone, by its tree entry and its blob', async () => {
    const { git, calls } = gitWith(example);
    const read = await sources(git, 'repo')('Acme/Web', commit);
    assert.equal(read.kind, 'map');
    const clone = join('/work', 'Acme/Web', 'clone.git');
    assert.deepEqual(calls, [
      `ls-tree -z ${commit} -- .foedrum/test-map.jsonc in ${clone}`,
      `cat-file blob ${blob} in ${clone}`,
    ]);
    assert.deepEqual(await sources(gitWith(undefined).git, 'repo')('Acme/Web', commit), {
      kind: 'none',
    });
  });

  it("reads a test map from the Brewery when the repository's testMap is brewery", async () => {
    const other = example.replace('"name": "engine"', '"name": "crate"');
    const { git, calls } = gitWith(other);
    const read = await sources(git, 'brewery', example)('Acme/Web', commit);
    assert.equal(read.kind, 'map');
    assert.deepEqual(read.kind === 'map' ? read.map.modules.map(({ name }) => name) : [], [
      'web',
      'billing',
      'engine',
    ]);
    // The repository's own map is not read at all.
    assert.deepEqual(calls, []);
    assert.equal(breweryMapPath('Acme/Web'), 'test-maps/acme/web.jsonc');
    assert.deepEqual(await sources(git, 'brewery')('Acme/Other', commit), { kind: 'none' });
  });

  it('reads a map the clone holds as a link, or one git cannot read, as a reason', async () => {
    const link = gitWith(example, `120000 blob ${blob}\t.foedrum/test-map.jsonc`);
    assert.equal((await sources(link.git, 'repo')('Acme/Web', commit)).kind, 'unreadable');
    const failing: Git = () =>
      Promise.resolve({ code: 128, stdout: '', stderr: 'fatal: bad object\n' });
    const read = await sources(failing, 'repo')('Acme/Web', commit);
    assert.deepEqual(read, {
      kind: 'unreadable',
      reason: 'git could not read it: fatal: bad object',
    });
    const broken = gitWith('{ "modules": [');
    assert.equal((await sources(broken.git, 'repo')('Acme/Web', commit)).kind, 'unreadable');
  });
});

describe('testMaps: a map read at a full commit is read once', () => {
  const sha = (n: number): string => n.toString(16).padStart(40, '0');
  const mapNamed = (name: string): string =>
    example.replace('"name": "web"', `"name": ${JSON.stringify(name)}`);
  /** The first module's name in what a read found, or the kind of read when it found no map. */
  const firstModule = (read: Awaited<ReturnType<ReturnType<typeof testMaps>>>): string =>
    read.kind === 'map' ? (read.map.modules[0]?.name ?? '') : read.kind;
  /** The result a failing git call answers instead of the real one. */
  type Failure = (
    command: string,
    nth: number,
    signal: AbortSignal | undefined,
  ) => Awaited<ReturnType<Git>> | undefined;
  /**
   * git in the clone: the map `textAt` gives for a clone and a commit (none for undefined) in a blob
   * of its own, and the names of the commands it ran in `calls`; `failure` may fail the nth call of
   * a command.
   */
  const treeGit = (
    textAt: (cwd: string, commit: string) => string | undefined = () => example,
    failure: Failure = () => undefined,
  ) => {
    const calls: string[] = [];
    const counts = new Map<string, number>();
    const blobs = new Map<string, string>();
    const git: Git = (cwd, args, options) => {
      const command = args[0] ?? '';
      calls.push(command);
      const nth = (counts.get(command) ?? 0) + 1;
      counts.set(command, nth);
      const failed = failure(command, nth, options?.signal);
      if (failed !== undefined) return Promise.resolve(failed);
      if (command === 'ls-tree') {
        const text = textAt(cwd, args[2] ?? '');
        if (text === undefined) return Promise.resolve({ code: 0, stdout: '', stderr: '' });
        const blob = sha(0xb10b000 + blobs.size);
        blobs.set(blob, text);
        const stdout = `100644 blob ${blob}\t.foedrum/test-map.jsonc\0`;
        return Promise.resolve({ code: 0, stdout, stderr: '' });
      }
      return Promise.resolve({ code: 0, stdout: blobs.get(args[2] ?? '') ?? '', stderr: '' });
    };
    return { git, calls };
  };
  const reader = (git: Git) =>
    testMaps({
      git,
      clone: (repo) => join('/work', repo, 'clone.git'),
      keptIn: () => 'repo',
      brewery: () => undefined,
    });
  const bothReads = ['ls-tree', 'cat-file'];

  it('runs one ls-tree and one cat-file for two reads at one full commit', async () => {
    const { git, calls } = treeGit();
    const read = reader(git);
    const first = await read('Acme/Web', sha(1));
    const second = await read('Acme/Web', sha(1));
    assert.equal(first.kind, 'map');
    assert.deepEqual(second, first);
    assert.deepEqual(calls, bothReads);
  });

  it('runs one ls-tree for two reads at a full commit that holds no map', async () => {
    const { git, calls } = treeGit(() => undefined);
    const read = reader(git);
    assert.deepEqual(await read('Acme/Web', sha(1)), { kind: 'none' });
    assert.deepEqual(await read('Acme/Web', sha(1)), { kind: 'none' });
    assert.deepEqual(calls, ['ls-tree']);
  });

  it('reads each full commit once and answers each with its own map', async () => {
    const { git, calls } = treeGit((_cwd, commit) => mapNamed(`web-${commit.slice(-2)}`));
    const read = reader(git);
    const answers: string[] = [];
    for (const n of [1, 2, 1, 2]) answers.push(firstModule(await read('Acme/Web', sha(n))));
    assert.deepEqual(answers, ['web-01', 'web-02', 'web-01', 'web-02']);
    assert.deepEqual(calls, [...bothReads, ...bothReads]);
  });

  it("keeps one repository's map apart from another's at the same full commit", async () => {
    const { git, calls } = treeGit((cwd) => mapNamed(cwd.includes('Other') ? 'other' : 'web'));
    const read = reader(git);
    const answers: string[] = [];
    for (const repo of ['Acme/Web', 'Acme/Other', 'Acme/Web', 'Acme/Other']) {
      answers.push(firstModule(await read(repo, sha(1))));
    }
    assert.deepEqual(answers, ['web', 'other', 'web', 'other']);
    assert.deepEqual(calls, [...bothReads, ...bothReads]);
  });

  it('takes two spellings of one repository as one, as the driver matches it', async () => {
    const { git, calls } = treeGit();
    const read = reader(git);
    assert.equal((await read('Acme/Web', sha(1))).kind, 'map');
    assert.equal((await read('acme/web', sha(1))).kind, 'map');
    assert.deepEqual(calls, bothReads);
  });

  it('keeps the maps of 64 full commits', async () => {
    const { git, calls } = treeGit();
    const read = reader(git);
    for (let n = 0; n < 64; n++) await read('Acme/Web', sha(n));
    assert.equal(calls.length, 128);
    for (let n = 0; n < 64; n++) await read('Acme/Web', sha(n));
    assert.equal(calls.length, 128);
  });

  it('drops the oldest map when a 65th full commit is read, and keeps the other 64', async () => {
    const { git, calls } = treeGit();
    const read = reader(git);
    for (let n = 0; n <= 64; n++) await read('Acme/Web', sha(n));
    assert.equal(calls.length, 130);
    for (let n = 1; n <= 64; n++) await read('Acme/Web', sha(n));
    assert.equal(calls.length, 130);
    await read('Acme/Web', sha(0));
    assert.deepEqual(calls.slice(130), bothReads);
  });

  // Regression: what the memo leaves as it is. Each passes before the memo exists.

  it('reads a branch name again, and finds the map its tip moved to', async () => {
    let moved = false;
    const { git, calls } = treeGit(() => mapNamed(moved ? 'web-moved' : 'web-before'));
    const read = reader(git);
    const branch = 'refs/heads/foedrum/146-1/gauge/1';
    assert.equal(firstModule(await read('Acme/Web', branch)), 'web-before');
    moved = true;
    assert.equal(firstModule(await read('Acme/Web', branch)), 'web-moved');
    assert.deepEqual(calls, [...bothReads, ...bothReads]);
  });

  it('reads a short commit again, as it is no full commit', async () => {
    const { git, calls } = treeGit();
    const read = reader(git);
    await read('Acme/Web', 'dddddd0');
    await read('Acme/Web', 'dddddd0');
    assert.deepEqual(calls, [...bothReads, ...bothReads]);
  });

  it('reads a full commit again after its ls-tree failed', async () => {
    const { git, calls } = treeGit(undefined, (command, nth) =>
      command === 'ls-tree' && nth === 1
        ? { code: 128, stdout: '', stderr: 'fatal: not a tree object\n' }
        : undefined,
    );
    const read = reader(git);
    assert.equal((await read('Acme/Web', sha(1))).kind, 'unreadable');
    assert.equal((await read('Acme/Web', sha(1))).kind, 'map');
    assert.equal(calls.filter((call) => call === 'ls-tree').length, 2);
  });

  it('reads a full commit again after its cat-file failed', async () => {
    const { git } = treeGit(undefined, (command, nth) =>
      command === 'cat-file' && nth === 1
        ? { code: 128, stdout: '', stderr: 'fatal: bad object\n' }
        : undefined,
    );
    const read = reader(git);
    assert.equal((await read('Acme/Web', sha(1))).kind, 'unreadable');
    assert.equal((await read('Acme/Web', sha(1))).kind, 'map');
  });

  const timedOut = {
    code: null,
    stdout: '',
    stderr: 'git timed out after 10000 ms',
    killed: 'timed-out',
  } as const;

  it('reads a full commit again after git timed out on every ask of one read', async () => {
    // A read asks up to three times in all, so the first read's three asks all time out.
    const { git, calls } = treeGit(undefined, (command, nth) =>
      command === 'ls-tree' && nth <= 3 ? timedOut : undefined,
    );
    const read = reader(git);
    assert.deepEqual(await read('Acme/Web', sha(1)), {
      kind: 'unreadable',
      reason: 'git could not read it: git timed out after 10000 ms',
    });
    assert.deepEqual(calls, ['ls-tree', 'ls-tree', 'ls-tree']);
    assert.equal((await read('Acme/Web', sha(1))).kind, 'map');
  });

  it('asks ls-tree again when the first ask timed out, and reads the map the second gives', async () => {
    const { git, calls } = treeGit(undefined, (command, nth) =>
      command === 'ls-tree' && nth === 1 ? timedOut : undefined,
    );
    const read = reader(git);
    assert.equal(firstModule(await read('Acme/Web', sha(1))), 'web');
    assert.deepEqual(calls, ['ls-tree', 'ls-tree', 'cat-file']);
  });

  it('asks cat-file again when the first ask timed out, and reads the map the second gives', async () => {
    const { git, calls } = treeGit(undefined, (command, nth) =>
      command === 'cat-file' && nth === 1 ? timedOut : undefined,
    );
    const read = reader(git);
    assert.equal(firstModule(await read('Acme/Web', sha(1))), 'web');
    assert.deepEqual(calls, ['ls-tree', 'cat-file', 'cat-file']);
  });

  it('asks a branch name again too when its first ask timed out', async () => {
    const { git, calls } = treeGit(undefined, (command, nth) =>
      command === 'ls-tree' && nth === 1 ? timedOut : undefined,
    );
    const read = reader(git);
    assert.equal((await read('Acme/Web', 'refs/heads/foedrum/146-1/gauge/1')).kind, 'map');
    assert.deepEqual(calls, ['ls-tree', 'ls-tree', 'cat-file']);
  });

  it('does not ask a fourth time of a read whose first three asks timed out', async () => {
    const { git, calls } = treeGit(undefined, (command) =>
      command === 'ls-tree' ? timedOut : undefined,
    );
    const read = reader(git);
    assert.equal((await read('Acme/Web', sha(1))).kind, 'unreadable');
    assert.equal(calls.length, 3);
  });

  it('asks once a read that failed for another reason than its deadline', async () => {
    const { git, calls } = treeGit(undefined, (command, nth) =>
      command === 'ls-tree' && nth === 1
        ? { code: 128, stdout: '', stderr: 'fatal: not a tree object\n' }
        : undefined,
    );
    const read = reader(git);
    assert.equal((await read('Acme/Web', sha(1))).kind, 'unreadable');
    assert.deepEqual(calls, ['ls-tree']);
  });

  it('asks nothing again of a timed-out read once its signal stopped it', async () => {
    const stopped = new AbortController();
    const { git, calls } = treeGit(undefined, (command) => {
      if (command !== 'ls-tree') return undefined;
      stopped.abort();
      return timedOut;
    });
    const read = reader(git);
    assert.equal((await read('Acme/Web', sha(1), stopped.signal)).kind, 'unreadable');
    assert.deepEqual(calls, ['ls-tree']);
  });

  it('reads a full commit again after a read stopped by its signal', async () => {
    const { git } = treeGit(undefined, (_command, _nth, signal) =>
      signal?.aborted === true
        ? { code: null, stdout: '', stderr: '', killed: 'stopped' }
        : undefined,
    );
    const read = reader(git);
    const stopped = new AbortController();
    stopped.abort();
    assert.equal((await read('Acme/Web', sha(1), stopped.signal)).kind, 'unreadable');
    assert.equal((await read('Acme/Web', sha(1))).kind, 'map');
  });
});

describe('effectiveMap: the base governs what it lists (ADR 0274)', () => {
  it("the base's map governs a module the batch's map narrows", () => {
    const narrowed: TestMapModule = { ...web, code: ['web/src/new/**'], coverage: 'none' };
    const modules = effectiveMap(mapOf(web), mapOf(narrowed), noFiles, false);
    assert.deepEqual(names(modules), [['web', false]]);
    assert.deepEqual(modules[0]?.module.coverage, web.coverage);
    assert.deepEqual(areaOf(modules, 'web/src/old.ts', false), { module: 'web', area: 'code' });
    // A batch that removes the module keeps it as well.
    assert.deepEqual(names(effectiveMap(mapOf(web), mapOf(billing), noFiles, false)), [
      ['web', false],
      ['billing', true],
    ]);
  });

  it("a batch's map may add a module the base's map does not list", () => {
    const tools: TestMapModule = {
      ...web,
      name: 'tools',
      code: ['tools/**', 'web/src/**'],
      tests: { inline: true },
    };
    const modules = effectiveMap(mapOf(web), mapOf(web, tools), noFiles, false);
    assert.deepEqual(names(modules), [
      ['web', false],
      ['tools', true],
    ]);
    assert.deepEqual(areaOf(modules, 'tools/gen.ts', false), { module: 'tools', area: 'code' });
    // A path in both a base area and an added one is read by the base's entry.
    assert.deepEqual(areaOf(modules, 'web/src/app.ts', false), { module: 'web', area: 'code' });
    assert.deepEqual(areaOf(modules, 'web/test/app.test.ts', false), {
      module: 'web',
      area: 'tests',
    });
    assert.equal(areaOf(modules, 'README.md', false), undefined);
    // With no map on the base, every module is the batch's.
    assert.deepEqual(names(effectiveMap(undefined, mapOf(web), noFiles, false)), [['web', true]]);
  });

  it('a base module drops out only when the batch deletes every file under its areas', () => {
    const atBase = ['svc/src/Invoice.cs', 'svc/test/Billing.Tests/InvoiceTests.cs', 'README.md'];
    const some = { atBase, deleted: ['svc/src/Invoice.cs', 'README.md'] };
    assert.deepEqual(names(effectiveMap(mapOf(web, billing), mapOf(web), some, false)), [
      ['web', false],
      ['billing', false],
    ]);
    const every = {
      atBase,
      deleted: ['svc/src/Invoice.cs', 'svc/test/Billing.Tests/InvoiceTests.cs'],
    };
    assert.deepEqual(names(effectiveMap(mapOf(web, billing), mapOf(web), every, false)), [
      ['web', false],
    ]);
    // A module with no file at the base had nothing to delete: it stays.
    assert.deepEqual(
      names(effectiveMap(mapOf(web), undefined, { atBase, deleted: atBase }, false)),
      [['web', false]],
    );
  });

  it('folds case only where the file system does not tell case apart', () => {
    const modules = effectiveMap(mapOf(web), undefined, noFiles, false);
    assert.equal(areaOf(modules, 'Web/Src/app.ts', false), undefined);
    assert.deepEqual(areaOf(modules, 'Web/Src/app.ts', true), { module: 'web', area: 'code' });
    const every = { atBase: ['web/src/a.ts'], deleted: ['WEB/src/a.ts'] };
    assert.deepEqual(names(effectiveMap(mapOf(web), undefined, every, false)), [['web', false]]);
    assert.deepEqual(names(effectiveMap(mapOf(web), undefined, every, true)), []);
  });
});

describe('addedUnmeasured: the modules a batch adds with coverage none (ADR 0274)', () => {
  it('names a module only the batch lists with coverage none, never a base module it sets so', () => {
    const tools: TestMapModule = { ...web, name: 'tools', code: ['tools/**'], coverage: 'none' };
    const base = { kind: 'map' as const, map: mapOf(web) };
    const batch = {
      kind: 'map' as const,
      map: mapOf({ ...web, coverage: 'none' }, tools, billing),
    };
    assert.deepEqual(addedUnmeasured(base, batch), ['tools']);
    assert.deepEqual(addedUnmeasured({ kind: 'none' }, batch), ['web', 'tools']);
    assert.deepEqual(addedUnmeasured(base, { kind: 'none' }), []);
    assert.deepEqual(addedUnmeasured(base, { kind: 'unreadable', reason: 'x' }), []);
  });
});

describe('reportPaths: a report path in the worktree (ADR 0274)', () => {
  it('finds a file, and each folder a folder pattern matches', () => {
    const dir = makeTempDir('test-map');
    try {
      const worktree = join(dir.path, 'worktree');
      for (const project of ['Billing.Tests', 'Billing.Api.Tests', 'Billing.Testsuite']) {
        mkdirSync(join(worktree, 'svc', 'test', project, 'TestResults'), { recursive: true });
      }
      mkdirSync(join(worktree, 'web'), { recursive: true });
      writeFileSync(join(worktree, 'web', 'test-results.xml'), '<testsuites/>');
      assert.deepEqual(reportPaths('web/test-results.xml', worktree), {
        paths: [join(worktree, 'web', 'test-results.xml')],
      });
      const found = reportPaths('svc/test/*.Tests/TestResults', worktree);
      assert.deepEqual('paths' in found ? [...found.paths].sort() : found, [
        join(worktree, 'svc', 'test', 'Billing.Api.Tests', 'TestResults'),
        join(worktree, 'svc', 'test', 'Billing.Tests', 'TestResults'),
      ]);
      assert.deepEqual(reportPaths('web/missing.xml', worktree), { paths: [] });
    } finally {
      dir.remove();
    }
  });

  it('reads only a star as a wildcard in a report path, every other character as itself', () => {
    const dir = makeTempDir('test-map');
    try {
      const worktree = join(dir.path, 'worktree');
      for (const name of ['a1', 'a[1]', 'b-Tests', 'Tests']) {
        mkdirSync(join(worktree, 'out', name), { recursive: true });
      }
      assert.deepEqual(reportPaths('out/a[1]', worktree), {
        paths: [join(worktree, 'out', 'a[1]')],
      });
      const found = reportPaths('out/*Tests', worktree);
      assert.deepEqual('paths' in found ? [...found.paths].sort() : found, [
        join(worktree, 'out', 'Tests'),
        join(worktree, 'out', 'b-Tests'),
      ]);
      assert.deepEqual(reportPaths('out/*-*s', worktree), {
        paths: [join(worktree, 'out', 'b-Tests')],
      });
    } finally {
      dir.remove();
    }
  });

  it('refuses a report folder pattern that leads out of the worktree', () => {
    const dir = makeTempDir('test-map');
    try {
      const worktree = join(dir.path, 'worktree');
      // A sibling whose name starts with the worktree's.
      const outside = join(dir.path, 'worktree-other');
      mkdirSync(join(outside, 'Billing.Tests', 'TestResults'), { recursive: true });
      mkdirSync(join(worktree, 'svc'), { recursive: true });
      // A junction needs no privilege on Windows, and is a link elsewhere.
      symlinkSync(outside, join(worktree, 'svc', 'test'), 'junction');
      const refused = reportPaths('svc/test/*/TestResults', worktree);
      assert.ok('refused' in refused);
      assert.match(refused.refused, /svc\/test\/\*\/TestResults leads out of the worktree/);
    } finally {
      dir.remove();
    }
  });

  it('refuses a folder pattern that matches more folders than it reads', () => {
    const dir = makeTempDir('test-map');
    try {
      const worktree = join(dir.path, 'worktree');
      for (let n = 0; n < 65; n += 1)
        mkdirSync(join(worktree, 'test', `P${n}`), { recursive: true });
      const refused = reportPaths('test/*', worktree);
      assert.deepEqual(refused, { refused: 'test/* matches more than 64 paths' });
    } finally {
      dir.remove();
    }
  });
});

describe('the test map: edges the review of #715 named', () => {
  it('reads a folder pattern that matches exactly 64 paths: regression test', () => {
    const dir = makeTempDir('test-map');
    try {
      const worktree = join(dir.path, 'worktree');
      for (let n = 0; n < 64; n += 1)
        mkdirSync(join(worktree, 'test', `P${n}`), { recursive: true });
      const found = reportPaths('test/*', worktree);
      assert.equal('paths' in found ? found.paths.length : found.refused, 64);
    } finally {
      dir.remove();
    }
  });

  it('matches no name a star pattern only overlaps: regression test', () => {
    const dir = makeTempDir('test-map');
    try {
      const worktree = join(dir.path, 'worktree');
      for (const name of ['a', 'ab', 'aba', 'abxb']) {
        mkdirSync(join(worktree, 'out', name), { recursive: true });
      }
      assert.deepEqual(reportPaths('out/a*a', worktree), { paths: [join(worktree, 'out', 'aba')] });
      assert.deepEqual(reportPaths('out/*ab*b', worktree), {
        paths: [join(worktree, 'out', 'abxb')],
      });
    } finally {
      dir.remove();
    }
  });

  it('names why git could not read a map, with no stderr or past 1 MiB, and bounds each read: regression test', async () => {
    const options: unknown[] = [];
    const answer =
      (result: { code: number | null; stderr: string; killed?: 'too-much-output' }): Git =>
      (_cwd, _args, given) => {
        options.push(given);
        return Promise.resolve({ stdout: '', ...result });
      };
    const read = (git: Git) =>
      testMaps({ git, clone: () => 'clone', keptIn: () => 'repo', brewery: () => undefined })(
        'acme/web',
        'd'.repeat(40),
      );
    assert.deepEqual(await read(answer({ code: 128, stderr: '' })), {
      kind: 'unreadable',
      reason: 'git could not read it: git exited with 128',
    });
    assert.deepEqual(await read(answer({ code: null, stderr: '', killed: 'too-much-output' })), {
      kind: 'unreadable',
      reason: 'it is larger than 1048576 bytes',
    });
    assert.deepEqual(options[0], { timeoutMs: 10_000, maxOutputBytes: 1024 * 1024 });
  });

  it("reads a path both a module's code and test globs match as its tests: regression test", () => {
    const node: TestMapModule = {
      ...web,
      code: ['src/**'],
      tests: { paths: ['src/**/*.test.ts'] },
    };
    const modules = effectiveMap(mapOf(node), undefined, noFiles, false);
    assert.deepEqual(areaOf(modules, 'src/app.test.ts', false), { module: 'web', area: 'tests' });
    assert.deepEqual(areaOf(modules, 'src/app.ts', false), { module: 'web', area: 'code' });
  });

  it('folds the case of a file the base had, too, where the file system does: regression test', () => {
    const every = { atBase: ['Web/Src/a.ts'], deleted: ['web/src/a.ts'] };
    assert.deepEqual(names(effectiveMap(mapOf(web), undefined, every, true)), []);
    assert.deepEqual(names(effectiveMap(mapOf(web), undefined, every, false)), [['web', false]]);
  });
});

describe("manifestFreshness: the map against its manifests at a step's tip (ADR 0274, ADR 0282)", () => {
  const worktree = join('/work', 'acme.api', 'attempts', '12-1', 'green', '1');
  const recorded: TestMap = {
    derivedFrom: { globs: ['**/package.json', '--output=x'], paths: ['web/package.json'] },
    modules: [web],
  };
  /** git in the worktree: `ls-files` lists `listed`. */
  const gitListing = (listed: readonly string[]) => {
    const calls: { cwd: string; args: readonly string[] }[] = [];
    const git: Git = (cwd, args) => {
      calls.push({ cwd, args });
      const stdout = listed.map((path) => `${path}\0`).join('');
      return Promise.resolve({ code: 0, stdout, stderr: '' });
    };
    return { git, calls };
  };

  it('finds the map stale when a manifest its globs match is added', async () => {
    const { git } = gitListing(['web/package.json', 'api/package.json']);
    const read = await manifestFreshness(git)(worktree, recorded);
    assert.deepEqual(read, { kind: 'stale', added: ['api/package.json'], removed: [] });
  });

  it('passes the globs to git ls-files after --', async () => {
    const { git, calls } = gitListing(['web/package.json']);
    const read = await manifestFreshness(git)(worktree, recorded);
    assert.deepEqual(read, { kind: 'fresh' });
    assert.equal(calls.length, 1);
    const [call] = calls;
    assert.equal(call?.cwd, worktree);
    const args = call?.args ?? [];
    assert.equal(args[0], 'ls-files');
    // Every glob after --, so one that starts with a dash is never read as an option.
    const dashes = args.indexOf('--');
    assert.ok(dashes > 0, args.join(' '));
    assert.deepEqual(args.slice(dashes + 1), [':(glob)**/package.json', ':(glob)--output=x']);
    assert.ok(args.includes('-z'), args.join(' '));
  });

  it('finds the map stale when a manifest it records is gone: regression test', async () => {
    const { git } = gitListing([]);
    const read = await manifestFreshness(git)(worktree, recorded);
    assert.deepEqual(read, { kind: 'stale', added: [], removed: ['web/package.json'] });
  });

  it('says why git could not list the manifests: regression test', async () => {
    const git: Git = async () => ({
      code: 128,
      stdout: '',
      stderr: 'fatal: not a git repository\n',
    });
    const read = await manifestFreshness(git)(worktree, recorded);
    assert.deepEqual(read, { kind: 'unread', reason: 'fatal: not a git repository' });
  });
});

describe('worktreeManifests: the manifests of an attempt’s worktree, through its record', () => {
  const nextFolder = suiteFolders('worktree-manifests');
  const recorded: TestMap = {
    derivedFrom: { globs: ['**/package.json'], paths: ['web/package.json'] },
    modules: [web],
  };
  /** The read over a clone at `clone` whose git directory is `common`, and the calls it made. */
  const read = async (tree: { clone: string; common: string }, path: string) => {
    const calls: { cwd: string; args: readonly string[] }[] = [];
    const git: Git = async (cwd, args) => {
      if (args.includes('--git-common-dir')) {
        assert.equal(cwd, tree.clone);
        return { code: 0, stdout: `${tree.common}\n`, stderr: '' };
      }
      calls.push({ cwd, args });
      return { code: 0, stdout: 'web/package.json\0', stderr: '' };
    };
    const clone = (repo: string) => (repo === 'acme/web' ? tree.clone : assert.fail(repo));
    const found = await worktreeManifests(git, clone)({ repo: 'acme/web', path }, recorded);
    return { found, calls };
  };

  it('lists them with git pointed at the worktree’s record under the clone', async () => {
    const tree = recordedTree(nextFolder());
    const { found, calls } = await read(tree, tree.path);
    assert.deepEqual(found, { kind: 'fresh' });
    assert.deepEqual(calls, [
      { cwd: tree.path, args: [...tree.pinned, 'ls-files', '-z', '--', ':(glob)**/package.json'] },
    ]);
  });

  it('stops the listing with the caller’s signal', async () => {
    const tree = recordedTree(nextFolder());
    const { signal } = new AbortController();
    const signals: (AbortSignal | undefined)[] = [];
    const git: Git = async (_cwd, args, options) => {
      if (args.includes('--git-common-dir')) {
        return { code: 0, stdout: `${tree.common}\n`, stderr: '' };
      }
      signals.push(options?.signal);
      return { code: 0, stdout: 'web/package.json\0', stderr: '' };
    };
    const at = { repo: 'acme/web', path: tree.path };
    await worktreeManifests(git, () => tree.clone)(at, recorded, signal);
    assert.deepEqual(signals, [signal]);
  });

  it('says the clone has no record of the worktree, and runs no git in it', async () => {
    const tree = recordedTree(nextFolder());
    const { found, calls } = await read(tree, `${tree.path}-2`);
    assert.ok(found.kind === 'unread', JSON.stringify(found));
    assert.match(found.reason, /has no record of the worktree/);
    assert.deepEqual(calls, []);
  });
});

describe('touchedPaths: what a change did to the map and its manifests (ADR 0282)', () => {
  it('reads the paths in the clone with git diff, every glob after --: regression test', async () => {
    const calls: string[] = [];
    const git: Git = async (cwd, args) => {
      calls.push(`${args.join(' ')} in ${cwd}`);
      return { code: 0, stdout: 'api/package.json\0', stderr: '' };
    };
    const clone = join('/work', 'acme.api', 'clone.git');
    const read = await touchedPaths(git, () => clone)('acme/api', 'a1', 'c3', [
      '.foedrum/test-map.jsonc',
      '**/package.json',
    ]);
    assert.deepEqual(read, { paths: ['api/package.json'] });
    assert.deepEqual(calls, [
      `diff --name-only -z --no-renames a1 c3 -- :(glob).foedrum/test-map.jsonc :(glob)**/package.json in ${clone}`,
    ]);
  });

  it('says why git could not read the change: regression test', async () => {
    const git: Git = async () => ({ code: 128, stdout: '', stderr: 'fatal: bad object c3\n' });
    const read = await touchedPaths(git, () => '/clone')('acme/api', 'a1', 'c3', ['**/x']);
    assert.deepEqual(read, { unread: 'fatal: bad object c3' });
  });
});

describe('reportUnder: a report at or under a report path (ADR 0282)', () => {
  it('reads a report in a folder pattern, and not a sibling whose name starts the same: regression test', () => {
    assert.equal(reportUnder('svc/test/A/TestResults/run.trx', 'svc/test/*/TestResults'), true);
    assert.equal(reportUnder('svc/test/A/TestResults', 'svc/test/*/TestResults'), true);
    assert.equal(reportUnder('svc/test/A/TestResultsOld/run.trx', 'svc/test/*/TestResults'), false);
    assert.equal(reportUnder('svc/test', 'svc/test/*/TestResults'), false);
    assert.equal(reportUnder('web/test-results.xml', 'web/test-results.xml'), true);
    assert.equal(reportUnder('web/test-results.xml.bak', 'web/test-results.xml'), false);
  });
});

describe('refusalCommit: where the start refusal reads the map (ADR 0297)', () => {
  const deadlineAt = '2026-11-02T12:30:00.000Z';
  const [base, moved, tip] = ['a'.repeat(40), 'b'.repeat(40), 'c'.repeat(40)];
  const ordered: Event[] = [
    eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
    recipeChosenBy.label({ batchId: '12-1', recipe: 'nip', reason: 'l' }),
  ];
  const at = (stepId: string, attempt: number) => ({ batchId: '12-1', stepId, attempt });
  const started = (stepId: string, attempt: number, commit: string, repo = 'acme/web'): Event[] => [
    eventBuilders['step.scheduled']({ ...at(stepId, attempt), deadlineAt }),
    eventBuilders['step.started']({
      at: '2026-10-15T12:00:00.000Z',
      ...at(stepId, attempt),
      worktree: {
        repo,
        path: join('/work', `${stepId}-${attempt}`),
        branch: `foedrum/12-1/${stepId}/${attempt}`,
        commit,
      },
    }),
  ];
  const refused = eventBuilders['step.finished']({
    at: '2026-10-15T12:00:00.000Z',
    ...at('gauge', 1),
    outcome: { kind: 'failed', retryable: false, reason: 'needs a test map' },
  });
  const batchOf = (events: Event[]) => {
    const batch = fold([...ordered, ...events]).batches.get('12-1');
    assert.ok(batch !== undefined);
    return batch;
  };

  it('reads where the attempt started while no attempt in the repository succeeded, so a retry reads a map committed after a refusal', () => {
    const batch = batchOf([...started('gauge', 1, base), refused, ...started('gauge', 2, moved)]);
    assert.equal(batch.starts?.['acme/web']?.commit, base);
    assert.equal(refusalCommit(batch, at('gauge', 2), 'acme/web'), moved);
    assert.equal(refusalCommit(batch, at('gauge', 2), 'ACME/web'), moved);
  });

  it('a batch with a succeeded attempt is not refused for a missing map: the red proof and the guard name it', () => {
    const batch = batchOf([
      ...started('gauge', 1, base),
      eventBuilders['step.finished']({
        at: '2026-10-15T12:00:00.000Z',
        ...at('gauge', 1),
        outcome: { kind: 'succeeded', output: null },
      }),
      ...started('red', 1, tip, 'Acme/Web'),
    ]);
    assert.equal(refusalCommit(batch, at('red', 1), 'acme/web'), undefined);
    assert.equal(refusalCommit(batch, at('red', 1), 'ACME/web'), undefined);
  });

  it('reads where the batch started for an attempt with no worktree of its own', () => {
    const batch = batchOf([
      ...started('gauge', 1, base),
      refused,
      eventBuilders['step.scheduled']({ ...at('gauge', 2), deadlineAt, retry: true }),
      eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...at('gauge', 2) }),
    ]);
    assert.equal(refusalCommit(batch, at('gauge', 2), 'acme/web'), base);
  });

  it('reads where the batch started in the repository for an attempt whose worktree is in another', () => {
    const batch = batchOf([
      ...started('gauge', 1, base),
      refused,
      ...started('gauge', 2, moved, 'acme/api'),
    ]);
    assert.equal(refusalCommit(batch, at('gauge', 2), 'acme/web'), base);
  });

  it('reads nothing in a repository the batch has not started in', () => {
    const batch = batchOf([]);
    assert.equal(refusalCommit(batch, at('gauge', 1), 'acme/web'), undefined);
  });
});

describe('startRefusal: a test-first batch with no test map is refused before its first step (ADR 0297)', () => {
  const deadlineAt = '2026-11-02T12:30:00.000Z';
  const [base, moved] = ['a'.repeat(40), 'b'.repeat(40)];
  const ref = { batchId: '12-1', stepId: 'gauge', attempt: 2 };
  const ordered: Event[] = [
    eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
    recipeChosenBy.label({ batchId: '12-1', recipe: 'nip', reason: 'l' }),
  ];
  const started = (attempt: number, commit: string): Event[] => [
    eventBuilders['step.scheduled']({ ...ref, attempt, deadlineAt }),
    eventBuilders['step.started']({
      at: '2026-10-15T12:00:00.000Z',
      ...ref,
      attempt,
      worktree: {
        repo: 'acme/web',
        path: join('/work', `gauge-${attempt}`),
        branch: `foedrum/12-1/gauge/${attempt}`,
        commit,
      },
    }),
  ];
  const brewing = fold([
    ...ordered,
    ...started(1, base),
    eventBuilders['step.finished']({
      at: '2026-10-15T12:00:00.000Z',
      ...ref,
      attempt: 1,
      outcome: { kind: 'failed', retryable: true, reason: 'needs a test map' },
    }),
    ...started(2, moved),
  ]).batches.get('12-1');
  const reads: Array<[string, string]> = [];
  // Every source answers so that the batch is refused; each case changes one.
  const sources = (over: Partial<StartRefusalSources> = {}): StartRefusalSources => ({
    batch: (batchId) => (batchId === '12-1' ? brewing : undefined),
    redProof: (recipe) => (recipe === 'nip' ? 'red' : undefined),
    survey: () => undefined,
    skip: () => undefined,
    repository: (batchId) => (batchId === '12-1' ? 'acme/web' : 'other/repo'),
    keptIn: () => 'repo',
    breweryHasMap: () => false,
    mapAt: async (repo, commit) => {
      reads.push([repo, commit]);
      return { kind: 'none' };
    },
    ...over,
  });
  const refusedIn = needsTestMap('nip', 'acme/web', 'repo');

  it('refuses a batch whose repository has no map where its attempt started, naming the file', async () => {
    reads.length = 0;
    assert.equal(await startRefusal(sources())(ref), refusedIn);
    assert.deepEqual(reads, [['acme/web', moved]]);
    assert.match(refusedIn, /\.foedrum\/test-map\.jsonc/);
  });

  it('refuses nothing for a batch the state does not hold', () => {
    assert.equal(startRefusal(sources())({ ...ref, batchId: '13-1' }), undefined);
  });

  it('refuses nothing for a batch with no recipe yet', () => {
    const unrouted = fold(ordered.slice(0, 1)).batches.get('12-1');
    assert.equal(startRefusal(sources({ batch: () => unrouted }))(ref), undefined);
  });

  it('refuses nothing when the recipe has no red proof', () => {
    assert.equal(startRefusal(sources({ redProof: () => undefined }))(ref), undefined);
  });

  it('refuses nothing when the recipe skips the red proof for the batch', () => {
    const skip = (recipe: string, batch: Batch, stepId: string) =>
      recipe === 'nip' && batch === brewing && stepId === 'red' ? 'when: no' : undefined;
    assert.equal(startRefusal(sources({ skip }))(ref), undefined);
  });

  it('refuses nothing when the batch names no repository: the driver fails the attempt', () => {
    const repository = () => {
      throw new Error('batch 12-1 names no repository, and the Brewery has 2');
    };
    assert.equal(startRefusal(sources({ repository }))(ref), undefined);
  });

  it('refuses at once a batch whose Brewery keeps the map and has none, reading nothing', () => {
    reads.length = 0;
    const refusal = startRefusal(sources({ keptIn: () => 'brewery' }))(ref);
    assert.equal(refusal, needsTestMap('nip', 'acme/web', 'brewery'));
    assert.deepEqual(reads, []);
  });

  it('refuses nothing when the Brewery keeps a map of the repository, even with no survey', () => {
    reads.length = 0;
    const breweryHasMap = (repo: string) => repo === 'acme/web';
    assert.equal(startRefusal(sources({ keptIn: () => 'brewery', breweryHasMap }))(ref), undefined);
    assert.deepEqual(reads, []);
  });

  it('still refuses a surveying batch whose Brewery keeps the map and has none', () => {
    const refusal = startRefusal(sources({ keptIn: () => 'brewery', survey: () => 'survey' }))(ref);
    assert.equal(refusal, needsTestMap('nip', 'acme/web', 'brewery'));
  });

  it('refuses nothing when the recipe runs a survey that proposes the map', () => {
    reads.length = 0;
    const survey = (recipe: string) => (recipe === 'nip' ? 'survey' : undefined);
    assert.equal(startRefusal(sources({ survey }))(ref), undefined);
    assert.deepEqual(reads, []);
  });

  it('refuses a batch whose recipe skips its survey', async () => {
    const skip = (_recipe: string, _batch: Batch, stepId: string) =>
      stepId === 'survey' ? 'when: no' : undefined;
    const refusal = startRefusal(sources({ survey: () => 'survey', skip }))(ref);
    assert.equal(await refusal, refusedIn);
  });

  it('refuses nothing when there is no commit to read the map at', () => {
    reads.length = 0;
    const unstarted = fold(ordered).batches.get('12-1');
    assert.equal(startRefusal(sources({ batch: () => unstarted }))(ref), undefined);
    assert.deepEqual(reads, []);
  });

  it('refuses nothing when the map is there', async () => {
    const mapAt = async (): Promise<MapRead> => readTestMap(example);
    assert.equal(await startRefusal(sources({ mapAt }))(ref), undefined);
  });

  it('lets a map that cannot be read past, for the red proof to name', async () => {
    const mapAt = async (): Promise<MapRead> => ({ kind: 'unreadable', reason: 'not JSONC' });
    assert.equal(await startRefusal(sources({ mapAt }))(ref), undefined);
  });
});
