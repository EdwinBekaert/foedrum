// What the adr-list command does for a record the change adds, a record listed twice, a folder with
// no record, the text that opens its output, a long Must read, a file name with a line break, two
// changed files of one name, the form of `ADR <id>`, the arguments of its `git diff`, and the
// lines it reads as written.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { run } from '../../scripts/adr-list.ts';
import { diffArgs, listAdrs, writtenLines } from '../../src/checks/adr-list.ts';
import type { Git } from '../../src/workspace/git.ts';
import {
  colouredDiff,
  context,
  indexed,
  moved,
  mustRead,
  record,
  recordedDiff,
  recordPath,
  removed,
  section,
  written,
} from '../helpers/adr-list.ts';

const changed = ['src/alpha.ts', 'src/beta.ts'];
const both = 'It is about `src/alpha.ts` and `src/beta.ts`.';
const ESC = '\u001b';

describe('listAdrs: a record listed once, and a folder with no record', () => {
  it('does not repeat a record under Must read in the index', () => {
    const out = listAdrs({
      records: [
        record('0007', { body: both }),
        record('0008', { body: both }),
        record('0009', { body: both }),
      ],
      changed: [...changed, recordPath('0007')],
      diff: colouredDiff(written('// ADR 0008')),
    });
    assert.deepEqual(mustRead(out), [recordPath('0007'), recordPath('0008')]);
    assert.deepEqual(indexed(out), ['0009']);
  });

  it('says in one line that docs/adr/ holds no record, and only then', () => {
    const none = listAdrs({ records: [], changed, diff: colouredDiff() });
    assert.equal(none.split('\n')[2], 'No decision records in docs/adr/');
    assert.equal(none.split('\n').filter((line) => /^No decision records/.test(line)).length, 1);
    const some = listAdrs({ records: [record('0007')], changed, diff: colouredDiff() });
    assert.doesNotMatch(some, /No decision records/);
  });

  it('opens with the reading text once, above every section', () => {
    const lines = listAdrs({ records: [record('0007')], changed, diff: colouredDiff() }).split(
      '\n',
    );
    assert.equal(
      lines[0],
      'Read every record under Must read in full. Index lines summarise records that the changed files reach: open any of them that the change needs. Name every record you read under `Rules read:`. Could not read names what could not be read or listed.',
    );
    assert.equal(lines[1], '');
    assert.equal(lines.filter((line) => line.startsWith('Read every record')).length, 1);
    assert.equal(lines[2], '## Must read');
  });
});

describe('listAdrs: Must read, file names and changed files at their limits', () => {
  const ids = Array.from({ length: 45 }, (_, at) => String(at + 1).padStart(4, '0'));

  it('lists 40 records under Must read and names the rest, whatever order they come in', () => {
    const out = listAdrs({
      records: [],
      changed: ids.toReversed().map(recordPath),
      diff: colouredDiff(),
    });
    assert.deepEqual(mustRead(out), ids.slice(0, 40).map(recordPath));
    assert.equal(
      section(out, 'Must read').at(-1),
      '- Left out of this list, which holds at most 40 records: 0041, 0042, 0043, 0044, 0045',
    );
  });

  it('names nothing left out when exactly 40 records are listed', () => {
    const out = listAdrs({
      records: [],
      changed: ids.slice(0, 40).map(recordPath),
      diff: colouredDiff(),
    });
    assert.equal(mustRead(out).length, 40);
    assert.doesNotMatch(out, /Left out/);
  });

  it('lists a changed record file name that holds a line break under Could not read, on one line', () => {
    const out = listAdrs({
      records: [],
      changed: ['docs/adr/0011-a\n## Index\n- 9999.md'],
      diff: colouredDiff(),
    });
    assert.deepEqual(mustRead(out), []);
    assert.deepEqual(section(out, 'Could not read'), [
      '- docs/adr/0011-a ## Index - 9999.md: its name holds more than a file name may',
    ]);
    assert.equal(out.split('\n').filter((line) => line === '## Index').length, 1);
  });

  it('counts two changed files of one file name as one hit, and two names as two', () => {
    const one = record('0007', { body: 'It is about `core.ts`.' });
    const two = record('0008', { body: 'It is about `core.ts` and `src/alpha.ts`.' });
    const files = ['scripts/adr-index/core.ts', 'src/x/core.ts'];
    assert.deepEqual(
      indexed(listAdrs({ records: [one], changed: files, diff: colouredDiff() })),
      [],
    );
    assert.deepEqual(
      indexed(
        listAdrs({
          records: [one, two],
          changed: [...files, 'src/alpha.ts'],
          diff: colouredDiff(),
        }),
      ),
      ['0008'],
    );
  });
});

describe('listAdrs: the form of `ADR <id>` on a written line', () => {
  const named = (line: string, ...ids: string[]): string[] =>
    mustRead(
      listAdrs({
        records: ids.map((id) => record(id)),
        changed: [],
        diff: colouredDiff(written(line)),
      }),
    );

  it('finds a record by `ADR-0007` and by `ADR  0007`', () => {
    assert.deepEqual(named('// ADR-0007', '0007'), [recordPath('0007')]);
    assert.deepEqual(named('// ADR  0007', '0007'), [recordPath('0007')]);
  });

  it('finds no record by `MADR 0007`, and by `ADR 0007ab` neither 0007 nor 0007a', () => {
    assert.deepEqual(named('// MADR 0007', '0007'), []);
    assert.deepEqual(named('// ADR 0007ab', '0007', '0007a'), []);
    assert.deepEqual(named('// ADR 0007a', '0007', '0007a'), [recordPath('0007a')]);
  });
});

describe('writtenLines: what the change wrote, by file and line', () => {
  it('gives the file and new line number of the written line in git’s own diff, and none for the moved one', () => {
    const expected = [{ file: 'src/a.ts', line: 5, text: '// ADR 0008 is written here.' }];
    assert.deepEqual(writtenLines(recordedDiff('default')), expected);
    assert.deepEqual(writtenLines(recordedDiff('wsErrorHighlightNone')), expected);
  });

  it('numbers the lines of each hunk of each file from its own header', () => {
    const diff = [
      colouredDiff(context('first'), written('one'), removed('gone'), written('two')),
      `${ESC}[1m+++ b/docs/x y.md\t${ESC}[m`,
      `${ESC}[36m@@ -4 +10,2 @@${ESC}[m`,
      moved('shifted'),
      written('three'),
      // Text that looks like a file header is a written line of the file before it.
      written('+ b/fake.ts'),
      '',
    ].join('\n');
    assert.deepEqual(writtenLines(diff), [
      { file: 'src/a.ts', line: 2, text: 'one' },
      { file: 'src/a.ts', line: 3, text: 'two' },
      { file: 'docs/x y.md', line: 11, text: 'three' },
      { file: 'docs/x y.md', line: 12, text: '+ b/fake.ts' },
    ]);
  });
});

describe('diffArgs: the git diff the core reads', () => {
  it('fixes the colours, the moved-line mode and its whitespace rule, and ends on the range', () => {
    const range = `${'c'.repeat(40)}...HEAD`;
    const args = diffArgs(range);
    assert.equal(args.at(-1), range);
    for (const flag of ['--color-moved=blocks', '--color-moved-ws=allow-indentation-change']) {
      assert.ok(args.includes(flag), flag);
    }
    assert.deepEqual(args.filter((_, at) => args[at - 1] === '-c').toSorted(), [
      'color.diff.context=normal',
      'color.diff.frag=cyan',
      'color.diff.meta=bold',
      'color.diff.new=green',
      'color.diff.newMoved=bold cyan',
      'color.diff.newMovedAlternative=bold yellow',
      'core.quotePath=false',
    ]);
  });
});

describe('diffArgs: the paths the diff gives, whatever the person has set', () => {
  // A test cannot start git, so each pins the argument that overrides the setting.
  const range = `${'c'.repeat(40)}...HEAD`;
  /** The options of `git diff` itself: what stands between `diff` and the range. */
  const options = (): string[] => {
    const args = diffArgs(range);
    return args.slice(args.indexOf('diff') + 1, args.indexOf(range));
  };

  it('gives the path of a non-ASCII file unquoted', () => {
    const args = diffArgs(range);
    const at = args.indexOf('core.quotePath=false');
    assert.ok(at > 0 && at < args.indexOf('diff'), args.join(' '));
    assert.equal(args[at - 1], '-c');
  });

  it("gives the path without a person's diff.dstPrefix", () => {
    for (const flag of ['--src-prefix=a/', '--dst-prefix=b/']) {
      assert.ok(options().includes(flag), `${flag}: ${options().join(' ')}`);
    }
  });

  it("gives every changed file whatever the person's diff.relative", () => {
    assert.ok(options().includes('--no-relative'), options().join(' '));
  });
});

describe('diffArgs: a colour setting of the user’s that would move the line numbers', () => {
  // The numbers are read from a cyan hunk header and a context line with no colour of its own.
  // A test cannot start git to set `color.diff.frag=magenta` or `color.diff.context=dim` in a
  // repository's config, so it pins that the command sets both after any such config.
  it('sets the hunk header to cyan and the context line to normal, as -c settings before diff', () => {
    const args = diffArgs(`${'c'.repeat(40)}...HEAD`);
    const diffAt = args.indexOf('diff');
    for (const setting of ['color.diff.frag=cyan', 'color.diff.context=normal']) {
      const at = args.indexOf(setting);
      assert.ok(at > 0 && at < diffAt, setting);
      assert.equal(args[at - 1], '-c', setting);
    }
  });
});

describe('node scripts/adr-list.ts: a record the change adds', () => {
  const base = 'c'.repeat(40);
  const atBase = record('0007');
  const added = { name: '0010-added.md', text: '# 0010. Broken\n' };

  // Answers the three kinds of call by their target; `shown` records each `git show` target.
  const fake =
    (changedPaths: string[], shown: string[]): Git =>
    async (_cwd, args) => {
      const command = args.find((arg) => ['ls-tree', 'show', 'diff'].includes(arg));
      const answer = (stdout: string) => ({ code: 0, stdout, stderr: '' });
      if (command === 'ls-tree') return answer(`docs/adr/README.md\0docs/adr/${atBase.name}\0`);
      if (command === 'show') {
        const target = String(args.at(-1));
        shown.push(target);
        if (target === `${base}:docs/adr/${atBase.name}`) return answer(atBase.text);
        if (target === `HEAD:docs/adr/${added.name}`) return answer(added.text);
        return { code: 128, stdout: '', stderr: `fatal: no ${target}\n` };
      }
      return answer(
        args.includes('--name-only')
          ? changedPaths.map((path) => `${path}\0`).join('')
          : colouredDiff(),
      );
    };

  const command = async (changedPaths: string[]) => {
    const shown: string[] = [];
    const out: string[] = [];
    const code = await run([base], {
      git: fake(changedPaths, shown),
      root: '/checkout',
      out: (text) => out.push(text),
      err: () => undefined,
    });
    return { code, shown, out: out.join('') };
  };

  it('reads an added record at HEAD and lists it under Could not read when the parser refuses it', async () => {
    const { code, shown, out } = await command([`docs/adr/${added.name}`]);
    assert.equal(code, 0);
    assert.deepEqual(
      shown.toSorted(),
      [`${base}:docs/adr/${atBase.name}`, `HEAD:docs/adr/${added.name}`].toSorted(),
    );
    assert.deepEqual(mustRead(out), [`docs/adr/${added.name}`]);
    assert.match(section(out, 'Could not read').join('\n'), /docs\/adr\/0010-added\.md:3: /);
  });

  it('reads a changed record that the base has at the base only', async () => {
    const { shown, out } = await command([recordPath('0007')]);
    assert.deepEqual(shown, [`${base}:docs/adr/${atBase.name}`]);
    assert.deepEqual(mustRead(out), [`docs/adr/${atBase.name}`]);
  });

  it('prints the no-records line for a base without docs/adr/, which git lists as nothing', async () => {
    const asked: string[][] = [];
    const none: Git = async (_cwd, args) => {
      asked.push([...args]);
      return { code: 0, stdout: '', stderr: '' };
    };
    const out: string[] = [];
    const code = await run([base], {
      git: none,
      root: '/checkout',
      out: (text) => out.push(text),
      err: () => undefined,
    });
    assert.equal(code, 0);
    assert.ok(out.join('').split('\n').includes('No decision records in docs/adr/'));
    // A path after `--`, never `<base>:docs/adr`, which git refuses when the base has no such folder.
    assert.deepEqual(asked.find((args) => args[0] === 'ls-tree')?.slice(-3), [
      base,
      '--',
      'docs/adr/',
    ]);
  });

  it('lists the records at the base from the repository root, whatever folder it runs in', async () => {
    // Like git run in a subfolder: a root-relative path lists nothing unless `--full-tree` is given.
    const inSubfolder: Git = async (_cwd, args) => {
      const listing = args.includes('ls-tree');
      const answer = (stdout: string) => ({ code: 0, stdout, stderr: '' });
      if (listing) return answer(args.includes('--full-tree') ? `docs/adr/${atBase.name}\0` : '');
      if (args.includes('show')) return answer(atBase.text);
      return answer(args.includes('--name-only') ? '' : colouredDiff());
    };
    const out: string[] = [];
    const code = await run([base], {
      git: inSubfolder,
      root: '/checkout/src',
      out: (text) => out.push(text),
      err: () => undefined,
    });
    assert.equal(code, 0);
    assert.doesNotMatch(out.join(''), /No decision records/);
  });

  it('reads no changed path that is no record file of docs/adr/ itself', async () => {
    const { shown } = await command([
      'docs/adr/README.md',
      `docs/adr/0010-dir/${added.name}`,
      `docs/${added.name}`,
    ]);
    assert.deepEqual(shown, [`${base}:docs/adr/${atBase.name}`]);
  });
});
