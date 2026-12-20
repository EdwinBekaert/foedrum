// What the adr-list core and shell do at their edges, beyond what adr-list-core.test.ts and
// adr-list-shell.test.ts pin: a written line that names no record, a status line that holds a back
// clause, text with no end, a Decision with no text, which record the index keeps when it cuts, and
// a folder with more records than one batch of reads.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { exitCodeWhenMain, run } from '../../scripts/adr-list.ts';
import { listAdrs } from '../../src/checks/adr-list.ts';
import type { AdrFile } from '../../src/checks/adr-records.ts';
import type { Git } from '../../src/workspace/git.ts';
import {
  colouredDiff,
  indexed,
  indexLines,
  mustRead,
  record,
  recordName,
  written,
} from '../helpers/adr-list.ts';

const changed = ['src/alpha.ts', 'src/beta.ts'];
const both = 'It is about `src/alpha.ts` and `src/beta.ts`.';

const list = (records: AdrFile[], more: Partial<Parameters<typeof listAdrs>[0]> = {}): string =>
  listAdrs({ records, changed, diff: colouredDiff(), ...more });

describe('listAdrs: edges', () => {
  it('takes no record from a written line that names an id no record has', () => {
    const out = list([record('0007')], { diff: colouredDiff(written('// ADR 0999')) });
    assert.deepEqual(mustRead(out), []);
  });

  it('takes the status from the first segment up to its own back clause', () => {
    const own = record('0007', {
      body: both,
      status: `Accepted, amended by [9999](${recordName('9999')})`,
    });
    const later = record('0009', { status: `Accepted · Amends [0007](${recordName('0007')})` });
    const [line = ''] = indexLines(list([own, later]));
    assert.match(line, / — Accepted, amended by 0009 — /);
    assert.doesNotMatch(line, /9999/);
  });

  it('cuts a title and a sentence that never end to one short line', () => {
    const long = record('0007', {
      body: both,
      title: 'T'.repeat(1000),
      decision: 'word '.repeat(1000),
    });
    const [line = ''] = indexLines(list([long]));
    assert.ok(line.length < 1000, `${line.length} characters`);
    assert.equal(line.split('…').length, 3, 'both the title and the sentence end in …');
  });

  it('takes no text from the section after an empty Decision', () => {
    const file = record('0007', { body: both, decision: null });
    const text = `${file.text}## Decision\n\n### Rule\n## Consequences\nIt costs nothing.\n`;
    const [line = ''] = indexLines(list([{ name: file.name, text }]));
    assert.match(line, /^- 0007 The 0007 rule — Accepted$/);
  });

  const lineWith = (decision: string): string => {
    const [line = ''] = indexLines(list([record('0007', { body: both, decision })]));
    return line;
  };

  it('ends a one-line Decision paragraph that has no end at the blank line after it', () => {
    const line = lineWith('The guard reads the base\n\nAnother paragraph follows here.');
    assert.match(line, / — The guard reads the base$/);
    assert.doesNotMatch(line, /Another paragraph/);
  });

  it('ends a one-line Decision paragraph that has no end at a subheading after it', () => {
    const line = lineWith('The guard reads the base\n### Detail\nMore detail follows here.');
    assert.match(line, / — The guard reads the base$/);
    assert.doesNotMatch(line, /More detail/);
  });

  it('keeps the record that reaches most files over one with a lower number when it cuts', () => {
    const group = (at: number): number => Math.floor(at / 20);
    const files = (n: number): string[] => [`src/first-${n}.ts`, `src/second-${n}.ts`];
    const ids = Array.from({ length: 41 }, (_, at) => String(at + 1).padStart(4, '0'));
    const records = ids.map((id, at) =>
      record(id, {
        // Number 41 alone names a third file.
        body: [...files(group(at)), ...(at === 40 ? ['src/third.ts'] : [])]
          .map((name) => `\`${name}\``)
          .join(' and '),
      }),
    );
    const out = list(records, {
      changed: [...files(0), ...files(1), ...files(2), 'src/third.ts'],
    });
    assert.ok(indexed(out).includes('0041'));
    assert.equal(indexed(out).length, 40);
    assert.ok(!indexed(out).includes('0040'));
    assert.match(out, /left out[^\n]*\b0040\b/i);
  });
});

describe('node scripts/adr-list.ts: a folder of many records', () => {
  it('reads every record once, 16 at a time, however many there are', async () => {
    const base = 'c'.repeat(40);
    const names = Array.from({ length: 35 }, (_, at) =>
      recordName(String(at + 1).padStart(4, '0')),
    );
    const shown: string[] = [];
    let inFlight = 0;
    let peak = 0;
    const git: Git = async (_cwd, args) => {
      const [command = '', target = ''] = args;
      if (command === 'ls-tree') {
        return { code: 0, stdout: names.map((name) => `docs/adr/${name}\0`).join(''), stderr: '' };
      }
      if (command === 'show') {
        shown.push(target);
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await Promise.resolve();
        inFlight -= 1;
        const name = target.slice(`${base}:docs/adr/`.length);
        const id = name.slice(0, 4);
        return { code: 0, stdout: record(id, { body: both }).text, stderr: '' };
      }
      return {
        code: 0,
        stdout: command === 'diff' && args.includes('-z') ? 'src/alpha.ts\0src/beta.ts\0' : '',
        stderr: '',
      };
    };
    const out: string[] = [];
    const code = await run([base], {
      git,
      root: '/checkout',
      out: (t) => out.push(t),
      err: () => undefined,
    });
    assert.equal(code, 0);
    assert.deepEqual(
      shown.toSorted(),
      names.map((name) => `${base}:docs/adr/${name}`),
    );
    assert.equal(peak, 16);
    assert.match(out.join(''), /\n## Must read\n/);
  });
});

describe('node scripts/adr-list.ts, its main', () => {
  const deps = (calls: string[][], err: string[]) => ({
    git: (async (_cwd, args) => {
      calls.push([...args]);
      return { code: 128, stdout: '', stderr: 'fatal: no repository\n' };
    }) satisfies Git,
    root: '/checkout',
    out: () => undefined,
    err: (text: string) => err.push(text),
  });

  it('does nothing when the file is imported', async () => {
    const calls: string[][] = [];
    const err: string[] = [];
    const code = await exitCodeWhenMain(false, ['c'.repeat(40)], deps(calls, err));
    assert.deepEqual({ code, calls, err }, { code: undefined, calls: [], err: [] });
  });

  it('runs the command with its arguments when the file is the script run', async () => {
    const calls: string[][] = [];
    const err: string[] = [];
    const code = await exitCodeWhenMain(true, ['c'.repeat(40)], deps(calls, err));
    assert.equal(code, 1);
    assert.ok(calls.length > 0);
    assert.match(err.join(''), /fatal: no repository/);
  });
});
