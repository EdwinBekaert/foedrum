// The log file `foedrum serve` appends its lasting lines to (ADR 1666): one file per UTC day in
// the checkout's `.foedrum/serve-log/`, one line per event with its UTC time, a start line naming
// the version, and the last seven days kept. Real files in a folder of the checkout's own tmp.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { openServeLog } from '../../src/cli/serve-log.ts';
import { makeTempDir } from '../helpers/temp-dir.ts';

const dirs: { remove: () => void }[] = [];
after(() => {
  for (const dir of dirs) dir.remove();
});

// A checkout of its own for each test, and a clock the test moves.
const checkoutOf = (name: string) => {
  const dir = makeTempDir(`serve-log-${name}`);
  dirs.push(dir);
  const folder = join(dir.path, '.foedrum', 'serve-log');
  let now = new Date('2026-12-08T10:15:30Z');
  return {
    checkout: dir.path,
    folder,
    clock: () => now,
    setNow: (iso: string) => {
      now = new Date(iso);
    },
    files: () => (existsSync(folder) ? readdirSync(folder).sort() : []),
    linesOf: (file: string) => readFileSync(join(folder, file), 'utf8').split('\n'),
  };
};

describe('openServeLog', () => {
  it('makes the log folder in a checkout that has no .foedrum folder, and writes a line to the day file', () => {
    const at = checkoutOf('fresh');
    assert.equal(existsSync(join(at.checkout, '.foedrum')), false);
    const log = openServeLog({ checkout: at.checkout, clock: at.clock, version: '1.2.3' });
    log.write('foedrum serve: stopped');
    assert.deepStrictEqual(at.files(), ['2026-12-08.log']);
  });

  it('writes a start line naming the version when it opens', () => {
    const at = checkoutOf('start');
    openServeLog({ checkout: at.checkout, clock: at.clock, version: '1.2.3-test' });
    assert.deepStrictEqual(at.linesOf('2026-12-08.log'), [
      '2026-12-08T10:15:30Z foedrum serve: started, version 1.2.3-test',
      '',
    ]);
  });

  it('writes each line as it is written, with its UTC time, one line per event', () => {
    const at = checkoutOf('lines');
    const log = openServeLog({ checkout: at.checkout, clock: at.clock, version: '1.2.3' });
    at.setNow('2026-12-08T10:16:00Z');
    log.write('foedrum serve: brewing for acme in /work; Ctrl+C stops it');
    // Read before the log is closed or anything else is written: a watcher sees it at once.
    assert.deepStrictEqual(at.linesOf('2026-12-08.log').slice(1), [
      '2026-12-08T10:16:00Z foedrum serve: brewing for acme in /work; Ctrl+C stops it',
      '',
    ]);
    at.setNow('2026-12-08T10:17:05Z');
    log.write('foedrum serve: stopped');
    assert.deepStrictEqual(at.linesOf('2026-12-08.log').slice(1), [
      '2026-12-08T10:16:00Z foedrum serve: brewing for acme in /work; Ctrl+C stops it',
      '2026-12-08T10:17:05Z foedrum serve: stopped',
      '',
    ]);
  });

  it('keeps an event that holds a line break on one line', () => {
    const at = checkoutOf('break');
    const log = openServeLog({ checkout: at.checkout, clock: at.clock, version: '1.2.3' });
    log.write('foedrum serve: first part\nsecond part');
    const lines = at.linesOf('2026-12-08.log');
    assert.equal(lines.length, 3, lines.join('|'));
    assert.match(lines[1] ?? '', /^2026-12-08T10:15:30Z foedrum serve: first part.second part$/);
  });

  it('appends to the day file of an earlier start, and leaves its lines', () => {
    const at = checkoutOf('twice');
    const first = openServeLog({ checkout: at.checkout, clock: at.clock, version: '1.0.0' });
    first.write('foedrum serve: stopped');
    at.setNow('2026-12-08T11:00:00Z');
    openServeLog({ checkout: at.checkout, clock: at.clock, version: '1.1.0' });
    assert.deepStrictEqual(at.linesOf('2026-12-08.log'), [
      '2026-12-08T10:15:30Z foedrum serve: started, version 1.0.0',
      '2026-12-08T10:15:30Z foedrum serve: stopped',
      '2026-12-08T11:00:00Z foedrum serve: started, version 1.1.0',
      '',
    ]);
  });

  it('writes a line after midnight UTC to the next day`s file', () => {
    const at = checkoutOf('midnight');
    at.setNow('2026-12-08T23:59:58Z');
    const log = openServeLog({ checkout: at.checkout, clock: at.clock, version: '1.2.3' });
    log.write('foedrum serve: before');
    at.setNow('2026-12-09T00:00:01Z');
    log.write('foedrum serve: after');
    assert.deepStrictEqual(at.files(), ['2026-12-08.log', '2026-12-09.log']);
    assert.deepStrictEqual(at.linesOf('2026-12-08.log').slice(1), [
      '2026-12-08T23:59:58Z foedrum serve: before',
      '',
    ]);
    assert.deepStrictEqual(at.linesOf('2026-12-09.log'), [
      '2026-12-09T00:00:01Z foedrum serve: after',
      '',
    ]);
  });

  describe('the days it keeps', () => {
    const seed = (at: ReturnType<typeof checkoutOf>, names: string[]) => {
      mkdirSync(at.folder, { recursive: true });
      for (const name of names) writeFileSync(join(at.folder, name), `${name}\n`);
    };

    it('removes the day files older than the last seven days when it opens, and keeps the rest', () => {
      const at = checkoutOf('keep');
      // Today is 2026-12-08: the day files of 12-02 to 12-08 stay, the earlier ones go. Each
      // file was just written, so only the day in its name can tell it old.
      seed(at, ['2026-11-30.log', '2026-12-01.log', '2026-12-02.log', '2026-12-07.log']);
      openServeLog({ checkout: at.checkout, clock: at.clock, version: '1.2.3' });
      assert.deepStrictEqual(at.files(), ['2026-12-02.log', '2026-12-07.log', '2026-12-08.log']);
    });

    it('leaves a file that is not the day file of a day', () => {
      const at = checkoutOf('others');
      seed(at, ['2026-11-01.log', 'notes.txt', 'serve.log', '2026-11-01.txt']);
      openServeLog({ checkout: at.checkout, clock: at.clock, version: '1.2.3' });
      assert.deepStrictEqual(at.files(), [
        '2026-11-01.txt',
        '2026-12-08.log',
        'notes.txt',
        'serve.log',
      ]);
    });

    it('removes the days that fall out of the seven when a serve that keeps running passes midnight', () => {
      const at = checkoutOf('rollover');
      seed(at, ['2026-12-03.log', '2026-12-09.log', '2026-12-10.log']);
      const log = openServeLog({ checkout: at.checkout, clock: at.clock, version: '1.2.3' });
      assert.deepStrictEqual(at.files(), [
        '2026-12-03.log',
        '2026-12-08.log',
        '2026-12-09.log',
        '2026-12-10.log',
      ]);
      // On 12-16 the last seven days are 12-10 to 12-16.
      at.setNow('2026-12-16T00:00:05Z');
      log.write('foedrum serve: still running for acme');
      assert.deepStrictEqual(at.files(), ['2026-12-10.log', '2026-12-16.log']);
    });
  });
});
