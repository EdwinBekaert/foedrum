// `foedrum doctor` names the house-yeast rule files an attempt refuses (#2202): the Brewery's read
// from its folder, a repository's with git in its clone at `origin/<base>`, through the wiring
// main.ts runs (doctorFromCheckout). git answers as `git ls-tree -z` and `git cat-file --batch`
// print (test/fixtures/git/commit-reads/); no process starts.

import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { diagnose, formatDiagnosis } from '../../src/cli/doctor.ts';
import { doctorFromCheckout } from '../../src/cli/doctor-main.ts';
import { MAX_INPUT_BYTES } from '../../src/engine/recipe-files.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { breweryConfig, repositoryConfig } from '../helpers/brewery-config.ts';
import { linux } from '../helpers/doctor-facts.ts';
import { ruleText } from '../helpers/rule-file.ts';
import { WHY } from '../helpers/rule-why.ts';
import { makeTempDir } from '../helpers/temp-dir.ts';

const root = join(import.meta.dirname, '..', '..');
const tip = 'f'.repeat(40);

/** A rule file with `fields` over a valid rule's: the schema refuses it where they break it. */
const ruleWith = (id: string, fields: Record<string, unknown>): string =>
  `---\n${JSON.stringify({
    id,
    scope: {},
    kind: 'semantic',
    source: 'a review',
    ...WHY,
    created: '2026-01-01',
    status: 'active',
    ...fields,
  })}\n---\nEvery wait has a deadline.\n`;

/** A rule file of the id `id` whose `because` has a line break. */
const brokenWhy = (id: string) => ruleWith(id, { because: 'A wait\nnever ends.' });
/** A rule file of the id `id` whose `because` is one character too long. */
const longWhy = (id: string) => ruleWith(id, { because: 'x'.repeat(301) });

const LINE_BREAK = 'Must be one line, and not empty';
const TOO_LONG = 'expected string to have <=300 characters';
/** Every control character but the line feed, and the Unicode line and paragraph separators. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: finding control characters is its job
const RAW = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]/;

interface Answer {
  exitCode: number;
  stdout: string;
  stderr: string;
}
const answered = (stdout: string): Answer => ({ exitCode: 0, stdout, stderr: '' });
const failed = (stderr: string): Answer => ({ exitCode: 128, stdout: '', stderr });

/** What git answers in one clone. */
type Clone = (args: readonly string[], stdin: string) => Answer;

/**
 * A clone whose `origin/<base>` is `tip`, with `rules` in `.foedrum/house-yeast/` there by file
 * name and nothing else.
 */
const cloneWith = (rules: Record<string, string> = {}, base = 'main'): Clone => {
  const files = Object.entries(rules).map(([name, text], at) => ({
    path: `.foedrum/house-yeast/${name}`,
    blob: String(at + 1).repeat(40),
    text,
  }));
  return (args, stdin) => {
    const ref = `origin/${base}`;
    if (args.includes('rev-parse')) {
      return args.some((arg) => arg === ref || arg.startsWith(`${ref}^`))
        ? answered(`${tip}\n`)
        : failed('fatal: Needed a single revision\n');
    }
    if (args.includes('ls-tree')) {
      const rulesListed =
        args.some((arg) => arg.startsWith('.foedrum/house-yeast')) &&
        (args.includes(tip) || args.includes(ref));
      return answered(
        rulesListed ? files.map(({ path, blob }) => `100644 blob ${blob}\t${path}\0`).join('') : '',
      );
    }
    if (args.includes('cat-file') && args.includes('--batch')) {
      return answered(
        stdin
          .split('\n')
          .filter((line) => line !== '')
          .map((blob) => {
            const text = files.find((file) => file.blob === blob)?.text ?? '';
            return `${blob} blob ${Buffer.byteLength(text)}\n${text}\n`;
          })
          .join(''),
      );
    }
    return answered('');
  };
};

/** `clone` with every `command` of it failing with `stderr`. */
const failing =
  (clone: Clone, command: string, stderr: string): Clone =>
  (args, stdin) =>
    args.includes(command) ? failed(stderr) : clone(args, stdin);

/** A clone that answers the listing and the blobs with what git printed, once recorded. */
const recorded = (): Clone => {
  const { calls } = JSON.parse(
    readFileSync(join(root, 'test', 'fixtures', 'git', 'commit-reads', 'house-yeast.json'), 'utf8'),
  ) as { calls: { args: string[]; stdout: string }[] };
  const printed = (command: string): string =>
    calls.find(({ args }) => args[0] === command)?.stdout ?? assert.fail(`no ${command} recorded`);
  const other = cloneWith();
  return (args, stdin) => {
    if (args.includes('cat-file') && args.includes('--batch')) return answered(printed('cat-file'));
    if (args.includes('ls-tree') && args.some((arg) => arg.startsWith('.foedrum/house-yeast'))) {
      return answered(printed('ls-tree'));
    }
    return other(args, stdin);
  };
};

interface Brewed {
  /** Each repository of foedrum.jsonc, by name: its fields there, and its clone's answers. */
  repositories?: Record<string, { fields?: Record<string, unknown>; clone: Clone }>;
  /** The Brewery's files, by path from its root; a folder where the content is null. */
  files?: Record<string, string | Uint8Array | null>;
}

const temps: ReturnType<typeof makeTempDir>[] = [];

/** A throwaway Brewery, and doctor run on it: the facts, the diagnosis and the printed report. */
const brewery = ({ repositories = {}, files = {} }: Brewed) => {
  const dir = makeTempDir('doctor-house-yeast');
  temps.push(dir);
  const write = (path: string, content: string | Uint8Array | null) => {
    const at = join(dir.path, ...path.split('/'));
    mkdirSync(content === null ? at : dirname(at), { recursive: true });
    if (content !== null) writeFileSync(at, content);
  };
  const clones = new Map<string, Clone>();
  const places: Record<string, string> = {};
  for (const [repo, { clone }] of Object.entries(repositories)) {
    const path = join(dir.path, 'clones', ...repo.split('/'));
    mkdirSync(path, { recursive: true });
    places[repo] = path;
    clones.set(path, clone);
  }
  write(
    'foedrum.jsonc',
    JSON.stringify(
      breweryConfig({
        brewery: 'acme/brewery',
        users: ['ann'],
        repositories: Object.fromEntries(
          Object.entries(repositories).map(([repo, { fields }]) => [
            repo,
            repositoryConfig(fields),
          ]),
        ),
      }),
    ),
  );
  write('.foedrum/local.jsonc', JSON.stringify({ clones: places }));
  for (const [path, content] of Object.entries(files)) write(path, content);

  const exec: ExecProcess = async (file, args, options) => {
    const clone = file === 'git' ? clones.get(options?.cwd ?? '') : undefined;
    const said =
      clone?.(args, String(options?.stdin ?? '')) ??
      answered(args[0] === 'auth' ? 'github.com\n  ✓ Logged in to github.com\n' : '1.0.0\n');
    return { ...said, output: `${said.stdout}${said.stderr}` };
  };
  const doctor = async () => {
    const facts = await doctorFromCheckout(dir.path, {
      exec,
      resolve: (name) => `/usr/bin/${name}`,
      // Never the user's own list.
      denylist: () => ({ kind: 'none', path: '/made-up/denylist.txt' }),
    });
    const diagnosis = diagnose(facts);
    return { facts, diagnosis, report: formatDiagnosis(diagnosis) };
  };
  return { doctor, write };
};

const linesWith = (report: string, text: string): string[] =>
  report.split('\n').filter((line) => line.includes(text));

/** The one line of the report that names `path`. */
const lineNaming = (report: string, path: string): string => {
  const lines = linesWith(report, path);
  assert.equal(lines.length, 1, `not one line names ${path}:\n${report}`);
  return lines[0] ?? '';
};

/** The one line that says the house-yeast rules of `repo` were not read. */
const unreadLine = (report: string, repo: string): string => {
  const lines = report
    .split('\n')
    .filter(
      (line) =>
        line.includes(repo) &&
        /house-yeast/.test(line) &&
        /not read|unread|could not be read|cannot be read/i.test(line),
    );
  assert.equal(lines.length, 1, `not one line says the rules of ${repo} were not read:\n${report}`);
  return lines[0] ?? '';
};

describe('foedrum doctor: the house-yeast rule files that are refused (#2202)', () => {
  after(() => {
    for (const dir of temps.splice(0)) dir.remove();
  });

  it('names a Brewery rule file whose because has a line break, by its path and with the reason', async () => {
    const { doctor } = brewery({
      files: { 'house-yeast/broken-why.md': brokenWhy('broken-why') },
    });
    const { report } = await doctor();
    const line = lineNaming(report, 'house-yeast/broken-why.md');
    assert.ok(line.includes(LINE_BREAK), line);
    assert.match(line, /because/);
  });

  it("names a repository's rule file whose because is over 300 characters, by repository and path, read at its base", async () => {
    const { doctor } = brewery({
      repositories: {
        'acme/lib': {
          fields: { base: 'develop' },
          clone: cloneWith({ 'long-why.md': longWhy('long-why') }, 'develop'),
        },
      },
    });
    const { report } = await doctor();
    const line = lineNaming(report, '.foedrum/house-yeast/long-why.md');
    assert.match(line, /acme\/lib/);
    assert.ok(line.includes(TOO_LONG), line);
    assert.match(line, /because/);
  });

  it('names an invalid rule file of each layer in one report', async () => {
    const { doctor } = brewery({
      repositories: {
        'acme/lib': { clone: cloneWith({ 'long-why.md': longWhy('long-why') }) },
      },
      files: { 'house-yeast/broken-why.md': brokenWhy('broken-why') },
    });
    const { report } = await doctor();
    assert.ok(lineNaming(report, 'house-yeast/broken-why.md').includes(LINE_BREAK), report);
    assert.ok(lineNaming(report, '.foedrum/house-yeast/long-why.md').includes(TOO_LONG), report);
  });

  it('names the invalid file of a repository whose rules the Brewery keeps, under its folder', async () => {
    const { doctor } = brewery({
      repositories: {
        'acme/lib': { fields: { houseYeast: 'brewery' }, clone: cloneWith() },
      },
      files: { 'house-yeast/acme/lib/long-why.md': longWhy('long-why') },
    });
    const { report } = await doctor();
    const line = lineNaming(report, 'house-yeast/acme/lib/long-why.md');
    assert.ok(line.includes(TOO_LONG), line);
  });

  it('names the files git listed that are refused, one that is not UTF-8 with why', async () => {
    const { doctor } = brewery({ repositories: { 'acme/lib': { clone: recorded() } } });
    const { report } = await doctor();
    assert.match(lineNaming(report, '.foedrum/house-yeast/accents.md'), /it is not UTF-8 text/);
    // The recorded rule says no `because`.
    assert.match(lineNaming(report, '.foedrum/house-yeast/waits.md'), /because/);
    // A link, a folder and a file that is no Markdown are no rule files.
    assert.doesNotMatch(report, /link\.md|folder\.md|notes\.txt/);
  });

  it('names a Brewery rule file that cannot be read, with why', async () => {
    // A folder of a rule file's name: reading it fails.
    const { doctor } = brewery({ files: { 'house-yeast/folder.md': null } });
    const { report } = await doctor();
    assert.match(lineNaming(report, 'house-yeast/folder.md'), /EISDIR/);
  });

  it('names a Brewery rule file that is not UTF-8, with why', async () => {
    const bytes = Buffer.concat([Buffer.from(ruleText('accents', 'Caf')), Buffer.from([0xe9])]);
    const { doctor } = brewery({ files: { 'house-yeast/accents.md': bytes } });
    const { report } = await doctor();
    assert.match(lineNaming(report, 'house-yeast/accents.md'), /it is not UTF-8 text/);
  });

  it("says a repository's rules were not read when git cannot list them, and prints the rest", async () => {
    const { doctor } = brewery({
      repositories: {
        'acme/app': { clone: cloneWith({ 'long-why.md': longWhy('long-why') }) },
        'acme/lib': {
          clone: failing(cloneWith(), 'ls-tree', 'fatal: not a tree object\n'),
        },
      },
      files: { 'house-yeast/broken-why.md': brokenWhy('broken-why') },
    });
    const { report } = await doctor();
    assert.match(unreadLine(report, 'acme/lib'), /not a tree object/);
    lineNaming(report, '.foedrum/house-yeast/long-why.md');
    lineNaming(report, 'house-yeast/broken-why.md');
    assert.match(report, /^Isolation: /m);
  });

  it("says a repository's rules were not read when its clone has no base", async () => {
    const { doctor } = brewery({
      // The clone holds `origin/main` alone.
      repositories: { 'acme/lib': { fields: { base: 'develop' }, clone: cloneWith() } },
    });
    const { report } = await doctor();
    assert.match(unreadLine(report, 'acme/lib'), /develop/);
  });

  it("says a repository's rules were not read when they are larger than one input", async () => {
    const huge = ruleText('huge', 'x'.repeat(MAX_INPUT_BYTES));
    const { doctor } = brewery({
      repositories: { 'acme/lib': { clone: cloneWith({ 'huge.md': huge }) } },
    });
    const { report } = await doctor();
    assert.match(unreadLine(report, 'acme/lib'), /larger than/);
  });

  it('lists an invalid rule file as an optional problem, and stays ok with nothing required missing', async () => {
    const { doctor } = brewery({
      // A foedrum.jsonc with no repository is a required problem of its own.
      repositories: { 'acme/lib': { clone: cloneWith() } },
      files: { 'house-yeast/broken-why.md': brokenWhy('broken-why') },
    });
    const { facts } = await doctor();
    // A machine with every tool, whatever this one has.
    const diagnosis = diagnose({ ...facts, ...linux() });
    assert.deepEqual(
      diagnosis.problems
        .filter(({ what, fix }) => `${what}: ${fix}`.includes('house-yeast/broken-why.md'))
        .map(({ required }) => required),
      [false],
    );
    assert.deepEqual(
      diagnosis.problems.filter(({ required }) => required),
      [],
    );
    assert.equal(diagnosis.ok, true);
  });

  it('adds no line for valid rule files of both layers', async () => {
    const rules: Record<string, string> = {};
    const { doctor, write } = brewery({
      repositories: {
        'acme/lib': { clone: (args, stdin) => cloneWith(rules)(args, stdin) },
        'acme/kept': { fields: { houseYeast: 'brewery' }, clone: cloneWith() },
      },
    });
    const without = (await doctor()).report;
    rules['waits.md'] = ruleText('waits', 'Every wait has a deadline.');
    write('house-yeast/names.md', ruleText('names', 'Name things plainly.'));
    write('house-yeast/acme/kept/keys.md', ruleText('keys', 'A key part has a second value.'));
    assert.equal((await doctor()).report, without);
  });

  it('adds no house-yeast line for a Brewery and a repository with no rule file', async () => {
    const { doctor } = brewery({ repositories: { 'acme/lib': { clone: cloneWith() } } });
    const { report } = await doctor();
    assert.match(report, /^Isolation: /m);
    assert.doesNotMatch(report, /house-yeast|house yeast/i);
  });

  it('prints a control character and a line break of a refusal reason escaped, on one line', async () => {
    // The schema's refusal quotes the unknown key, which the rule file's writer chose.
    const key = 'x\u001b[2J\ry\u2028z\nForged: Foedrum has everything it needs.';
    const { doctor } = brewery({
      files: { 'house-yeast/odd-key.md': ruleWith('odd-key', { [key]: 1 }) },
    });
    const { report } = await doctor();
    assert.doesNotMatch(report, RAW);
    const line = lineNaming(report, 'house-yeast/odd-key.md');
    for (const part of ['\\u001b', '\\u000d', '\\u2028', 'Forged']) {
      assert.ok(line.includes(part), `${part}: ${line}`);
    }
  });

  it("prints a control character of a repository's rule file path escaped", async () => {
    const { doctor } = brewery({
      repositories: { 'acme/lib': { clone: cloneWith({ 'x\u001b]52;c\u0007.md': 'no rule' }) } },
    });
    const { report } = await doctor();
    assert.doesNotMatch(report, RAW);
    lineNaming(report, '.foedrum/house-yeast/x\\u001b]52;c\\u0007.md');
  });

  it("prints a control character of why git could not list a repository's rules escaped", async () => {
    const { doctor } = brewery({
      repositories: {
        'acme/lib': {
          clone: failing(cloneWith(), 'ls-tree', 'fatal: \u001b[2Jbad\u2028tree\n'),
        },
      },
    });
    const { report } = await doctor();
    assert.doesNotMatch(report, RAW);
    assert.match(unreadLine(report, 'acme/lib'), /\\u001b\[2Jbad\\u2028tree/);
  });
});

describe('the house-yeast rule files doctor names, in the docs and the decision record (#2202)', () => {
  const docs = join(root, 'docs');
  const read = (...path: string[]) => readFileSync(join(docs, ...path), 'utf8');

  it('says on the isolation page that doctor names invalid house-yeast rule files', () => {
    const lines = read('design', 'platform', 'isolation.md').split('\n');
    assert.ok(
      lines.some(
        (line) => /\b(names|lists)\b/.test(line) && /invalid house-yeast rule files?/i.test(line),
      ),
      'no line says doctor names an invalid house-yeast rule file',
    );
  });

  it('has a new ADR 2202a that amends 2194f on doctor naming such a file, and says what a Brewery does by hand', () => {
    const name = readdirSync(join(docs, 'adr')).find((file) => file.startsWith('2202a-'));
    assert.ok(name !== undefined, 'no docs/adr/2202a-*.md');
    const text = read('adr', name);
    assert.match(text, /^# 2202a\. \S/m);
    const status = text.split('\n').find((line) => line.startsWith('Date: ')) ?? '';
    assert.match(status, /· Status: .*Amends \[2194f\]\(2194f-[^)]+\.md\)/);
    assert.match(text, /`foedrum doctor` (names|lists)/);
    assert.match(text, /by hand/i);
  });

  it('leaves the decision text of ADR 2194f as it was: regression test', () => {
    const text = read('adr', '2194f-why-a-rule-exists-is-one-line-of-at-most-300-characters.md');
    assert.match(text, /^ {2}`foedrum doctor` names no such file\.$/m);
  });
});
