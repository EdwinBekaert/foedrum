// scripts/adr-list.ts: the git calls it makes and what it prints, with git answered by a fake.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { run } from '../../scripts/adr-list.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';
import {
  colouredDiff,
  indexed,
  mustRead,
  record,
  recordName,
  recordPath,
  section,
  written,
} from '../helpers/adr-list.ts';

const base = 'c'.repeat(40);
const root = '/checkout';
const range = new RegExp(String.raw`${base}( |\.\.\.?)HEAD`);

const records = [
  record('0007'),
  { name: recordName('0008'), text: '# 0008. Broken\n' },
  record('0009', { body: 'It is about `src/alpha.ts` and `src/beta.ts`.' }),
];
const changed = ['src/alpha.ts', 'src/beta.ts'];

interface Call {
  cwd: string;
  args: string[];
}

// git's subcommand: the first argument after its own options.
const commandOf = (args: readonly string[]): string => {
  let at = 0;
  while (args[at]?.startsWith('-')) at += args[at] === '-c' ? 2 : 1;
  return args[at] ?? '';
};

const answered = (stdout: string): GitResult => ({ code: 0, stdout, stderr: '' });

// The kind of call: the subcommand, with the two diffs told apart.
const kindOf = (args: readonly string[]): string =>
  args.includes('--name-only') ? `${commandOf(args)} --name-only` : commandOf(args);

// Answers `ls-tree` and `show` with the records at the base, and both diffs.
const fakeGit =
  (calls: Call[], failing?: string): Git =>
  async (cwd, args) => {
    calls.push({ cwd, args: [...args] });
    const command = commandOf(args);
    const separator = args.includes('-z') ? '\0' : '\n';
    const joined = (names: string[]) => names.map((name) => `${name}${separator}`).join('');
    if (kindOf(args) === failing) {
      return { code: 128, stdout: '', stderr: 'fatal: bad object\n' };
    }
    if (command === 'ls-tree') {
      const bare = args.some((arg) => arg.startsWith(`${base}:docs/adr`));
      const names = ['README.md', ...records.map(({ name }) => name)];
      return answered(joined(bare ? names : names.map((name) => `docs/adr/${name}`)));
    }
    if (command === 'show') {
      const file = records.find(({ name }) => args.at(-1) === `${base}:docs/adr/${name}`);
      if (file !== undefined) return answered(file.text);
    }
    if (command === 'diff') {
      return answered(
        args.includes('--name-only') ? joined(changed) : colouredDiff(written('// ADR 0007')),
      );
    }
    return { code: 1, stdout: '', stderr: `fatal: the fake has no answer for ${args.join(' ')}\n` };
  };

const command = async (argv: string[], failing?: string) => {
  const calls: Call[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, {
    git: fakeGit(calls, failing),
    root,
    out: (text) => out.push(text),
    err: (text) => err.push(text),
  });
  return { code, calls, out: out.join(''), err: err.join('') };
};

describe('node scripts/adr-list.ts', () => {
  it('prints what to read, the index and the refused records, from git in the checkout', async () => {
    const { code, calls, out, err } = await command([base]);
    assert.deepEqual({ code, err }, { code: 0, err: '' });
    assert.deepEqual(mustRead(out), [recordPath('0007')]);
    assert.deepEqual(indexed(out), ['0009']);
    assert.match(section(out, 'Could not read').join('\n'), /0008-record\.md:3: /);
    assert.deepEqual([...new Set(calls.map((call) => call.cwd))], [root]);
  });

  it('asks git for the diff from the base with fixed colours for written and moved lines', async () => {
    const { calls } = await command([base]);
    const [diff, ...more] = calls.filter(({ args }) => kindOf(args) === 'diff');
    assert.deepEqual(more, []);
    const args = diff?.args ?? [];
    const settings = args.filter((_, at) => args[at - 1] === '-c');
    for (const setting of [
      'color.diff.new=green',
      'color.diff.newMoved=bold cyan',
      'color.diff.newMovedAlternative=bold yellow',
    ]) {
      assert.ok(settings.includes(setting), `no -c ${setting} in: ${args.join(' ')}`);
    }
    for (const flag of ['--color=always', '--no-ext-diff', '--no-textconv']) {
      assert.ok(args.includes(flag), `no ${flag} in: ${args.join(' ')}`);
    }
    // blocks, the mode the mutants step reads too, paints moved lines with the colours fixed above.
    assert.ok(
      args.includes('--color-moved=blocks'),
      `no --color-moved=blocks in: ${args.join(' ')}`,
    );
    assert.match(args.join(' '), range);
  });

  it('asks git for the names of the files changed from the base to HEAD', async () => {
    const { calls } = await command([base]);
    const [names, ...more] = calls.filter(({ args }) => kindOf(args) === 'diff --name-only');
    assert.deepEqual(more, []);
    assert.match(names?.args.join(' ') ?? '', range);
  });

  it('exits 2 with the reason and asks git nothing, for a base that is no commit id', async () => {
    const { code, calls, out, err } = await command(['main']);
    assert.deepEqual({ code, calls, out }, { code: 2, calls: [], out: '' });
    assert.match(err, /full commit id/);
  });

  for (const [what, failing] of [
    ['listing the records', 'ls-tree'],
    ['reading a record', 'show'],
    ['listing the changed files', 'diff --name-only'],
    ['reading the diff', 'diff'],
  ]) {
    it(`exits 1 with what git said and prints no list, when ${what} fails`, async () => {
      const { code, out, err } = await command([base], failing);
      assert.deepEqual({ code, out }, { code: 1, out: '' });
      assert.match(err, /fatal: bad object/);
    });
  }
});
