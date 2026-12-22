import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type AdrFile, linkGraph, readRecords } from '../../src/checks/adr-records.ts';

const record = (name: string, title: string, status: string): AdrFile => ({
  name,
  text: `# ${name.split('-')[0]}. ${title}\n\nDate: 2026-10-01 · Status: ${status}\n\n## Context\nWhy.\n`,
});

// A record whose status line has no `Date:`, as 1981a's does.
const undated = (name: string, title: string, status: string): AdrFile => ({
  name,
  text: `# ${name.split('-')[0]}. ${title}\n\nStatus: ${status}\n\n## Context\nWhy.\n`,
});

const read = (files: AdrFile[]) => {
  const { records, refused } = readRecords(files);
  return {
    records: records.map(({ name, number, title }) => ({ name, number, title })),
    refused,
  };
};

const NO_STATUS = 'no `Date: … · Status: …` line';

describe('readRecords', () => {
  it('lists a record whose status line has no Date as refused with its reason, and parses the others', () => {
    const result = read([
      record('0001-a.md', 'First', 'Accepted'),
      undated('1981a-pilot.md', 'A pilot scope', 'accepted.'),
      record('1982-b.md', 'Second', 'Accepted'),
    ]);
    assert.deepEqual(result, {
      records: [
        { name: '0001-a.md', number: '0001', title: 'First' },
        { name: '1982-b.md', number: '1982', title: 'Second' },
      ],
      refused: [{ name: '1981a-pilot.md', line: 3, reason: NO_STATUS }],
    });
  });

  it('lists each of several refused records, a first line that names another id at line 1', () => {
    const result = read([
      { name: '0001-a.md', text: '# 0009. First\n\nDate: 2026-10-01 · Status: Accepted\n' },
      record('0002-b.md', 'Second', 'Accepted'),
      undated('0003-c.md', 'Third', 'accepted.'),
    ]);
    assert.deepEqual(result, {
      records: [{ name: '0002-b.md', number: '0002', title: 'Second' }],
      refused: [
        { name: '0001-a.md', line: 1, reason: 'the first line is not `# 0001. <title>`' },
        { name: '0003-c.md', line: 3, reason: NO_STATUS },
      ],
    });
  });

  it('neither parses nor refuses a file that is not a record by its name', () => {
    const result = read([
      { name: 'README.md', text: '# Architecture decision records\n' },
      { name: '0001-a.txt', text: 'not a record\n' },
      record('0002-b.md', 'Second', 'Accepted'),
    ]);
    assert.deepEqual(result, {
      records: [{ name: '0002-b.md', number: '0002', title: 'Second' }],
      refused: [],
    });
  });

  it('takes no file for a record whose name goes on after .md', () => {
    const result = read([
      record('0001-a.md.orig', 'First', 'Accepted'),
      record('0002-b.md', 'Second', 'Accepted'),
    ]);
    assert.deepEqual(result, {
      records: [{ name: '0002-b.md', number: '0002', title: 'Second' }],
      refused: [],
    });
  });

  it('takes no file numbered with three digits for a record', () => {
    const result = read([
      record('001-a.md', 'First', 'Accepted'),
      record('0002-b.md', 'Second', 'Accepted'),
    ]);
    assert.deepEqual(result, {
      records: [{ name: '0002-b.md', number: '0002', title: 'Second' }],
      refused: [],
    });
  });

  it('takes a file whose id has two letters for no record', () => {
    const result = read([
      record('1452bb-x.md', 'First', 'Accepted'),
      record('0002-b.md', 'Second', 'Accepted'),
    ]);
    assert.deepEqual(result, {
      records: [{ name: '0002-b.md', number: '0002', title: 'Second' }],
      refused: [],
    });
  });

  it('takes a file with an empty slug for no record', () => {
    const result = read([
      record('0001-.md', 'First', 'Accepted'),
      record('0002-b.md', 'Second', 'Accepted'),
    ]);
    assert.deepEqual(result, {
      records: [{ name: '0002-b.md', number: '0002', title: 'Second' }],
      refused: [],
    });
  });

  it('reads no possessive from an apostrophe and a longer word starting with s', () => {
    const { records } = readRecords([
      record('0005-e.md', 'Fifth', "Accepted · Supersedes [0004](0004-d.md)'sample shell"),
    ]);
    assert.deepEqual(
      records.map(({ forward, partly }) => ({ forward, partly })),
      [{ forward: new Map([['superseded', new Set(['0004'])]]), partly: new Set() }],
    );
  });

  it('ends the status prefix at the first Status marker', () => {
    const { records } = readRecords([
      record('0003-c.md', 'Third', 'Amends [0001](0001-a.md) · Status: Accepted'),
    ]);
    assert.deepEqual(
      records.map(({ prefix, segments }) => ({ prefix, segments })),
      [
        {
          prefix: 'Date: 2026-10-01 · Status: ',
          segments: ['Amends [0001](0001-a.md)', 'Status: Accepted'],
        },
      ],
    );
  });

  // The name is the order's. A link with an empty target is read as a link today, and stays so.
  it('reads no link with an empty target', () => {
    const { records } = readRecords([record('0003-c.md', 'Third', 'Accepted · Amends [0001]()')]);
    assert.deepEqual(
      linkGraph(records).forward,
      new Map([['0003', new Map([['amended', new Set(['0001'])]])]]),
    );
  });

  it('refuses a status line with text before Date:', () => {
    const result = read([
      { name: '0001-a.md', text: '# 0001. First\n\nUpdated Date: 2026-10-01 · Status: Accepted\n' },
    ]);
    assert.deepEqual(result, {
      records: [],
      refused: [{ name: '0001-a.md', line: 3, reason: NO_STATUS }],
    });
  });

  it('reads no record and refuses none in an empty folder', () => {
    assert.deepEqual(readRecords([]), { records: [], refused: [] });
  });

  it('marks a target as partly named for a possessive after Supersedes, not after another forward link', () => {
    const { records } = readRecords([
      record(
        '0005-e.md',
        'Fifth',
        "Accepted · Amends [0001](0001-a.md)'s client · Generalises [0002](0002-b.md)'s limit · " +
          "Extends [0003](0003-c.md)'s list · Supersedes [0004](0004-d.md)'s shell",
      ),
    ]);
    assert.deepEqual(
      records.map(({ partly }) => partly),
      [new Set(['0004'])],
    );
  });

  it('marks a target as partly named for a possessive written with a typographic apostrophe', () => {
    const { records } = readRecords([
      record('0005-e.md', 'Fifth', 'Accepted · Supersedes [0004](0004-d.md)’s shell'),
    ]);
    assert.deepEqual(
      records.map(({ partly }) => partly),
      [new Set(['0004'])],
    );
  });
});

describe('linkGraph', () => {
  const files = [
    record('0001-a.md', 'First', 'Accepted · Amended by [0002](0002-b.md)'),
    record('0002-b.md', 'Second', 'Accepted · Amends [0001](0001-a.md)'),
    record(
      '0003-c.md',
      'Third',
      "Accepted · Amends [0001](0001-a.md) · Supersedes [0002](0002-b.md)'s client",
    ),
    record(
      '1452b-d.md',
      'Fourth',
      'Accepted · Generalises [0001](0001-a.md) · Extends [0002](0002-b.md) and [0003](0003-c.md)',
    ),
  ];

  it('links each record forward to the ones it names, by kind, and takes no link from a back clause', () => {
    const { forward } = linkGraph(readRecords(files).records);
    assert.deepEqual(
      forward,
      new Map([
        ['0002', new Map([['amended', new Set(['0001'])]])],
        [
          '0003',
          new Map([
            ['amended', new Set(['0001'])],
            ['superseded', new Set(['0002'])],
          ]),
        ],
        [
          '1452b',
          new Map([
            ['generalised', new Set(['0001'])],
            ['extended', new Set(['0002', '0003'])],
          ]),
        ],
      ]),
    );
  });

  it('links each named record back to all the records that name it, by kind', () => {
    const { reverse } = linkGraph(readRecords(files).records);
    assert.deepEqual(
      reverse,
      new Map([
        [
          '0001',
          new Map([
            ['amended', new Set(['0002', '0003'])],
            ['generalised', new Set(['1452b'])],
          ]),
        ],
        [
          '0002',
          new Map([
            ['superseded', new Set(['0003'])],
            ['extended', new Set(['1452b'])],
          ]),
        ],
        ['0003', new Map([['extended', new Set(['1452b'])]])],
      ]),
    );
  });

  it('keeps the links of every segment of one kind', () => {
    const { records } = readRecords([
      record(
        '0003-c.md',
        'Third',
        'Accepted · Amends [0001](0001-a.md) · Amends [0002](0002-b.md)',
      ),
    ]);
    assert.deepEqual(
      linkGraph(records).forward,
      new Map([['0003', new Map([['amended', new Set(['0001', '0002'])]])]]),
    );
  });

  it('takes no link in parentheses that follow a stray closing parenthesis', () => {
    const { records } = readRecords([
      record(
        '0003-c.md',
        'Third',
        'Accepted · Amends b) of [0001](0001-a.md) (see [0002](0002-b.md))',
      ),
    ]);
    assert.deepEqual(
      linkGraph(records).forward,
      new Map([['0003', new Map([['amended', new Set(['0001'])]])]]),
    );
  });

  it('keeps a link to a refused record, and takes none from the refused record itself', () => {
    const { records } = readRecords([
      record('0001-a.md', 'First', 'Accepted'),
      undated('1981a-pilot.md', 'A pilot scope', 'accepted · Amends [0001](0001-a.md)'),
      record('1982-b.md', 'Second', 'Accepted · Amends [1981a](1981a-pilot.md)'),
    ]);
    assert.deepEqual(linkGraph(records), {
      forward: new Map([['1982', new Map([['amended', new Set(['1981a'])]])]]),
      reverse: new Map([['1981a', new Map([['amended', new Set(['1982'])]])]]),
    });
  });
});
