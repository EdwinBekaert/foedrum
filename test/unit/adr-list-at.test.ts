// The decision records list of a change, read from git in the clone (#2056): what the reader asks
// git for, how it reads a folder larger than one git call may print, a repository without
// docs/adr/, the records a change adds, and a failed read. git is a fake that answers as git does;
// the design-conformance lens's text is checked here too, since it tells the Taster what to do with
// the list.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { adrListReader } from '../../src/brewers/adr-list-at.ts';
import { diffArgs } from '../../src/checks/adr-list.ts';
import { FOEDRUM_DEFAULTS } from '../../src/engine/brewery-files.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';
import {
  colouredDiff,
  indexed,
  mustRead,
  record,
  recordName,
  recordPath,
  written,
} from '../helpers/adr-list.ts';

const since = 'a'.repeat(40);
const head = 'b'.repeat(40);
const repo = 'acme/api';
const MIB = 1024 * 1024;
/** The cap of the runner's output when a call gives none. */
const RUNNER_CAP = 4 * MIB;

interface Stored {
  path: string;
  text: string;
}

interface World {
  /** The files of each commit, by the commit's id. */
  trees: Record<string, readonly Stored[]>;
  /** The paths the change touches. */
  changed?: readonly string[];
  /** What `git diff --color=always` prints. */
  diff?: string;
  /** A call whose arguments this accepts fails, as git fails on a bad object. */
  failing?: (args: readonly string[]) => boolean;
}

interface Call {
  cwd: string;
  args: readonly string[];
}

const ok = (stdout: string): GitResult => ({ code: 0, stdout, stderr: '' });
const failed: GitResult = { code: 128, stdout: '', stderr: 'fatal: bad object' };

/** The blob id of the `n`th stored file, built at run time. */
const blobOf = (n: number): string => n.toString(16).padStart(40, '0');

/** Where the git command of a call is, past the `-c key=value` settings in front of it. */
const commandAt = (args: readonly string[]): number => {
  let at = 0;
  while (args[at] === '-c') at += 2;
  return at;
};

const commandOf = (args: readonly string[]): string => args[commandAt(args)] ?? '';

/**
 * A git that holds `world` and answers as git does: `ls-tree` of a commit by a path, the blobs
 * printed from the ids on stdin, one file of a commit, and the names or the coloured text of a
 * diff; and that is killed, with its reason on stderr, when what it would print passes the call's
 * `maxOutputBytes` (the runner's default when a call gives none). Any other command fails.
 */
const fakeGit = (world: World, calls: Call[]): Git => {
  const everything = Object.values(world.trees).flat();
  const idOf = (file: Stored) => blobOf(everything.indexOf(file));
  const byId = (id: string) => everything.find((file) => idOf(file) === id);
  return async (cwd, args, options) => {
    calls.push({ cwd, args });
    if (world.failing?.(args) === true) return failed;
    const cap = options?.maxOutputBytes ?? RUNNER_CAP;
    const answer = (stdout: string): GitResult =>
      Buffer.byteLength(stdout) > cap
        ? {
            code: null,
            stdout: '',
            stderr: `git wrote more than ${cap} bytes of output`,
            killed: 'too-much-output',
          }
        : ok(stdout);
    const command = commandOf(args);
    const rest = args.slice(commandAt(args) + 1);
    if (command === 'ls-tree') {
      const tree = rest.map((arg) => world.trees[arg]).find((found) => found !== undefined);
      if (tree === undefined) return failed;
      const folder = rest.includes('--') ? (rest[rest.indexOf('--') + 1] ?? '') : '';
      const end = rest.includes('-z') ? '\0' : '\n';
      const long = rest.includes('-l') || rest.includes('--long');
      const namesOnly = rest.includes('--name-only') || rest.includes('--format=%(path)');
      return answer(
        tree
          .filter(({ path }) => path.startsWith(folder))
          .map((file) => {
            if (namesOnly) return `${file.path}${end}`;
            const size = long ? ` ${String(Buffer.byteLength(file.text)).padStart(7)}` : '';
            return `100644 blob ${idOf(file)}${size}\t${file.path}${end}`;
          })
          .join(''),
      );
    }
    if (command === 'cat-file') {
      const ids = (options?.stdin ?? '').split('\n').filter((id) => id !== '');
      if (rest[0] === '--batch-check') {
        return answer(
          ids.map((id) => `${id} blob ${Buffer.byteLength(byId(id)?.text ?? '')}\n`).join(''),
        );
      }
      if (rest[0] === '--batch') {
        return answer(
          ids
            .map((id) => {
              const text = byId(id)?.text ?? '';
              return `${id} blob ${Buffer.byteLength(text)}\n${text}\n`;
            })
            .join(''),
        );
      }
      const id = rest.at(-1) ?? '';
      return byId(id) === undefined ? failed : answer(byId(id)?.text ?? '');
    }
    if (command === 'show') {
      const [rev = '', path = ''] = (rest[0] ?? '').split(':');
      const file = world.trees[rev]?.find((stored) => stored.path === path);
      return file === undefined ? failed : answer(file.text);
    }
    if (command === 'diff' && rest.includes('--name-only')) {
      const end = rest.includes('-z') ? '\0' : '\n';
      return answer((world.changed ?? []).map((path) => `${path}${end}`).join(''));
    }
    if (command === 'diff' && rest.includes('--color=always')) return answer(world.diff ?? '');
    return failed;
  };
};

const read = (world: World, calls: Call[] = []): Promise<string> =>
  adrListReader({ git: fakeGit(world, calls), clone: (name) => join('/clones', name) })(
    repo,
    since,
    head,
  );

const stored = (id: string, more: Parameters<typeof record>[1] = {}): Stored => ({
  path: `docs/adr/${recordName(id)}`,
  text: record(id, more).text,
});

describe('the decision records list of a change, read from git', () => {
  it('lists every record of a folder larger than one git call may print, by reading it in parts', async () => {
    // About 5 MB of records against the runner's 4 MiB: a read of the whole folder in one call is killed.
    const padding = Array.from({ length: 4000 }, () => 'padding words only here '.repeat(4)).join(
      '\n',
    );
    const ids = Array.from({ length: 12 }, (_, at) => String(at + 1).padStart(4, '0'));
    const files = ids.map((id) =>
      stored(id, { body: `\`src/first-${id}.ts\` and \`src/second-${id}.ts\`\n\n${padding}` }),
    );
    const total = files.reduce((bytes, { text }) => bytes + Buffer.byteLength(text), 0);
    assert.ok(total > RUNNER_CAP, `${total} bytes`);
    const out = await read({
      trees: { [since]: files, [head]: files },
      changed: ids.flatMap((id) => [`src/first-${id}.ts`, `src/second-${id}.ts`]),
      diff: colouredDiff(),
    });
    assert.deepEqual(indexed(out), ids);
  });

  it('gives a repository without docs/adr/ the line that says so, no record to read and no failure', async () => {
    const out = await read({
      trees: { [since]: [{ path: 'README.md', text: '# Readme\n' }], [head]: [] },
      changed: ['src/a.ts'],
      diff: colouredDiff(),
    });
    assert.match(out, /No decision records in docs\/adr\//);
    assert.deepEqual(mustRead(out), []);
    assert.deepEqual(indexed(out), []);
  });

  it('reads a record the change adds at its head, so that it supersedes an older one the index would list', async () => {
    const body = '`src/alpha.ts` and `src/beta.ts`';
    const older = stored('0001', { body });
    const added = stored('0002', {
      status: `Accepted · Supersedes [0001](${recordName('0001')})`,
    });
    const out = await read({
      trees: { [since]: [older], [head]: [older, added] },
      changed: ['src/alpha.ts', 'src/beta.ts', recordPath('0002')],
      diff: colouredDiff(),
    });
    assert.deepEqual(mustRead(out), [recordPath('0002')]);
    assert.deepEqual(indexed(out), []);
  });

  it('takes the records a written line of the coloured diff names into Must read', async () => {
    const out = await read({
      trees: { [since]: [stored('0001')], [head]: [stored('0001')] },
      changed: ['src/a.ts'],
      diff: colouredDiff(written('// see ADR 0001')),
    });
    assert.deepEqual(mustRead(out), [recordPath('0001')]);
  });

  it("asks git for the diff the core reads: its fixed colours and the change's two commits", async () => {
    const calls: Call[] = [];
    await read({ trees: { [since]: [], [head]: [] }, diff: colouredDiff() }, calls);
    const coloured = calls.find(({ args }) => args.includes('--color=always'));
    assert.ok(coloured !== undefined, JSON.stringify(calls));
    for (const arg of diffArgs('range').slice(0, -1)) {
      assert.ok(coloured.args.includes(arg), `${arg} is missing from ${coloured.args.join(' ')}`);
    }
    const asked = coloured.args.join(' ');
    assert.ok(asked.includes(since) && asked.includes(head), asked);
  });

  it("reads everything in the repository's own clone", async () => {
    const calls: Call[] = [];
    await read({ trees: { [since]: [stored('0001')], [head]: [stored('0001')] } }, calls);
    assert.ok(calls.length > 0);
    assert.deepEqual([...new Set(calls.map(({ cwd }) => cwd))], [join('/clones', repo)]);
  });

  for (const command of [['ls-tree'], ['cat-file', 'show'], ['diff']]) {
    it(`fails, naming the repository, when git fails on ${command.join(' or ')}`, async () => {
      await assert.rejects(
        read({
          trees: { [since]: [stored('0001')], [head]: [stored('0001')] },
          changed: ['src/a.ts'],
          diff: colouredDiff(),
          failing: (args) => command.includes(commandOf(args)),
        }),
        (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.match(error.message, /acme\/api/);
          assert.doesNotMatch(error.message, /not implemented/);
          return true;
        },
      );
    });
  }
});

describe('what the decision records reader leaves out and what it refuses', () => {
  it('reads only the record files of the folder, so a file that is no record is never asked for', async () => {
    // Its bytes are not text: a read of it would fail the whole list.
    const notes = { path: 'docs/adr/README.md', text: 'table \uFFFD' };
    const out = await read({
      trees: { [since]: [stored('0001'), notes], [head]: [stored('0001'), notes] },
      changed: [recordPath('0001')],
      diff: colouredDiff(),
    });
    assert.deepEqual(mustRead(out), [recordPath('0001')]);
  });

  it('fails, naming the repository and the record, when a record is not UTF-8 text', async () => {
    const broken = { ...stored('0001'), text: `${stored('0001').text}\uFFFD` };
    await assert.rejects(
      read({ trees: { [since]: [broken], [head]: [broken] }, diff: colouredDiff() }),
      /the decision records of acme\/api were not read: docs\/adr\/0001-.*\.md: it is not UTF-8 text/s,
    );
  });

  it('goes on past a coloured diff that git is stopped for printing, and lists the records the changed paths name', async () => {
    const added = stored('0002');
    const out = await read({
      trees: { [since]: [stored('0001')], [head]: [stored('0001'), added] },
      changed: [recordPath('0002')],
      diff: 'x'.repeat(9 * MIB),
    });
    assert.deepEqual(mustRead(out), [recordPath('0002')]);
  });
});

describe('the design-conformance lens, with a decision records list among its inputs', () => {
  const lens = readFileSync(
    join(FOEDRUM_DEFAULTS, 'lenses', 'diff', 'design-conformance.md'),
    'utf8',
  );
  const lines = lens.split('\n');
  const bulletOf = (start: string) => lines.find((line) => line.includes(start)) ?? '';

  it('tells the Taster to read every Must read record and open more from the Index', () => {
    const reading = lines.filter((line) => !line.includes('Rules read:')).join('\n');
    assert.match(reading, /Must read/);
    assert.match(reading, /\bIndex\b/);
  });

  it('has `Rules read:` name every record read, the Must read ones and the Index picks', () => {
    assert.ok(
      lines.some(
        (line) => line.includes('Rules read:') && /Must read/.test(line) && /\bindex\b/i.test(line),
      ),
    );
  });

  it('keeps the line for a repository without rules: regression test', () => {
    assert.match(
      bulletOf('A repository with none of these'),
      /the failed read of its instruction file is no finding and no failure/,
    );
  });
});
