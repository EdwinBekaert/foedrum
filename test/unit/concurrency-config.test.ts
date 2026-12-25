// The counts `concurrency` and `checkConcurrency` of foedrum.jsonc (#1758):
// the text `foedrum concurrency` writes with the file's comments and layout kept, the counts a
// serve reads from the file, and the counts it follows, read again at each refresh, keeping the last
// that passed while the file does not. Plain text and plain data; no file is read or written.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type Counts,
  liveCounts,
  readCounts,
  setConcurrency,
} from '../../src/cli/concurrency-config.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import { readJsonc } from '../../src/schemas/read.ts';

const checks = '{ "build": null, "typecheck": null, "lint": null, "format": null, "test": null }';
/** A foedrum.jsonc with comments, a key that spells `concurrency` in a comment and in a string. */
const file = (middle: string): string =>
  [
    '{',
    '  // The Brewery itself; "concurrency": 9 would be far too many for it.',
    '  "brewery": "acme/concurrency",',
    '  "users": ["ann"],',
    middle,
    '  "repositories": {',
    `    "acme/web": { "checks": ${checks} }`,
    '  }',
    '}',
    '',
  ].join('\n');
const withTwo = file(
  [
    '  // How many batches brew at once.',
    '  "concurrency": 2, // keep it low while the laptop is busy',
  ].join('\n'),
);
const withNone = file('  // Nothing here sets a count.');

/** `text` as the schema reads it: the sanity check that a fixture is a foedrum.jsonc. */
const passes = (text: string): void => {
  const read = readJsonc(text, BreweryConfig);
  assert.equal(read.valid, true, read.valid ? '' : read.reason);
};
/** The lines of `text` without a trailing comma, so a comma a new key needs does not count as a change. */
const bare = (text: string): string[] =>
  text.split('\n').map((line) => line.replace(/,(?=\s*(\/\/.*)?$)/, ''));

describe('setConcurrency: the text foedrum concurrency writes', () => {
  it('replaces the value of concurrency in place, keeping the comment beside it and every other line', () => {
    passes(withTwo);
    const result = setConcurrency(withTwo, { concurrency: 4 });
    assert.deepStrictEqual(result, {
      kind: 'edited',
      text: withTwo.replace('"concurrency": 2,', '"concurrency": 4,'),
    });
  });

  it('changes the key itself, not a comment or a string that spells it', () => {
    const result = setConcurrency(withTwo, { concurrency: 4 });
    assert.equal(result.kind, 'edited');
    const text = result.kind === 'edited' ? result.text : '';
    assert.ok(text.includes('"concurrency": 9 would be far too many'), text);
    assert.ok(text.includes('"brewery": "acme/concurrency"'), text);
    assert.deepStrictEqual(readCounts(text), { kind: 'read', counts: { concurrency: 4 } });
  });

  it('adds checkConcurrency when it is given, on a line of its own with the indentation of the file, and keeps every other line', () => {
    const result = setConcurrency(withTwo, { concurrency: 2, checkConcurrency: 3 });
    assert.equal(result.kind, 'edited');
    const text = result.kind === 'edited' ? result.text : '';
    passes(text);
    const lines = text.split('\n');
    const added = lines.filter((line) => line.includes('"checkConcurrency"'));
    assert.equal(added.length, 1, text);
    assert.match(added[0] ?? '', /^ {2}"checkConcurrency": 3,?$/);
    assert.deepStrictEqual(
      bare(lines.filter((line) => !line.includes('"checkConcurrency"')).join('\n')),
      bare(withTwo),
    );
    assert.deepStrictEqual(readCounts(text), {
      kind: 'read',
      counts: { concurrency: 2, checkConcurrency: 3 },
    });
  });

  it('sets both counts at once, in place when each key is there already', () => {
    const both = withTwo.replace(
      '  "users": ["ann"],',
      '  "users": ["ann"],\n  "checkConcurrency": 5, // a check takes the whole machine',
    );
    passes(both);
    assert.deepStrictEqual(setConcurrency(both, { concurrency: 3, checkConcurrency: 1 }), {
      kind: 'edited',
      text: both
        .replace('"concurrency": 2,', '"concurrency": 3,')
        .replace('"checkConcurrency": 5,', '"checkConcurrency": 1,'),
    });
  });

  it('leaves checkConcurrency as it is when only concurrency is given', () => {
    const both = withTwo.replace(
      '  "users": ["ann"],',
      '  "users": ["ann"],\n  "checkConcurrency": 5,',
    );
    assert.deepStrictEqual(setConcurrency(both, { concurrency: 3 }), {
      kind: 'edited',
      text: both.replace('"concurrency": 2,', '"concurrency": 3,'),
    });
  });

  it('adds concurrency when the file names none', () => {
    passes(withNone);
    const result = setConcurrency(withNone, { concurrency: 3 });
    assert.equal(result.kind, 'edited');
    const text = result.kind === 'edited' ? result.text : '';
    passes(text);
    assert.match(text, /^ {2}"concurrency": 3,?$/m);
    assert.ok(text.includes('// Nothing here sets a count.'), text);
    assert.deepStrictEqual(readCounts(text), { kind: 'read', counts: { concurrency: 3 } });
  });

  it('changes nothing in a file that holds the counts already', () => {
    assert.deepStrictEqual(setConcurrency(withTwo, { concurrency: 2 }), {
      kind: 'edited',
      text: withTwo,
    });
  });

  it('keeps a byte order mark and the CRLF of every line, the added one too', () => {
    const crlf = `﻿${withNone.replaceAll('\n', '\r\n')}`;
    const result = setConcurrency(crlf, { concurrency: 3, checkConcurrency: 2 });
    assert.equal(result.kind, 'edited');
    const text = result.kind === 'edited' ? result.text : '';
    assert.ok(text.startsWith('﻿'));
    assert.equal(
      text.replaceAll('\r\n', '').includes('\n'),
      false,
      'a line feed with no carriage return',
    );
    assert.deepStrictEqual(readCounts(text), {
      kind: 'read',
      counts: { concurrency: 3, checkConcurrency: 2 },
    });
  });

  it('accepts the lowest and the highest count the schema allows, for both keys', () => {
    for (const count of [1, 20]) {
      const result = setConcurrency(withTwo, { concurrency: count, checkConcurrency: count });
      assert.equal(result.kind, 'edited', JSON.stringify(result));
      const text = result.kind === 'edited' ? result.text : '';
      assert.deepStrictEqual(readCounts(text), {
        kind: 'read',
        counts: { concurrency: count, checkConcurrency: count },
      });
    }
  });

  for (const [what, change] of [
    ['concurrency of 0', { concurrency: 0 }],
    ['concurrency above 20', { concurrency: 21 }],
    ['concurrency that is no whole number', { concurrency: 2.5 }],
    ['concurrency that is not a number', { concurrency: Number.NaN }],
    ['checkConcurrency of 0', { concurrency: 2, checkConcurrency: 0 }],
    ['checkConcurrency above 20', { concurrency: 2, checkConcurrency: 21 }],
  ] as const) {
    it(`refuses a ${what}, names it, and gives no text`, () => {
      const result = setConcurrency(withTwo, change);
      assert.equal(result.kind, 'refused', JSON.stringify(result));
      const reason = result.kind === 'refused' ? result.reason : '';
      assert.match(reason, /oncurrency/);
      assert.equal('text' in result, false);
    });
  }

  it('refuses a file that does not pass its schema with the new value, naming what is wrong', () => {
    const broken = withTwo.replace('"users": ["ann"],', '"users": ["ann"], "nope": 1,');
    const result = setConcurrency(broken, { concurrency: 3 });
    assert.equal(result.kind, 'refused', JSON.stringify(result));
    assert.match(result.kind === 'refused' ? result.reason : '', /nope/);
  });

  it('refuses a file that is not JSONC', () => {
    const result = setConcurrency('{ "concurrency": ', { concurrency: 3 });
    assert.equal(result.kind, 'refused', JSON.stringify(result));
  });
});

describe('readCounts: the counts a file names', () => {
  it('reads the counts it names', () => {
    const both = withTwo.replace(
      '  "users": ["ann"],',
      '  "users": ["ann"],\n  "checkConcurrency": 5,',
    );
    assert.deepStrictEqual(readCounts(both), {
      kind: 'read',
      counts: { concurrency: 2, checkConcurrency: 5 },
    });
  });

  it('reads one batch at once and no cap on checks from a file that names none', () => {
    const read = readCounts(withNone);
    assert.deepStrictEqual(read, { kind: 'read', counts: { concurrency: 1 } });
    assert.equal(read.kind === 'read' && 'checkConcurrency' in read.counts, false);
  });

  it('refuses a file that does not pass, with the problem on one line', () => {
    const read = readCounts(withTwo.replace('"concurrency": 2', '"concurrency": 0'));
    assert.equal(read.kind, 'refused', JSON.stringify(read));
    const problem = read.kind === 'refused' ? read.problem : '';
    assert.match(problem, /concurrency/);
    assert.equal(problem.includes('\n'), false, problem);
  });

  it('refuses a file that is not JSONC', () => {
    assert.equal(readCounts('{ "concurrency": ').kind, 'refused');
  });
});

describe('liveCounts: the counts serve follows, read again at each refresh', () => {
  /** A file whose text a test changes, and the counts that follow it from `start`. */
  const following = (start: Counts, text: string | Error) => {
    const current = { text };
    const counts = liveCounts(start, () => {
      if (current.text instanceof Error) throw current.text;
      return current.text;
    });
    return { counts, current };
  };
  /** The file as a person edits it by hand: the counts it names are `concurrency` and `checkConcurrency`. */
  const named = (concurrency: number, checkConcurrency?: number): string =>
    withTwo
      .replace('"concurrency": 2', `"concurrency": ${concurrency}`)
      .replace(
        '  "users": ["ann"],',
        checkConcurrency === undefined
          ? '  "users": ["ann"],'
          : `  "users": ["ann"],\n  "checkConcurrency": ${checkConcurrency},`,
      );

  it('starts with the counts serve started with, and says nothing while the file names the same', () => {
    const { counts } = following({ concurrency: 2 }, withTwo);
    assert.deepStrictEqual(counts.counts(), { concurrency: 2 });
    assert.deepStrictEqual(counts.refresh(), []);
    assert.deepStrictEqual(counts.counts(), { concurrency: 2 });
  });

  it('takes a raised count at the next refresh, and says so in one line', () => {
    const { counts, current } = following({ concurrency: 2 }, withTwo);
    current.text = named(3);
    assert.deepStrictEqual(counts.refresh(), ['concurrency 2 -> 3']);
    assert.deepStrictEqual(counts.counts(), { concurrency: 3 });
    assert.deepStrictEqual(counts.refresh(), []);
  });

  it('takes a lowered count the same way', () => {
    const { counts, current } = following({ concurrency: 2 }, withTwo);
    current.text = named(1);
    assert.deepStrictEqual(counts.refresh(), ['concurrency 2 -> 1']);
    assert.deepStrictEqual(counts.counts(), { concurrency: 1 });
  });

  it('says a change of both counts in one line, and a cap that was none or becomes none by that word', () => {
    const { counts, current } = following({ concurrency: 2 }, withTwo);
    current.text = named(3, 2);
    assert.deepStrictEqual(counts.refresh(), ['concurrency 2 -> 3, checkConcurrency none -> 2']);
    assert.deepStrictEqual(counts.counts(), { concurrency: 3, checkConcurrency: 2 });
    current.text = named(3);
    assert.deepStrictEqual(counts.refresh(), ['checkConcurrency 2 -> none']);
    assert.deepStrictEqual(counts.counts(), { concurrency: 3 });
  });

  it('keeps the last counts that passed while the file does not, with one line naming the problem, said once', () => {
    const { counts, current } = following({ concurrency: 2 }, withTwo);
    current.text = withTwo.replace('"concurrency": 2', '"concurrency": 0');
    const lines = counts.refresh();
    assert.equal(lines.length, 1, JSON.stringify(lines));
    assert.match(lines[0] ?? '', /foedrum\.jsonc/);
    assert.match(lines[0] ?? '', /keeping concurrency 2/);
    assert.match(lines[0] ?? '', /concurrency/);
    assert.equal((lines[0] ?? '').includes('\n'), false);
    assert.deepStrictEqual(counts.counts(), { concurrency: 2 });
    // The same problem at the next refresh is not said again.
    assert.deepStrictEqual(counts.refresh(), []);
    assert.deepStrictEqual(counts.counts(), { concurrency: 2 });
  });

  it('says another problem when the file breaks in another way, and follows it again once it passes', () => {
    const { counts, current } = following({ concurrency: 2 }, withTwo);
    current.text = withTwo.replace('"concurrency": 2', '"concurrency": 0');
    assert.equal(counts.refresh().length, 1);
    current.text = '{ "concurrency": ';
    assert.equal(counts.refresh().length, 1);
    current.text = named(4);
    assert.deepStrictEqual(counts.refresh(), ['concurrency 2 -> 4']);
    assert.deepStrictEqual(counts.counts(), { concurrency: 4 });
  });

  it('keeps the counts and says why when the file cannot be read at all', () => {
    const { counts, current } = following({ concurrency: 2 }, withTwo);
    current.text = new Error('EBUSY: resource busy or locked');
    const lines = counts.refresh();
    assert.equal(lines.length, 1, JSON.stringify(lines));
    assert.match(lines[0] ?? '', /EBUSY/);
    assert.deepStrictEqual(counts.counts(), { concurrency: 2 });
    assert.deepStrictEqual(counts.refresh(), []);
  });

  it('reads the file again at every refresh, not once: a count is never cached', () => {
    let reads = 0;
    const counts = liveCounts({ concurrency: 2 }, () => {
      reads++;
      return withTwo;
    });
    counts.refresh();
    counts.refresh();
    counts.refresh();
    assert.equal(reads, 3);
  });
});
