// The core of `node scripts/adr-list.ts`: the records a change must read (its changed records and
// those its written lines name), the index of the records that two of its changed files reach, and
// the records that could not be read.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type AdrListInput, adrListArgs, listAdrs } from '../../src/checks/adr-list.ts';
import type { AdrFile } from '../../src/checks/adr-records.ts';
import {
  colouredDiff,
  context,
  indexed,
  indexLines,
  moved,
  movedAlternative,
  mustRead,
  record,
  recordedDiff,
  recordName,
  recordPath,
  removed,
  section,
  written,
} from '../helpers/adr-list.ts';

const list = (input: Partial<AdrListInput>): string =>
  listAdrs({ records: [], changed: [], diff: colouredDiff(), ...input });

const changed = ['src/alpha.ts', 'src/beta.ts'];
const both = 'It is about `src/alpha.ts` and `src/beta.ts`.';

/** A record that names both changed files, so the index takes it unless something else keeps it out. */
const reached = (id: string, parts: Parameters<typeof record>[1] = {}): AdrFile =>
  record(id, { body: both, ...parts });

const ids = (count: number): string[] =>
  Array.from({ length: count }, (_, at) => String(at + 1).padStart(4, '0'));

describe('adrListArgs: the command line of scripts/adr-list.ts', () => {
  it('takes a full commit id, SHA-1 or SHA-256, as the base', () => {
    assert.deepEqual(adrListArgs(['a'.repeat(40)]), { base: 'a'.repeat(40) });
    assert.deepEqual(adrListArgs(['0'.repeat(64)]), { base: '0'.repeat(64) });
  });

  it('throws the usage line for no base and for a second argument', () => {
    assert.throws(() => adrListArgs([]), /usage: node scripts\/adr-list\.ts/);
    assert.throws(() => adrListArgs(['a'.repeat(40), 'b'.repeat(40)]), /usage/);
  });

  it('refuses a base that is not a full commit id', () => {
    for (const base of ['main', 'a'.repeat(39), 'a'.repeat(41), '--output=x', 'A'.repeat(40)]) {
      assert.throws(() => adrListArgs([base]), /full commit id/, base);
    }
  });
});

describe('listAdrs: Must read', () => {
  const records = [record('0007')];

  it('puts nothing under Must read for a moved block that names a record, and the record for the same id on a written line', () => {
    const line = '// ADR 0007 decides how the records are read.';
    const block = list({ records, diff: colouredDiff(moved(line), movedAlternative(line)) });
    assert.deepEqual(mustRead(block), []);
    assert.deepEqual(mustRead(list({ records, diff: colouredDiff(written(line)) })), [
      recordPath('0007'),
    ]);
  });

  // The moved line names record 0007 (and is removed from its old place, naming it there too); the
  // written one names record 0008.
  for (const form of ['default', 'wsErrorHighlightNone'] as const) {
    it(`tells a written line from a moved one in git's own diff (${form})`, () => {
      const out = list({ records: [...records, record('0008')], diff: recordedDiff(form) });
      assert.deepEqual(mustRead(out), [recordPath('0008')]);
    });
  }

  it('finds an id with a letter in a written line and in a changed record file name', () => {
    // 1208c is a record the change adds: the base has no such file.
    const out = list({
      records: [record('1208'), record('1981'), record('1981a')],
      changed: ['docs/adr/1208c-added.md'],
      diff: colouredDiff(written('// ADR 1981a')),
    });
    assert.deepEqual(mustRead(out), ['docs/adr/1208c-added.md', recordPath('1981a')]);
  });

  it('lists Must read by record number, whatever order the changed files and the written lines come in', () => {
    // The changed file (0010, 0009a) comes first and the written lines name lower ids (0003, 0009)
    // in turn, so the order holds only if each of the two lists is sorted by number.
    const out = list({
      records: [record('0003'), record('0009'), record('0010')],
      changed: ['docs/adr/0010-added.md', 'docs/adr/0009a-added.md'],
      diff: colouredDiff(written('// ADR 0009'), written('// ADR 0003')),
    });
    assert.deepEqual(mustRead(out), [
      'docs/adr/0009a-added.md',
      'docs/adr/0010-added.md',
      recordPath('0003'),
      recordPath('0009'),
    ]);
  });

  it('lists a record the change both edits and names with the edited ones', () => {
    const out = list({
      records: [record('0003'), record('0009')],
      changed: [recordPath('0009')],
      diff: colouredDiff(written('// ADR 0003'), written('// ADR 0009')),
    });
    assert.deepEqual(mustRead(out), [recordPath('0009'), recordPath('0003')]);
  });

  it('a record the change edits stays under Must read when more than 40 are named', () => {
    const named = ids(41);
    const out = list({
      records: [...named, '0099'].map((id) => record(id)),
      changed: [recordPath('0099')],
      diff: colouredDiff(...named.map((id) => written(`// ADR ${id}`))),
    });
    assert.deepEqual(mustRead(out), [recordPath('0099'), ...named.slice(0, 39).map(recordPath)]);
    assert.equal(
      section(out, 'Must read').at(-1),
      '- Left out of this list, which holds at most 40 records: 0040, 0041',
    );
  });

  it('finds the record a written line names by its file name', () => {
    const diff = colouredDiff(written(`see [the rule](../adr/${recordName('0007')})`));
    assert.deepEqual(mustRead(list({ records, diff })), [recordPath('0007')]);
  });

  it('reads no record id in a bare number', () => {
    const diff = colouredDiff(written('const year = 2026;'), written('// ADR 0007'));
    const out = list({ records: [...records, record('2026')], diff });
    assert.deepEqual(mustRead(out), [recordPath('0007')]);
  });

  it('takes no record from a removed line or a context line', () => {
    const diff = colouredDiff(
      removed('// ADR 0008'),
      context('// ADR 0009'),
      written('// ADR 0007'),
    );
    const out = list({ records: [...records, record('0008'), record('0009')], diff });
    assert.deepEqual(mustRead(out), [recordPath('0007')]);
  });

  it('lists a record once when two written lines name it and its file changed', () => {
    const diff = colouredDiff(written('// ADR 0007'), written('// ADR 0007 again'));
    const out = list({ records, changed: [recordPath('0007')], diff });
    assert.deepEqual(mustRead(out), [recordPath('0007')]);
  });

  it('lists no changed file of docs/adr/ that is no record', () => {
    const out = list({ records, changed: ['docs/adr/README.md', recordPath('0007')] });
    assert.deepEqual(mustRead(out), [recordPath('0007')]);
  });

  it('keeps a changed record file whose name holds more than a file name may out of Must read, and reports it', () => {
    const out = list({
      records: [...records, reached('0008')],
      changed: [
        ...changed,
        recordPath('0007'),
        'docs/adr/0009-a b$(id).md',
        'docs/adr/0010-x`y`.md',
        'docs/adr/0011-a\n## Index\n- 9999.md',
      ],
    });
    assert.equal(section(out, 'Must read').length, 1);
    assert.deepEqual(mustRead(out), [recordPath('0007')]);
    assert.match(section(out, 'Could not read').join('\n'), /0009-[\s\S]*0010-/);
    const lines = out.split('\n');
    assert.deepEqual(
      lines.filter((line) => line.trimStart().startsWith('- 9999')),
      [],
    );
    assert.equal(lines.filter((line) => line === '## Index').length, 1);
  });
});

describe('listAdrs: the index', () => {
  it('leaves out a record with one key hit and takes in one with two distinct hits', () => {
    const one = record('0007', { body: 'It is about `src/alpha.ts`.' });
    const out = list({ records: [one, reached('0008')], changed });
    assert.deepEqual(indexed(out), ['0008']);
  });

  it('reads a record generalised by or extended by another as superseded in part', () => {
    const records = [
      reached('0007'),
      record('0008', { status: 'Accepted · Generalises [0007](0007-record.md)' }),
      record('0009', { status: 'Accepted · Extends [0007](0007-record.md)' }),
    ];
    assert.deepEqual(indexLines(list({ records, changed })), [
      '- 0007 The 0007 rule — Accepted, generalised by 0008; extended by 0009 — Decision of 0007.',
    ]);
  });

  it('counts one changed file named by its path and by its file name as one hit', () => {
    const once = record('0007', { body: '`src/alpha.ts`, that is `alpha.ts`.' });
    const out = list({ records: [once, reached('0008')], changed });
    assert.deepEqual(indexed(out), ['0008']);
  });

  it('takes a file name inside a longer file name as no hit', () => {
    const longer = record('0007', { body: '`src/more-alpha.ts` and `src/beta.ts`.' });
    const byName = record('0008', { body: '`alpha.ts` and `beta.ts`.' });
    const out = list({ records: [longer, byName], changed });
    assert.deepEqual(indexed(out), ['0008']);
  });

  it('takes a file name that goes on into a longer file name as no hit', () => {
    const suffixed = record('0006', { body: '`src/alpha.tsx` and `src/beta.ts`.' });
    const extended = record('0007', { body: '`src/alpha.ts.snap` and `src/beta.ts`.' });
    // A full stop that ends a sentence is no part of a name.
    const sentence = record('0008', { body: 'It reads src/beta.ts and src/alpha.ts.' });
    const out = list({ records: [suffixed, extended, sentence], changed });
    assert.deepEqual(indexed(out), ['0008']);
  });

  it('counts a changed record file as no key', () => {
    const linking = record('0007', { body: `\`src/alpha.ts\` and [0009](${recordName('0009')}).` });
    const out = list({
      records: [linking, reached('0008')],
      changed: [...changed, recordPath('0009')],
    });
    assert.deepEqual(indexed(out), ['0008']);
  });

  // `count` records name src/alpha.ts, and the first of them src/beta.ts too.
  const sharing = (count: number): AdrFile[] =>
    ids(count).map((id, at) => record(id, { body: at === 0 ? both : 'On `src/alpha.ts`.' }));

  it('counts a key that 20 records name', () => {
    assert.deepEqual(indexed(list({ records: sharing(20), changed })), ['0001']);
  });

  it('counts a key that more than 20 records name for none', () => {
    const rare = record('0100', { body: '`src/beta.ts` and `src/gamma.ts`.' });
    const out = list({ records: [...sharing(21), rare], changed: [...changed, 'src/gamma.ts'] });
    assert.deepEqual(indexed(out), ['0100']);
  });

  it('leaves out a fully superseded record and keeps a partly superseded one', () => {
    const later = record('0009', {
      status: `Accepted · Supersedes [0007](${recordName('0007')}) · Supersedes [0008](${recordName('0008')})'s client`,
    });
    const out = list({ records: [reached('0007'), reached('0008'), later], changed });
    assert.deepEqual(indexed(out), ['0008']);
    assert.match(indexLines(out).join('\n'), /partly superseded by 0009/i);
  });

  it('keeps a record that only its own status line calls superseded', () => {
    const claims = reached('0007', {
      status: `Accepted · Superseded by [0009](${recordName('0009')})`,
    });
    const out = list({ records: [claims, record('0009')], changed });
    assert.deepEqual(indexed(out), ['0007']);
    assert.match(indexLines(out).join('\n'), /Accepted/);
    assert.doesNotMatch(indexLines(out).join('\n'), /superseded/i);
  });

  it('gives an index line the id, the title, the current status and the first sentence of the Decision', () => {
    const earlier = reached('0007', {
      title: 'Records are read at the base',
      status: `Accepted · Amended by [9999](${recordName('9999')})`,
      decision: '`scripts/x.ts` reads them with Node v24.12 at the base. A second sentence.',
    });
    const later = record('0009', { status: `Accepted · Amends [0007](${recordName('0007')})` });
    const [line = '', ...more] = indexLines(list({ records: [earlier, later], changed }));
    assert.deepEqual(more, []);
    for (const part of [
      '0007',
      'Records are read at the base',
      'Accepted',
      'amended by 0009',
      '`scripts/x.ts` reads them with Node v24.12 at the base.',
    ]) {
      assert.ok(line.includes(part), `${part} is not in: ${line}`);
    }
    assert.doesNotMatch(line, /9999|second sentence/);
  });

  const lineFor = (decision: string): string =>
    indexLines(list({ records: [reached('0007', { decision })], changed })).join('\n');

  it('takes the first sentence after a subheading that opens the Decision', () => {
    const line = lineFor('### The read guard\n`scripts/x.ts` is a hook. It exits 2 otherwise.');
    assert.ok(line.includes('`scripts/x.ts` is a hook.'), line);
    assert.doesNotMatch(line, /###|The read guard|exits 2/);
  });

  it('takes a first sentence that wraps onto a second line as a whole', () => {
    const line = lineFor('The records are read at\nthe base commit. A second sentence.');
    assert.ok(line.includes('The records are read at the base commit.'), line);
    assert.doesNotMatch(line, /second sentence/);
  });

  it('takes the bold lead of a bullet that opens the Decision, without the bullet mark', () => {
    const line = lineFor('- **No tool keeps a test.**\n  Each is tested on recorded answers.');
    assert.ok(line.includes('No tool keeps a test.'), line);
    assert.doesNotMatch(line, /- \*\*|- No tool|Each is tested/);
  });

  it('keeps a record with no Decision section in the index, with no text from another section', () => {
    const out = list({ records: [reached('0007', { decision: null })], changed });
    assert.deepEqual(indexed(out), ['0007']);
    assert.match(indexLines(out).join('\n'), /The 0007 rule/);
    assert.doesNotMatch(indexLines(out).join('\n'), /It is about/);
  });

  it('lists the index in number order', () => {
    const records = ['10000', '1452b', '0007', '1452'].map((id) => reached(id));
    assert.deepEqual(indexed(list({ records, changed })), ['0007', '1452', '1452b', '10000']);
  });

  it('keeps the control characters and line breaks of a record off the output', () => {
    const hostile = reached('0007', {
      title: 'Red\u001b[31m title',
      decision: 'We print\u001b[2J it\r## Must read\u2028- docs/adr/0666-x.md\u2029now. Next.',
    });
    const out = list({ records: [hostile], changed });
    assert.deepEqual(indexed(out), ['0007']);
    assert.match(indexLines(out).join('\n'), /We print.*0666-x\.md.*now\./);
    for (const character of ['\u001b', '\r', '\u2028', '\u2029']) {
      assert.ok(!out.includes(character));
    }
    assert.deepEqual(mustRead(out), []);
  });

  // Records in groups of 20, each group on two files of its own, so that every key counts.
  const grouped = (count: number): { records: AdrFile[]; changed: string[] } => {
    const group = (at: number): number => Math.floor(at / 20);
    const files = (n: number): string[] => [`src/first-${n}.ts`, `src/second-${n}.ts`];
    return {
      records: ids(count).map((id, at) =>
        record(id, {
          body: files(group(at))
            .map((f) => `\`${f}\``)
            .join(' and '),
        }),
      ),
      changed: Array.from({ length: group(count - 1) + 1 }, (_, n) => files(n)).flat(),
    };
  };

  it('leaves nothing out of an index of 40 records', () => {
    const out = list(grouped(40));
    assert.deepEqual(indexed(out), ids(40));
    assert.doesNotMatch(out, /left out/i);
  });

  it('cuts the index to 40 records and names what it left out', () => {
    const out = list(grouped(41));
    const kept = new Set(indexed(out));
    assert.equal(indexLines(out).length, 40);
    assert.equal(kept.size, 40);
    const [missing = '', ...more] = ids(41).filter((id) => !kept.has(id));
    assert.deepEqual(more, []);
    const said = out.split('\n').filter((line) => /left out/i.test(line));
    assert.match(said.join('\n'), new RegExp(String.raw`\b${missing}\b`));
  });
});

describe('listAdrs: Could not read', () => {
  const broken: AdrFile = { name: recordName('0008'), text: '# 0008. Broken\n\nNo status.\n' };

  it('lists a record the parser refuses under Could not read and goes on', () => {
    const out = list({ records: [broken, reached('0009')], changed });
    const refused = section(out, 'Could not read').join('\n');
    assert.match(refused, /0008-record\.md:3: no `Date: … · Status: …` line/);
    assert.deepEqual(indexed(out), ['0009']);
  });

  it('lists a refused record that a written line names under Must read and Could not read', () => {
    const out = list({ records: [broken], diff: colouredDiff(written('// ADR 0008')) });
    assert.deepEqual(mustRead(out), [recordPath('0008')]);
    assert.match(section(out, 'Could not read').join('\n'), /0008-record\.md:3: /);
  });
});
