// What the adr-list command does for a record the change adds, a record listed twice, a folder with
// no record, and the arguments of its `git diff`.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { run } from '../../scripts/adr-list.ts';
import { diffArgs, listAdrs } from '../../src/checks/adr-list.ts';
import type { Git } from '../../src/workspace/git.ts';
import {
  colouredDiff,
  indexed,
  mustRead,
  record,
  recordPath,
  section,
  written,
} from '../helpers/adr-list.ts';

const changed = ['src/alpha.ts', 'src/beta.ts'];
const both = 'It is about `src/alpha.ts` and `src/beta.ts`.';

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
    assert.equal(none.split('\n')[0], 'No decision records in docs/adr/');
    assert.equal(none.split('\n').filter((line) => /^No decision records/.test(line)).length, 1);
    const some = listAdrs({ records: [record('0007')], changed, diff: colouredDiff() });
    assert.doesNotMatch(some, /No decision records/);
  });
});

describe('diffArgs: the git diff the core reads', () => {
  it('fixes the colours, the moved-line mode and its whitespace rule, and ends on the range', () => {
    const range = `${'c'.repeat(40)}...HEAD`;
    const args = diffArgs(range);
    assert.equal(args.at(-1), range);
    for (const flag of ['--color-moved=zebra', '--color-moved-ws=allow-indentation-change']) {
      assert.ok(args.includes(flag), flag);
    }
    assert.deepEqual(
      args.filter((_, at) => args[at - 1] === '-c'),
      [
        'color.diff.new=green',
        'color.diff.newMoved=bold cyan',
        'color.diff.newMovedAlternative=bold yellow',
      ],
    );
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
      if (command === 'ls-tree') return answer(`README.md\0${atBase.name}\0`);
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

  it('reads no changed path that is no record file of docs/adr/ itself', async () => {
    const { shown } = await command([
      'docs/adr/README.md',
      `docs/adr/0010-dir/${added.name}`,
      `docs/${added.name}`,
    ]);
    assert.deepEqual(shown, [`${base}:docs/adr/${atBase.name}`]);
  });
});
